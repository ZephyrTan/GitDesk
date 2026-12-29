//! Read-only history. A page is bound to both ends of the comparison.
//! Never pass a user-supplied range, diff expression or pathspec to Git.
use super::{pull, read_revisions, Access, Repository, Revision, STALE};
use crate::repo::{self, safe_path, verify_oid, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
mod integration;
pub use integration::{trace, Integration};

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    All,
    Merges,
    FirstParent,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    All,
    Incoming,
    Outgoing,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    pub head: String,
    pub source: String,
    pub tip: String,
    /// For the union of all local and remote-tracking tips, pin the exact
    /// reference snapshot from git_info across filtering and pagination.
    pub branches: Option<String>,
    pub side: Side,
    #[serde(default)]
    pub mode: Mode,
    pub period: Option<Period>,
    pub file: Option<String>,
    pub skip: usize,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Period {
    pub start: u64,
    pub end: u64,
}
#[derive(Serialize)]
pub struct Page {
    pub commits: Vec<Revision>,
    pub more: bool,
}

#[derive(Serialize)]
pub struct Comparison {
    pub outgoing: usize,
    pub incoming: usize,
    pub latest: Option<Revision>,
}

fn at_tips(access: &Access, path: &str, head: &str, source: &str, tip: &str) -> Result<Repository> {
    if !verify_oid(head) || !verify_oid(tip) {
        return Err(STALE.into());
    }
    let r = access.open(path)?;
    let unchanged = if source.is_empty() {
        tip == head && head == r.head()?
    } else {
        let snapshot = branch_snapshot(&r, None)?;
        snapshot.current.as_ref().is_some_and(|(_, id)| id == head)
            && snapshot.tips.get(source).is_some_and(|id| id == tip)
    };
    if !unchanged {
        return Err(STALE.into());
    }
    Ok(r)
}

pub fn compare(
    access: &Access,
    path: &str,
    head: &str,
    source: &str,
    tip: &str,
) -> Result<Comparison> {
    let r = at_tips(access, path, head, source, tip)?;
    let (outgoing, incoming) = repo::ahead_behind(&r.dir, head, tip)
        .ok_or("无法比较这两个版本，请刷新分支记录后重试。")?;
    let latest = read_revisions(&r, &["-1"], &[tip], None)?.pop();
    Ok(Comparison {
        outgoing,
        incoming,
        latest,
    })
}

pub fn page(access: &Access, path: &str, q: &Query) -> Result<Page> {
    if q.skip >= 2000 || !q.skip.is_multiple_of(40) {
        return Err("历史范围无效，请重新选择分支。".into());
    }
    if let Some(file) = &q.file {
        safe_path(file)?;
    }
    if let Some(expected) = &q.branches {
        if !q.source.is_empty() || !matches!(q.side, Side::All) {
            return Err(INVALID.into());
        }
        let r = at_tips(access, path, &q.head, "", &q.tip)?;
        let snapshot = branch_snapshot(&r, None)?;
        if &snapshot.version()? != expected {
            return Err(STALE.into());
        }
        // Use the checked immutable IDs, not --all (which includes stashes,
        // notes and tags) or a second mutable ref lookup by git log.
        let tips: BTreeSet<_> = snapshot.tips.values().map(String::as_str).collect();
        if tips.is_empty() {
            return Ok(Page {
                commits: Vec::new(),
                more: false,
            });
        }
        let ranges: Vec<_> = tips.into_iter().collect();
        return read_page(&r, &ranges, q.file.as_deref(), q.skip, q.mode, q.period);
    }
    let r = at_tips(access, path, &q.head, &q.source, &q.tip)?;
    let range = match q.side {
        Side::All => q.tip.clone(),
        Side::Incoming => format!("{}..{}", q.head, q.tip),
        Side::Outgoing => format!("{}..{}", q.tip, q.head),
    };
    read_page(&r, &[&range], q.file.as_deref(), q.skip, q.mode, q.period)
}

pub(super) fn read_page(
    r: &Repository,
    ranges: &[&str],
    file: Option<&str>,
    skip: usize,
    mode: Mode,
    period: Option<Period>,
) -> Result<Page> {
    let offset = format!("--skip={skip}");
    let mut opts = vec!["--max-count=41", offset.as_str()];
    let (since, until);
    if let Some(Period { start, end }) = period {
        if start > end || end > 253402300799 {
            return Err("提交日期范围无效，请重新选择。".into());
        }
        // Filter without stopping at a backdated child. The explicit offset
        // prevents Git from interpreting small timestamps as relative dates.
        since = format!("--since-as-filter=@{start} +0000");
        until = format!("--until=@{end} +0000");
        opts.extend([since.as_str(), until.as_str()]);
    }
    match mode {
        Mode::All => (),
        Mode::Merges => opts.push("--merges"),
        Mode::FirstParent => opts.push("--first-parent"),
    }
    if file.is_some() {
        // Git's default path simplification can discard a real merge or
        // rewrite its parents. Keep the full graph but require an actual
        // change against the first parent. No patch content is requested.
        opts.extend([
            "--full-history",
            "--diff-merges=first-parent",
            "--diff-filter=ACDMRTUXB",
            "--no-renames",
            "--no-patch",
        ]);
    }
    let mut commits = read_revisions(r, &opts, ranges, file)?;
    let more = commits.len() > 40;
    commits.truncate(40);
    Ok(Page { commits, more })
}

// A branch contains a commit when its tip descends from that commit. In the
// branch browser the question is reversed: which tips are ancestors of HEAD?
#[derive(Default)]
pub(super) struct BranchSnapshot {
    pub tips: BTreeMap<String, String>,
    pub current: Option<(String, String)>,
    pub upstream: Option<pull::Upstream>,
}

impl BranchSnapshot {
    pub fn version(&self) -> Result<String> {
        // BTreeMap provides canonical ordering, independent of Git's sort.
        Ok(repo::hash(
            &serde_json::to_vec(&self.tips).map_err(|_| STALE)?,
        ))
    }
}

pub(super) fn branch_snapshot(r: &Repository, filter: Option<&str>) -> Result<BranchSnapshot> {
    // HEAD, tracking info and branch names refer to the same ref listing.
    // The graph-only filters don't need to pay the cost of tracking metadata.
    let format = if filter.is_some() {
        "--format=%(refname)%09%(objectname)"
    } else {
        "--format=%(refname)%09%(objectname)%09%(HEAD)%09%(upstream:remotename)%09%(upstream:remoteref)"
    };
    let mut args = vec!["for-each-ref", format];
    if let Some(filter) = filter {
        args.push(filter);
    }
    args.extend(["refs/heads", "refs/remotes"]);
    let mut result = BranchSnapshot::default();
    for row in r.run(&args)?.lines() {
        let mut fields = row.split('\t');
        let name = fields.next().ok_or(STALE)?;
        let id = fields.next().ok_or(STALE)?;
        if !name.ends_with("/HEAD") && verify_oid(id) {
            result.tips.insert(name.to_owned(), id.to_owned());
            if fields.next() == Some("*") {
                let branch = name.strip_prefix("refs/heads/").ok_or(STALE)?;
                result.current = Some((branch.into(), id.into()));
                result.upstream = pull::upstream_fields(
                    fields.next().unwrap_or_default(),
                    fields.next().unwrap_or_default(),
                );
            }
        }
    }
    Ok(result)
}

#[derive(Serialize)]
pub struct Coverage {
    pub branches: BTreeMap<String, String>,
    pub shallow: bool,
}
pub fn coverage(access: &Access, path: &str, head: &str) -> Result<Coverage> {
    let r = at_tips(access, path, head, "", head)?;
    Ok(Coverage {
        branches: branch_snapshot(&r, Some(&format!("--merged={head}")))?.tips,
        shallow: r.shallow,
    })
}

#[derive(Serialize)]
pub struct Context {
    pub parents: Vec<Revision>,
    pub branches: BTreeMap<String, String>,
    pub tags: Vec<String>,
    pub shallow: bool,
}
fn revision(r: &Repository, id: &str) -> Result<Revision> {
    if !verify_oid(id) {
        return Err(INVALID.into());
    }
    read_revisions(r, &["--no-walk=unsorted"], &[id], None)?
        .pop()
        .filter(|c| c.id == id && c.parents.iter().all(|p| verify_oid(p)))
        .ok_or_else(|| INVALID.into())
}
pub fn context(access: &Access, path: &str, id: &str) -> Result<Context> {
    let r = access.open(path)?;
    let selected = revision(&r, id)?;
    // A single command for all immediate parents. The summary retains every
    // SHA even in a very wide octopus merge, plus metadata for the first 32.
    let ids: Vec<_> = selected
        .parents
        .iter()
        .take(32)
        .map(String::as_str)
        .collect();
    let parents = if ids.is_empty() {
        Vec::new()
    } else {
        read_revisions(&r, &["--no-walk=unsorted"], &ids, None)?
    };
    let branches = branch_snapshot(&r, Some(&format!("--contains={id}")))?.tips;
    let tags = r
        .run(&[
            "for-each-ref",
            "--format=%(refname:strip=2)",
            &format!("--points-at={id}"),
            "refs/tags",
        ])?
        .lines()
        .map(str::to_owned)
        .collect();
    Ok(Context {
        parents,
        branches,
        tags,
        shallow: r.shallow,
    })
}

#[derive(Serialize)]
pub struct Introduced {
    pub total: usize,
    #[serde(flatten)]
    pub page: Page,
}
pub fn introduced(
    access: &Access,
    path: &str,
    id: &str,
    parent: &str,
    skip: usize,
) -> Result<Introduced> {
    if !verify_oid(parent) || skip >= 2000 || !skip.is_multiple_of(40) {
        return Err(INVALID.into());
    }
    let r = access.open(path)?;
    let selected = revision(&r, id)?;
    let (first, others) = selected.parents.split_first().ok_or(INVALID)?;
    if !others.iter().any(|p| p == parent) || first == parent {
        return Err("所选提交并非这次合并的来源，请重新选择。".into());
    }
    // Immutable IDs, never a guessed branch name or a client-supplied range.
    let range = format!("{first}..{parent}");
    let total = r
        .run(&["rev-list", "--count", &range, "--"])?
        .parse()
        .map_err(|_| INVALID)?;
    let page = read_page(&r, &[&range], None, skip, Mode::All, None)?;
    Ok(Introduced { total, page })
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub path: String,
    pub kind: String,
    pub old_mode: String,
    pub mode: String,
    #[serde(skip)]
    old: String,
    #[serde(skip)]
    new: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub body: String,
    pub truncated: bool,
    pub parents: Vec<String>,
    pub files: Vec<File>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    pub before: String,
    pub after: String,
    pub local_only: bool,
}

const INVALID: &str = "无法读取该提交，请刷新历史后重试。";

pub(super) fn verify_commit(r: &Repository, id: &str) -> Result<()> {
    if !verify_oid(id) || r.run(&["cat-file", "-t", id])? != "commit" {
        return Err(INVALID.into());
    }
    Ok(())
}

fn inspect(r: &Repository, id: &str, file: Option<&str>) -> Result<Summary> {
    if !verify_oid(id) {
        return Err(INVALID.into());
    }
    let raw = r.run(&[
        "log",
        "-1",
        "--no-decorate",
        "--no-show-signature",
        "--no-notes",
        "--no-ext-diff",
        "--no-textconv",
        "--format=%H%x00%P%x00%b",
        id,
        "--",
    ])?;
    let mut header = raw.splitn(3, '\0');
    if header.next() != Some(id) {
        return Err(INVALID.into());
    }
    let parents = header
        .next()
        .ok_or(INVALID)?
        .split_ascii_whitespace()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if parents.iter().any(|s| !verify_oid(s)) {
        return Err(INVALID.into());
    }
    let mut chars = header.next().ok_or(INVALID)?.trim().chars();
    let body = chars.by_ref().take(8192).collect();
    let truncated = chars.next().is_some();
    // Compare merges to their real first parent, including when the log
    // was filtered by file. Never use the next visible row as the parent.
    let files = changed_files(r, parents.first().map(String::as_str), id, file)?;
    Ok(Summary {
        body,
        truncated,
        parents,
        files,
    })
}

// Compare two immutable snapshots, not the merge base or a working tree.
// Verify both object types; callers cannot provide a range or Git option.
fn between(r: &Repository, from: &str, id: &str, file: Option<&str>) -> Result<Vec<File>> {
    verify_commit(r, from)?;
    verify_commit(r, id)?;
    changed_files(r, Some(from), id, file)
}
pub fn files_between(access: &Access, path: &str, from: &str, id: &str) -> Result<Vec<File>> {
    between(&access.open(path)?, from, id, None)
}
fn changed_files(
    r: &Repository,
    parent: Option<&str>,
    id: &str,
    file: Option<&str>,
) -> Result<Vec<File>> {
    let mut args = vec![
        "diff-tree",
        "--no-commit-id",
        "--raw",
        "-r",
        "-z",
        "--no-renames",
        "--no-abbrev",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
    ];
    if let Some(parent) = parent {
        args.push(parent)
    } else {
        args.push("--root")
    }
    args.extend([id, "--"]);
    if let Some(path) = file {
        safe_path(path)?;
        args.push(path)
    }
    let raw = r.run(&args)?;
    let mut records = raw.split_terminator('\0');
    let mut files = vec![];
    while let Some(line) = records.next() {
        let path = records.next().ok_or(INVALID)?;
        if file.is_some_and(|f| f != path) {
            continue;
        }
        safe_path(path)?;
        let fields: Vec<_> = line
            .strip_prefix(':')
            .ok_or(INVALID)?
            .split_ascii_whitespace()
            .collect();
        let [old_mode, mode, old, new, kind] = fields.as_slice() else {
            return Err(INVALID.into());
        };
        if !verify_oid(old) || !verify_oid(new) || !matches!(*kind, "A" | "D" | "M" | "T") {
            return Err(INVALID.into());
        }
        if files.len() >= 10_000 {
            return Err("单次变更超过 10,000 个文件，请在 Git 中查看。".into());
        }
        files.push(File {
            path: path.into(),
            kind: (*kind).into(),
            old_mode: (*old_mode).into(),
            mode: (*mode).into(),
            old: (*old).into(),
            new: (*new).into(),
        });
    }
    Ok(files)
}
pub fn summary(access: &Access, path: &str, id: &str) -> Result<Summary> {
    inspect(&access.open(path)?, id, None)
}

pub fn diff(access: &Access, path: &str, id: &str, file: &str, from: Option<&str>) -> Result<Pair> {
    safe_path(file)?;
    let r = access.open(path)?;
    let mut files = match from {
        None => inspect(&r, id, Some(file))?.files,
        Some(left) => between(&r, left, id, Some(file))?,
    };
    let change = files.pop().ok_or(INVALID)?;
    if [&change.mode, &change.old_mode]
        .iter()
        .any(|m| m.as_str() == "160000")
    {
        return Err("子模块指针变更，请在仓库中核对。".into());
    }
    let ids = [&change.old, &change.new]
        .into_iter()
        .filter(|s| !s.bytes().all(|b| b == b'0'))
        .cloned()
        .collect::<Vec<_>>();
    let mut blobs = r
        .read_blobs(&ids, 2 * 1024 * 1024)
        .map_err(|_| "暂不支持该历史文件，请选择两侧各不超过 1 MiB 的 UTF-8 文本。")?;
    let mut next = |mode: &str| {
        if mode == "000000" {
            Ok(String::new())
        } else {
            blobs.next().ok_or(INVALID)
        }
    };
    let before = next(&change.old_mode)?;
    let after = next(&change.mode)?;
    Ok(Pair {
        before,
        after,
        local_only: repo::protected(file) || change.mode == "120000" || change.old_mode == "120000",
    })
}
