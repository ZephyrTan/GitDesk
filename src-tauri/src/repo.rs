use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use wait_timeout::ChildExt;

pub type Result<T> = std::result::Result<T, String>;
mod content;
mod discovery;
pub use content::{detail_page, Detail};
pub(crate) use content::{regular_file, verify_blobs};
pub use discovery::{discover_projects, Discovery};
const MAX_FILES: usize = 10000;
const STALE: &str = "文件已变化，请刷新后重新审阅";
const GIT_ERROR: &str = "Git 读取失败，请确认目录是可访问的仓库、分支有效且本地对象完整";

pub(crate) fn command(root: &Path) -> Command {
    let mut cmd = Command::new("/usr/bin/git");
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(k);
        }
    }
    #[cfg(test)]
    cmd.env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    cmd.current_dir(root)
        .args(["--no-pager", "-c", "core.fsmonitor=false"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1");
    cmd
}
fn git(root: &Path, args: &[&str], max: usize) -> Result<Vec<u8>> {
    let mut child = command(root)
        .args([
            "--no-optional-locks",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "diff.ignoreSubmodules=none",
        ])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "无法启动系统 Git")?;
    let out = child.stdout.take().ok_or(GIT_ERROR)?;
    let reader = std::thread::spawn(move || {
        let mut b = vec![];
        out.take(max as u64 + 1).read_to_end(&mut b).map(|_| b)
    });
    let status = child
        .wait_timeout(Duration::from_secs(10))
        .map_err(|_| GIT_ERROR)?;
    if status.is_none() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Git 读取超过 10 秒，已停止。请确认仓库可用后重试".into());
    }
    let bytes = reader
        .join()
        .map_err(|_| GIT_ERROR)?
        .map_err(|_| GIT_ERROR)?;
    if bytes.len() > max {
        return Err("数据超出预览上限，请在原 Git 工具核对".into());
    }
    if !status.unwrap().success() {
        return Err(GIT_ERROR.into());
    }
    Ok(bytes)
}
fn text(root: &Path, args: &[&str]) -> Result<String> {
    String::from_utf8(git(root, args, 8 * 1024 * 1024)?)
        .map_err(|_| "存在非 UTF-8 路径，无法完整列出。请用原 Git 工具核对".into())
}
pub fn root(path: &str) -> Result<PathBuf> {
    let p = Path::new(path)
        .canonicalize()
        .map_err(|_| "目录已移动或无法访问")?;
    if !p.is_dir() || !p.join(".git").exists() {
        return Err("请选择包含 .git 的项目根目录，支持一次多选".into());
    }
    Ok(p)
}
pub(crate) fn safe_path(p: &str) -> Result<()> {
    if p.is_empty()
        || Path::new(p)
            .components()
            .any(|c| !matches!(c,Component::Normal(n) if !n.eq_ignore_ascii_case(".git")))
    {
        return Err("路径异常，无法审阅".into());
    }
    Ok(())
}
fn oid(s: &str) -> String {
    if s.bytes().all(|x| x == b'0') {
        String::new()
    } else {
        s.into()
    }
}
pub(crate) fn verify_oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|x| x.is_ascii_hexdigit())
}
pub(crate) fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub(crate) fn protected(p: &str) -> bool {
    let s = p.rsplit('/').next().unwrap_or("").to_lowercase();
    s == ".env"
        || s.starts_with(".env.")
        || matches!(
            s.as_str(),
            "id_rsa" | "id_ed25519" | ".npmrc" | ".netrc" | ".pypirc" | "credentials.json"
        )
        || [".pem", ".p12", ".key", ".pfx"]
            .iter()
            .any(|k| s.ends_with(k))
}
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub kind: String,
    pub staged: bool,
    pub unstaged: bool,
    pub committed: bool,
    pub issue: String,
    pub old: String,
    pub head: String,
    pub index: String,
    pub old_mode: String,
    pub head_mode: String,
    pub index_mode: String,
    pub mode: String,
    pub digest: String,
    pub version: String,
    pub stage_version: String,
}
impl Change {
    pub(crate) fn is_link(&self) -> bool {
        [
            &self.mode,
            &self.old_mode,
            &self.head_mode,
            &self.index_mode,
        ]
        .iter()
        .any(|m| m.as_str() == "120000")
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub root: String,
    pub branch: String,
    pub important: bool,
    pub base: String,
    pub origin_commit: String,
    pub head_commit: String,
    pub refs: Vec<String>,
    pub files: Vec<Change>,
    pub sync: Option<SyncStatus>,
}

/// A local warning and confirmation rule. Repository permissions are still
/// enforced by the remote. Use the same rule in review, preview and execution.
pub(crate) fn important(branch: &str) -> bool {
    matches!(
        branch,
        "main"
            | "master"
            | "test"
            | "dev"
            | "develop"
            | "it"
            | "pre"
            | "prod"
            | "production"
            | "staging"
            | "uat"
    ) || branch.starts_with("develop-")
        || branch.starts_with("release/")
}
#[derive(Serialize)]
pub struct SyncStatus {
    pub remote: String,
    pub counts: Option<(usize, usize)>,
}
fn sync_status(dir: &Path, head: &str, remote: (String, String)) -> SyncStatus {
    let (remote, id) = remote;
    let counts = ahead_behind(dir, head, &id);
    SyncStatus { remote, counts }
}

pub(crate) fn ahead_behind(dir: &Path, head: &str, id: &str) -> Option<(usize, usize)> {
    if head == id {
        Some((0, 0))
    } else if head == "(initial)" {
        None
    } else {
        text(
            dir,
            &[
                "rev-list",
                "--left-right",
                "--count",
                &format!("{head}...{id}"),
                "--",
            ],
        )
        .ok()
        .and_then(|s| {
            let (a, b) = s.trim().split_once('\t')?;
            Some((a.parse().ok()?, b.parse().ok()?))
        })
    }
}
fn entry(m: &mut BTreeMap<String, Change>, p: &str) -> Result<()> {
    safe_path(p)?;
    if m.len() >= MAX_FILES && !m.contains_key(p) {
        return Err("变更超过 10,000 个文件，无法完整核对".into());
    }
    m.entry(p.into()).or_insert_with(|| Change {
        path: p.into(),
        ..Default::default()
    });
    Ok(())
}
fn parse_status(s: &str, changes: &mut BTreeMap<String, Change>) -> Result<(String, String)> {
    let (mut branch, mut head) = (String::new(), String::new());
    for line in s.split_terminator('\0') {
        if let Some(b) = line.strip_prefix("# branch.head ") {
            branch = b.into();
            continue;
        }
        if let Some(h) = line.strip_prefix("# branch.oid ") {
            head = h.into();
            continue;
        }
        if line.starts_with("# ") {
            continue;
        }
        if let Some(p) = line.strip_prefix("? ") {
            entry(changes, p)?;
            let f = changes.get_mut(p).unwrap();
            f.kind = "U".into();
            f.unstaged = true;
            continue;
        }
        let fields: Vec<_> = line
            .splitn(if line.starts_with("u ") { 11 } else { 9 }, ' ')
            .collect();
        if fields.len() < 9 || !matches!(fields[0], "1" | "u") {
            return Err("无法完整解析 Git 状态".into());
        }
        let path = *fields.last().unwrap();
        entry(changes, path)?;
        let f = changes.get_mut(path).unwrap();
        if fields[0] == "u" {
            f.issue = "存在合并冲突，请先解决".into();
            f.kind = "!".into();
            continue;
        }
        if fields[2].starts_with('S') {
            f.issue = "子模块需要在对应仓库处理指针和内部改动".into()
        }
        f.staged = !fields[1].starts_with('.');
        f.unstaged = !fields[1].ends_with('.');
        f.head = oid(fields[6]);
        f.index = oid(fields[7]);
        f.old = f.head.clone();
        f.head_mode = oid(fields[3]);
        f.index_mode = oid(fields[4]);
        f.old_mode = f.head_mode.clone();
        if (fields[1].ends_with('D') || fields[1] == "D.") && f.kind != "U" {
            f.kind = "D".into()
        }
    }
    if branch.is_empty() || head.is_empty() {
        return Err(GIT_ERROR.into());
    }
    Ok((branch, head))
}

struct Comparison {
    refs: Vec<String>,
    base: String,
    tip: Option<String>,
    remote: Option<(String, String)>,
}

// Resolve names and object IDs together. The short label alone cannot distinguish
// a remote-tracking ref from a local branch named e.g. "origin/feature/cart".
fn comparison(dir: &Path, branch: &str, choice: &str) -> Result<Comparison> {
    let listing = text(
        dir,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(refname:short)%09%(objectname)%09%(upstream)%09%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let mut refs = Vec::new();
    let mut upstream = "";
    let mut candidates = Vec::new();
    let mut selected = None;
    for line in listing.lines() {
        let mut fields = line.split('\t');
        let full = fields.next().ok_or(GIT_ERROR)?;
        let label = fields.next().ok_or(GIT_ERROR)?;
        let id = fields.next().ok_or(GIT_ERROR)?;
        let tracking = fields.next().ok_or(GIT_ERROR)?;
        let symbolic = fields.next().ok_or(GIT_ERROR)?;
        if label.starts_with('-') || label.ends_with("/HEAD") || !symbolic.is_empty() {
            continue;
        }
        refs.push(label.to_owned());
        if !choice.is_empty() && label == choice && choice != "HEAD" {
            selected = Some((label, id));
        }
        if full.strip_prefix("refs/heads/") == Some(branch) {
            upstream = tracking;
        }
        if let Some((remote, name)) = full
            .strip_prefix("refs/remotes/")
            .and_then(|s| s.split_once('/'))
        {
            if name == branch && branch != "(detached)" {
                candidates.push((full, remote, label, id));
            }
        }
    }
    let matched = candidates
        .iter()
        .find(|(full, ..)| *full == upstream)
        .or_else(|| {
            candidates
                .iter()
                .find(|(_, remote, ..)| *remote == "origin")
        })
        .or(match candidates.as_slice() {
            [only] => Some(only),
            _ => None,
        });
    if choice.is_empty() {
        selected = matched.map(|&(_, _, label, id)| (label, id));
    } else if choice != "HEAD" && selected.is_none() {
        return Err("比较分支已不存在，请重新选基准".into());
    }
    Ok(Comparison {
        refs,
        remote: matched.map(|&(_, _, label, id)| (label.into(), id.into())),
        base: selected.map_or("HEAD", |(name, _)| name).into(),
        tip: selected.map(|(_, id)| id.to_owned()),
    })
}

pub fn scan(path: &str, choice: &str) -> Result<Review> {
    scan_impl(path, choice, |_| true, true)
}

pub(crate) fn scan_matching(
    path: &str,
    choice: &str,
    include: impl Fn(&str) -> bool,
) -> Result<Review> {
    scan_impl(path, choice, include, false)
}
fn scan_impl(
    path: &str,
    choice: &str,
    include: impl Fn(&str) -> bool,
    overview: bool,
) -> Result<Review> {
    let dir = root(path)?;
    let mut files = BTreeMap::new();
    let s = text(
        &dir,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "--no-ahead-behind",
            "--no-renames",
            "--ignore-submodules=none",
            "-uall",
            "-z",
        ],
    )?;
    let (branch, head) = parse_status(&s, &mut files)?;
    let Comparison {
        refs,
        base,
        tip,
        remote,
    } = comparison(&dir, &branch, choice)?;
    let mut origin_commit = head.clone();
    if let Some(id) = tip.filter(|id| head != "(initial)" && id != &head) {
        let ancestor = text(&dir, &["merge-base", &id, &head])
            .map_err(|_| "没有共同的分支起点，请改用 HEAD")?;
        origin_commit = ancestor.trim().into();
        let raw = text(
            &dir,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--raw",
                "--no-abbrev",
                "--no-renames",
                "-z",
                ancestor.trim(),
                &head,
                "--",
            ],
        )?;
        let mut it = raw.split_terminator('\0');
        while let Some(info) = it.next() {
            let p = it.next().ok_or(GIT_ERROR)?;
            let a: Vec<_> = info.trim_start_matches(':').split_whitespace().collect();
            if a.len() != 5 {
                return Err(GIT_ERROR.into());
            }
            entry(&mut files, p)?;
            let f = files.get_mut(p).unwrap();
            f.committed = true;
            f.old = oid(a[2]);
            f.old_mode = oid(a[0]);
            if f.head.is_empty() && !f.staged && !f.unstaged {
                f.head = oid(a[3]);
                f.index = f.head.clone();
                f.head_mode = oid(a[1]);
                f.index_mode = f.head_mode.clone();
                if f.head.is_empty() {
                    f.kind = "D".into()
                }
            }
        }
    }
    // Preserve Git's status, ignore rules and comparison identity. Only read and
    // hash disk contents for the paths needed by this operation.
    files.retain(|path, _| include(path));
    for f in files.values_mut() {
        if f.kind.is_empty() {
            f.kind = if f.old.is_empty() { "A" } else { "M" }.into()
        }
        if [&f.old_mode, &f.head_mode, &f.index_mode]
            .iter()
            .any(|m| m.as_str() == "160000")
        {
            f.issue = "子模块需要在对应仓库处理指针和内部改动".into()
        }
        if f.issue.is_empty() && f.kind != "D" {
            match content::disk(&dir, &f.path, None) {
                Ok((data, mode)) => {
                    f.digest = data.digest;
                    f.mode = mode;
                }
                Err(e) => f.issue = e,
            }
        }
        let identity = (&f.path, &f.old, &f.old_mode, &f.mode, &f.kind, &f.digest);
        f.version = hash(&serde_json::to_vec(&identity).unwrap());
        if f.staged {
            f.stage_version = hash(
                &serde_json::to_vec(&(&f.path, &f.head, &f.index, &f.head_mode, &f.index_mode))
                    .unwrap(),
            );
        }
    }
    Ok(Review {
        root: dir.to_str().ok_or(GIT_ERROR)?.into(),
        important: important(&branch),
        branch,
        base,
        origin_commit,
        sync: remote
            .filter(|_| overview)
            .map(|pair| sync_status(&dir, &head, pair)),
        head_commit: head,
        refs,
        files: files.into_values().collect(),
    })
}
pub fn detail(path: &str, f: &Change, staged: bool) -> Result<Detail> {
    detail_page(path, f, staged, 0)
}
