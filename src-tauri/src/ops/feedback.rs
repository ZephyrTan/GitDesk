//! Local clipboard previews. Rebuild one Git merge preview, never invoke a model.
use super::{
    ai::{suspicious, Diff3},
    Access, Action, Preview, Request, STALE,
};
use crate::repo::{protected, safe_path, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const LIMIT: usize = 48 * 1024;
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Scope {
    Current {
        current: usize,
        total: usize,
    },
    Pending {
        resolved: HashSet<usize>,
        total: Option<usize>,
    },
}

#[derive(Default, Serialize)]
pub struct Feedback {
    pub source: String,
    pub branch: String,
    pub text: String,
    pub snippets: usize,
    pub summaries: usize,
    pub skipped: usize,
    pub overflow: usize,
}

fn safe_name(name: &str) -> bool {
    name.len() <= 1024
        && !name.chars().any(char::is_control)
        && !protected(name)
        && !suspicious(name)
}

fn label(name: &str, sha: &str) -> String {
    let display = if safe_name(name) {
        name
    } else {
        "名称已隐藏"
    };
    format!("{display}（{:.10}）", sha)
}

pub fn preview(
    access: &Access,
    request: &Request,
    original: &str,
    scope: &Scope,
) -> Result<Feedback> {
    let source = match &request.action {
        Action::Merge { source } => source.clone(),
        Action::PushMerge {
            route,
            resolution: None,
        } => route.right(),
        _ => return Err(STALE.into()),
    };
    let p = super::preview(access, request)?;
    if p.token != original || p.blocked.is_empty() || p.files.is_empty() {
        return Err("合并预览已变化，请返回合并页重新预览。".into());
    }
    build(&p, &source, scope)
}

pub(super) fn build(p: &Preview, source: &str, scope: &Scope) -> Result<Feedback> {
    let name = source
        .strip_prefix("refs/heads/")
        .or_else(|| source.strip_prefix("refs/remotes/"))
        .unwrap_or(source);
    let mut out = Feedback {
        source: label(name, &p.other),
        branch: label(&p.branch, &p.head),
        ..Default::default()
    };
    let mut total = 0;
    // Same ordering as the editor, including hidden and already resolved hunks.
    // For unsupported merges Git supplies file paths but no safe text blocks.
    let mut append = |path: &str, summary: Option<&str>, diff: Option<&Diff3<'_>>| {
        let allowed = safe_path(path).is_ok() && safe_name(path);
        for index in 0..diff.map_or(1, Diff3::len) {
            let id = total;
            total += 1;
            let selected = match scope {
                Scope::Current { current, .. } => *current == id,
                Scope::Pending { resolved, .. } => !resolved.contains(&id),
            };
            if !selected {
                continue;
            }
            if !allowed {
                out.skipped += 1;
                continue;
            }
            let number = id + 1;
            let section = match diff {
                Some(d) => {
                    let Ok(payload) = d.payload(index) else {
                        out.skipped += 1;
                        continue;
                    };
                    format!(
                        "【冲突 {number} · {}】\n{payload}",
                        summary.unwrap_or("双方修改")
                    )
                }
                None => format!(
                    "【冲突 {number}】\n文件  {path}\n{}\n",
                    summary.unwrap_or("无法安全拆分，仅列出路径。")
                ),
            };
            if out.text.len() + section.len() + 1 > LIMIT {
                out.overflow += 1;
                continue;
            }
            if diff.is_some() {
                out.snippets += 1
            } else {
                out.summaries += 1
            }
            if !out.text.is_empty() {
                out.text.push('\n')
            }
            out.text.push_str(&section);
        }
    };
    if p.conflicts.is_empty() {
        for path in &p.files {
            append(path, Some("此合并无法提供三栏文本，仅列出路径。"), None);
        }
    } else {
        for file in &p.conflicts {
            let summary = if file.ours.is_none() {
                Some("当前分支删除，来源分支修改。请判断应删除还是保留文件。")
            } else if file.theirs.is_none() {
                Some("当前分支修改，来源分支删除。请判断应删除还是保留文件。")
            } else if file.base.is_none() {
                Some("双方新增，共同版本中没有该文件")
            } else {
                None
            };
            let diff = if file.ours.is_some() && file.theirs.is_some() {
                Diff3::parse(file).ok()
            } else {
                None
            };
            append(&file.path, summary, diff.as_ref());
        }
    }
    let valid = match scope {
        Scope::Current {
            current,
            total: expected,
        } => *expected == total && *current < total,
        Scope::Pending {
            resolved,
            total: Some(expected),
        } => *expected == total && resolved.iter().all(|&n| n < total),
        Scope::Pending {
            resolved,
            total: None,
        } => resolved.is_empty(),
    };
    if !valid {
        return Err("冲突编号已变化，请重新预览合并。".into());
    }
    Ok(out)
}
