use super::super::ai::suspicious;
use crate::repo::protected;
use regex::Regex;
use serde::Serialize;
use std::{collections::HashSet, path::Path, sync::LazyLock};

// Only structured diagnostics cross IPC. Never forward complete output lines,
// command arguments, code frames, or commitlint's echoed commit message.
#[derive(Debug, Default, Serialize)]
pub struct Failure {
    pub message: String,
    issues: Vec<Issue>,
    truncated: bool,
}
impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self {
            message,
            ..Self::default()
        }
    }
}
impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

#[derive(Clone, Debug, Hash, Eq, PartialEq, Serialize)]
struct Issue {
    path: Option<String>,
    line: Option<u32>,
    column: Option<u32>,
    severity: String,
    rule: String,
    reason: String,
}

const MAX: usize = 100;
static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]").unwrap());
static STYLISH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([0-9]+):([0-9]+)\s+(error|warning|warn)\s+(.+)$").unwrap());
static INLINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"^(.+?)(?:\(([0-9]+),([0-9]+)\)|:([0-9]+):([0-9]+))\s*[:-]?\s*(?i:(error|warning|warn))\b\s*(TS[0-9]+)?\s*:?\s*(.+)$").unwrap()
});
static RULE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(.+?)(?:\s{2,}([@\w/-]+)|\s+\[(?:Error|Warning)/([@\w/-]+)\])$").unwrap()
});
static COMMIT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:✖|⚠|×)\s+(.+?)\s+\[([a-z]+-[a-z-]+)\]$").unwrap());
static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:^|[\s"'(=:])(?:/|~/|\.\./|[a-z]:\\)|[\w.+-]+@[\w.-]+|(?:^|\s)[\w.-]+=\S+"#)
        .unwrap()
});
static FILE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\w./() \[\]+@-]+\.[a-zA-Z0-9]{1,12}$").unwrap());

fn relative(root: &Path, raw: &str) -> Option<String> {
    let p = Path::new(raw);
    let name = if p.is_absolute() {
        p.strip_prefix(root).ok()?.to_str()?
    } else {
        raw.strip_prefix("./").unwrap_or(raw)
    };
    if name.len() > 512
        || !FILE.is_match(name)
        || name
            .split('/')
            .any(|s| matches!(s, "" | ".." | "." | ".git") || protected(s) || suspicious(s))
    {
        return None;
    }
    Some(name.to_string())
}
fn clean(raw: &str) -> String {
    if raw.starts_with("Parsing error: Unexpected token") {
        return "Parsing error: Unexpected token".into();
    }
    if raw.len() > 512
        || suspicious(raw)
        || PRIVATE.is_match(raw)
        || raw.chars().any(char::is_control)
    {
        "内容已隐藏".into()
    } else {
        raw.trim().to_string()
    }
}
// Long plugin rule IDs are common. Check components separately so a name like
// @typescript-eslint/no-unused-vars is not treated as one opaque credential.
fn rule_id(raw: &str) -> String {
    if raw.len() <= 128
        && raw
            .split('/')
            .all(|part| !part.is_empty() && !suspicious(part))
    {
        raw.to_string()
    } else {
        "规则已隐藏".into()
    }
}
fn located(
    path: String,
    line: &str,
    column: &str,
    severity: &str,
    code: Option<&str>,
    body: &str,
) -> Option<Issue> {
    let position = |s: &str| s.parse::<u32>().ok().filter(|n| *n > 0);
    let (reason, rule) = if let Some(ts) = code {
        (clean(body), ts.to_string())
    } else if let Some(parts) = RULE.captures(body) {
        (
            clean(&parts[1]),
            rule_id(parts.get(2).or_else(|| parts.get(3))?.as_str()),
        )
    } else {
        (clean(body), String::new())
    };
    Some(Issue {
        path: Some(path),
        line: Some(position(line)?),
        column: Some(position(column)?),
        severity: severity.to_ascii_lowercase(),
        rule,
        reason,
    })
}

pub(super) fn parse(message: String, root: &Path, stderr: &[u8]) -> Failure {
    let mut out = Failure::from(message);
    let mut seen = HashSet::new();
    let mut file = None;
    // Git redirects both hook streams to stderr. Drop a partial last line.
    let data = if stderr.len() > super::STDERR_LIMIT {
        out.truncated = true;
        &stderr[..stderr[..super::STDERR_LIMIT]
            .iter()
            .rposition(|b| *b == b'\n')
            .unwrap_or(0)]
    } else {
        stderr
    };
    for raw in data.split(|c| matches!(c, b'\r' | b'\n')) {
        let Ok(raw) = std::str::from_utf8(raw) else {
            file = None;
            continue;
        };
        let text = ANSI.replace_all(raw, "");
        let s = text.trim();
        if s.is_empty() {
            continue;
        }
        let item = if let Some(m) = STYLISH.captures(s) {
            file.as_ref()
                .and_then(|p: &String| located(p.clone(), &m[1], &m[2], &m[3], None, &m[4]))
        } else {
            file = None;
            if let Some(m) = INLINE.captures(s) {
                relative(root, &m[1]).and_then(|p| {
                    located(
                        p,
                        m.get(2).or_else(|| m.get(4))?.as_str(),
                        m.get(3).or_else(|| m.get(5))?.as_str(),
                        &m[6],
                        m.get(7).map(|v| v.as_str()),
                        &m[8],
                    )
                })
            } else if let Some(m) = COMMIT.captures(s) {
                Some(Issue {
                    path: None,
                    line: None,
                    column: None,
                    severity: if s.starts_with('⚠') {
                        "warning"
                    } else {
                        "error"
                    }
                    .into(),
                    rule: rule_id(&m[2]),
                    reason: clean(&m[1]),
                })
            } else {
                file = relative(root, s);
                None
            }
        };
        if let Some(issue) = item {
            if seen.insert(issue.clone()) {
                if out.issues.len() == MAX {
                    out.truncated = true;
                    break;
                }
                out.issues.push(issue);
            }
        }
    }
    out.issues.sort_by_key(|i| i.severity != "error");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn check(log: &str) -> Failure {
        parse("Fixture".into(), Path::new("/test/repo"), log.as_bytes())
    }
    #[test]
    fn multi_file_locations_rules_dedup_and_ansi() {
        let log="\x1b[4m/test/repo/src/购物车.vue\x1b[0m\n  2:7  warning  unused  @typescript-eslint/no-unused-vars\n  9:4  error  'x' is not defined.  no-undef\n  9:4  error  'x' is not defined.  no-undef\nsrc/ui.ts(42,3): error TS2322: Type mismatch.\nsrc/view.ts:5:1 - error TS2345: Bad argument.\n./a.js\n   3:7  error  Parsing error: Unexpected token\n";
        let r = check(log);
        let a = &r.issues;
        assert_eq!(a.len(), 5);
        assert_eq!(
            (a[0].path.as_deref(), a[0].line, a[0].column),
            (Some("src/购物车.vue"), Some(9), Some(4))
        );
        assert_eq!(a[0].reason, "'x' is not defined.");
        assert_eq!(a[1].rule, "TS2322");
        assert_eq!(a[2].rule, "TS2345");
        assert_eq!(a[3].path.as_deref(), Some("a.js"));
        assert_eq!(a[3].reason, "Parsing error: Unexpected token");
        assert_eq!(a[4].rule, "@typescript-eslint/no-unused-vars");
        assert!(!r.truncated);
    }
    #[test]
    fn reject_raw_echoes_sensitive_values_outside_paths_and_false_associations() {
        let r=check("⧗ input: private-fixture\n✖ subject may not be empty [subject-empty]\nsrc/a.ts\n1:2  error  Authorization: Bearer private-fixture  no-undef\n/other/private-fixture.js\n3:4 error drop\n../private-fixture.ts(1,2): error TS3221: drop\n.env.local\n1:1 error drop\nsrc/b.ts\n3:5 error /tmp/private-fixture  no-undef\nrandom text\n44:4 error drop\n7:8 warning drop\n# other\nsrc/.npmrc:3:4: error drop\n");
        assert_eq!(r.issues.len(), 3);
        assert_eq!(r.issues[0].rule, "subject-empty");
        assert_eq!(r.issues[0].line, None);
        assert_eq!(r.issues[1].reason, "内容已隐藏");
        let data = serde_json::to_string(&r).unwrap();
        for key in [
            "private-fixture",
            "drop",
            "Authorization",
            "/tmp/",
            ".npmrc",
        ] {
            assert!(!data.contains(key));
        }
    }
    #[test]
    fn bounded_diagnostics_report_omissions() {
        let mut log = String::from("src/test.js\n");
        for i in 1..=105 {
            log.push_str(&format!("{i}:5 error  undefined  no-undef\n"));
        }
        let r = check(&log);
        assert_eq!(r.issues.len(), 100);
        assert!(r.truncated);
        let r = check(&"x".repeat(super::super::STDERR_LIMIT + 1));
        assert!(r.issues.is_empty() && r.truncated);
    }
}
