use super::{command::Repository, Access, Pick, STALE};
use crate::repo::{self, Change, Result};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

#[derive(Debug)]
pub(super) struct Selected {
    file: Change,
    partial: Option<String>,
}
impl std::ops::Deref for Selected {
    type Target = Change;
    fn deref(&self) -> &Change {
        &self.file
    }
}

pub(super) fn selection(
    r: &Repository,
    access: &Access,
    picks: &[Pick],
) -> Result<(Vec<Selected>, Vec<String>)> {
    if picks.is_empty() {
        return Err("请勾选要提交的文件。".into());
    }
    let root = r.dir.to_str().ok_or(STALE)?;
    let paths: HashSet<_> = picks.iter().map(|p| p.path.as_str()).collect();
    let review = repo::scan_matching(root, access.base(root)?, |path| paths.contains(path))?;

    let mut files: BTreeMap<_, _> = review
        .files
        .into_iter()
        .map(|x| (x.path.clone(), x))
        .collect();
    let unresolved: HashSet<_> = access
        .notes
        .iter()
        .filter(|n| !n.resolved && n.root == root && n.branch == review.branch)
        .map(|n| n.path.as_str())
        .collect();
    let mut selected = vec![];
    let mut bytes = 0usize;
    let mut labels = Vec::with_capacity(picks.len());
    for p in picks {
        repo::safe_path(&p.path)?;
        let f = files.remove(&p.path).ok_or(STALE)?;
        if !f.issue.is_empty() || !(f.staged || f.unstaged) {
            return Err("只能提交可以读取且没有冲突的本地文件改动。".into());
        }
        if p.version != f.version || p.stage_version != f.stage_version {
            return Err(STALE.into());
        }
        let key = serde_json::to_string(&[root, &review.branch, &review.base, &p.path])
            .map_err(|_| STALE)?;
        let reviewed = access.marks.get(&key) == Some(&f.version)
            && (!f.staged || access.marks.get(&format!("{key}#")) == Some(&f.stage_version));
        let source = if f.staged { "暂存区" } else { "工作区" };
        let state = if reviewed { "" } else { " · 未审阅" };
        let note = if unresolved.contains(f.path.as_str()) {
            " · 有批注"
        } else {
            ""
        };
        let local = if repo::protected(&f.path) {
            " · 敏感文件"
        } else {
            ""
        };
        let (partial, scope) = if let Some(blocks) = &p.blocks {
            let (content, total) = super::hunks::assemble(r, &f, blocks)?;
            bytes += content.len();
            if bytes > 16 * 1024 * 1024 {
                return Err("部分提交的文件合计超过 16 MiB，请分批操作。".into());
            }
            (Some(content), format!(" · {}/{total} 块", blocks.ids.len()))
        } else {
            (None, String::new())
        };
        labels.push(format!("{source}{scope}{state}{note}{local} · {}", f.path));
        selected.push(Selected { file: f, partial })
    }
    Ok((selected, labels))
}

// The review baseline may be a branch fork, whereas a commit always starts
// at HEAD. Reuse selection so partial hunks and staged-only content agree.
pub fn candidate_diff(access: &Access, q: &super::Request) -> Result<repo::Detail> {
    let super::Action::Commit { files, .. } = &q.action else {
        return Err(STALE.into());
    };
    if files.len() != 1 {
        return Err(STALE.into());
    }
    let r = access.open(&q.path)?;
    if r.branch()? != q.branch || r.head()? != q.head {
        return Err(STALE.into());
    }
    let (mut selected, _) = selection(&r, access, files)?;
    let Selected { mut file, partial } = selected.pop().ok_or(STALE)?;
    file.old.clone_from(&file.head);
    file.old_mode.clone_from(&file.head_mode);
    let mut detail = repo::detail(&q.path, &file, file.staged)?;
    if let Some(after) = partial {
        detail.after = after;
    }
    if r.head()? != q.head || r.branch()? != q.branch {
        return Err(STALE.into());
    }
    Ok(detail)
}

// Own only the lock created here. Git's normal index stays untouched until the commit succeeds.
struct IndexLock(PathBuf, bool);
impl Drop for IndexLock {
    fn drop(&mut self) {
        if self.1 {
            let _ = fs::remove_file(&self.0);
        }
    }
}
pub(super) fn line(buf: &mut Vec<u8>, mode: &str, id: &str, path: &str, len: usize) {
    if id.is_empty() {
        buf.extend_from_slice(format!("0 {}\t{path}\0", "0".repeat(len)).as_bytes())
    } else {
        buf.extend_from_slice(format!("{mode} {id}\t{path}\0").as_bytes())
    }
}
pub(super) fn prepare_index(
    r: &Repository,
    tmp: &Path,
    head: &str,
    selected: &[Selected],
) -> Result<(String, Vec<u8>)> {
    if head.is_empty() {
        r.index(tmp, &["read-tree", "--empty"], None)?;
    } else {
        r.index(tmp, &["read-tree", head], None)?;
    }
    let mut work = vec![];
    let mut existing = vec![];
    let len = if head.is_empty() && r.run(&["rev-parse", "--show-object-format"])? == "sha256" {
        64
    } else {
        head.len().max(40)
    };
    let mut expected = BTreeMap::new();
    for f in selected {
        let partial_id = if let Some(text) = &f.partial {
            let id = r.index(
                tmp,
                &["hash-object", "-w", "--stdin"],
                Some(text.as_bytes().to_vec()),
            )?;
            line(&mut existing, &f.head_mode, &id, &f.path, len);
            Some(id)
        } else {
            None
        };
        expected.insert(&f.path, (f, partial_id));
        if f.partial.is_some() {
            continue;
        }
        if f.staged {
            line(&mut existing, &f.index_mode, &f.index, &f.path, len)
        } else {
            work.extend_from_slice(f.path.as_bytes());
            work.push(0)
        }
    }
    if !existing.is_empty() {
        r.index(tmp, &["update-index", "-z", "--index-info"], Some(existing))?;
    }
    if !work.is_empty() {
        r.index(
            tmp,
            &["add", "--pathspec-from-file=-", "--pathspec-file-nul"],
            Some(work),
        )?;
    }
    let raw = r.index(
        tmp,
        &[
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--",
        ],
        None,
    )?;
    let mut parts = raw.split_terminator('\0');
    let mut patch = vec![];
    let mut batch = vec![];
    while let Some(meta) = parts.next() {
        let fields: Vec<_> = meta.trim_start_matches(':').split_whitespace().collect();
        let path = parts.next().ok_or(STALE)?;
        let (f, partial_id) = expected.remove(&path.to_string()).ok_or(STALE)?;
        if fields.len() != 5 || !matches!(fields[4], "A" | "M" | "D" | "T") {
            return Err(STALE.into());
        }
        let (m, id) = if fields[4] == "D" {
            ("", "")
        } else {
            (fields[1], fields[3])
        };
        if let Some(partial_id) = partial_id {
            if m != f.head_mode || id != partial_id {
                return Err(STALE.into());
            }
            // Keep the full original staged blob: Git now sees only the unchosen
            // part as staged relative to the new HEAD. Leave the worktree alone.
            if f.staged {
                continue;
            }
        } else if f.staged {
            if m != f.index_mode || id != f.index {
                return Err(STALE.into());
            }
        } else {
            if m != f.mode || id.is_empty() != (f.kind == "D") {
                return Err(STALE.into());
            }
            if !id.is_empty() {
                batch.push((id.to_owned(), f.digest.clone()))
            }
        }
        line(&mut patch, m, id, path, len)
    }
    if !expected.is_empty() {
        return Err(STALE.into());
    }
    // Compare original bytes against the resulting blobs, including clean filters.
    repo::verify_blobs(&r.dir, &batch)?;
    Ok((r.index(tmp, &["write-tree"], None)?, patch))
}
pub(super) fn execute(
    r: &Repository,
    branch: &str,
    head: &str,
    selected: &[Selected],
    message: &str,
) -> std::result::Result<String, super::Failure> {
    let index = r.git_dir.join("index");
    let lock = r.git_dir.join("index.lock");
    let handle = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&lock)
        .map_err(|_| "Git 正在使用暂存区，请稍后再试。")?;
    let mut lock = IndexLock(lock, true);
    drop(handle);
    // Re-read the real index while holding the lock, including non-selected entries.
    let paths: HashSet<_> = selected.iter().map(|f| f.path.as_str()).collect();
    let current = repo::scan_matching(r.dir.to_str().ok_or(STALE)?, "HEAD", |p| paths.contains(p))?;
    let actual: BTreeMap<_, _> = current.files.iter().map(|f| (f.path.as_str(), f)).collect();
    if selected.iter().any(|f| {
        actual.get(f.path.as_str()).is_none_or(|now| {
            now.stage_version != f.stage_version
                || now.head != f.head
                || now.issue != f.issue
                || now.mode != f.mode
                || now.digest != f.digest
        })
    }) {
        return Err(STALE.into());
    }
    let temp = tempfile::Builder::new()
        .prefix("gitdesk-")
        .tempdir_in(&r.git_dir)
        .map_err(|_| "无法创建独立暂存区。")?;
    let tmp = temp.path().join("selected");
    let (tree, patch) = prepare_index(r, &tmp, head, selected)?;
    if index.exists() {
        if !index.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err("无法确认暂存区文件。".into());
        }
        fs::copy(&index, &lock.0).map_err(|_| "无法保护现有暂存区。")?;
    } else {
        fs::copy(&tmp, &lock.0).map_err(|_| "无法初始化暂存区。")?;
    }
    r.index(
        &lock.0,
        &["update-index", "-z", "--index-info"],
        Some(patch),
    )?;
    if r.branch() != Ok(branch.into()) || r.head()?.as_str() != head {
        return Err(STALE.into());
    }
    let result = r.commit(
        &["commit", "--quiet", "--cleanup=whitespace", "-F", "-"],
        Some(&tmp),
        Some(message.as_bytes().to_owned()),
    );
    let actual = r
        .head()
        .map_err(|_| "已请求提交，无法读取 HEAD，请先核实结果。")?;
    if actual == head {
        result?;
        return Err("没有产生新的提交。".into());
    }
    if result.is_err()
        || r.branch()? != branch
        || r.run(&["rev-parse", "HEAD^{tree}"])? != tree
        || r.run(&["log", "-1", "--format=%P", "HEAD"])? != head
    {
        return Err(format!("HEAD 已变为 {}，提交结果与预览不同，可能有项目钩子修改。保留原暂存区，请检查历史，勿重复提交。",&actual[..10]).into());
    }
    fs::rename(&lock.0, index).map_err(|_| {
        format!(
            "提交 {} 已创建，但暂存区更新失败，请核对状态。",
            &actual[..10]
        )
    })?;
    lock.1 = false;
    Ok(actual)
}
