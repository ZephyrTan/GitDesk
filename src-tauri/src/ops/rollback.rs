use super::{commit, Access, Pick, Preview, Repository, STALE};
use crate::repo::{Change, Result};
use std::time::Duration;
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use wait_timeout::ChildExt;

fn absent(f: &Change, head: bool) -> bool {
    if head {
        f.head.is_empty()
    } else {
        f.index.is_empty()
    }
}

fn needs_approval(f: &Change, head: bool) -> bool {
    // A staged deletion and untracked replacement can share one Git path.
    f.kind == "U" || absent(f, head)
}

// Never replace a directory (even when Git reports a deleted file), or follow
// a link in a parent directory. A deleted path may now hide an ignored file.
fn check_path(dir: &Path, f: &Change) -> Result<PathBuf> {
    let path = dir.join(&f.path);
    for parent in path.ancestors().skip(1).take_while(|p| *p != dir) {
        match fs::symlink_metadata(parent) {
            Ok(m) if m.is_dir() => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            _ => return Err("父目录已变化或包含链接，无法安全回滚。".into()),
        }
    }
    match fs::symlink_metadata(&path) {
        Ok(m) if (m.is_file() || m.is_symlink()) && !f.mode.is_empty() => {}
        Err(e) if e.kind() == ErrorKind::NotFound && f.mode.is_empty() => {}
        _ => return Err("目标路径已变化或被其他文件占用，请刷新后检查。".into()),
    }
    Ok(path)
}

pub(super) fn plan(
    r: &Repository,
    access: &Access,
    p: &mut Preview,
    files: &[Pick],
    head: bool,
    remove: &[String],
) -> Result<()> {
    if files.is_empty() || files.iter().any(|f| f.blocks.is_some()) {
        return Err("请选择要回滚的完整文件。".into());
    }
    (p.selected, _) = commit::selection(r, access, files)?;
    let mut approved: HashSet<_> = remove.iter().map(String::as_str).collect();
    for f in &p.selected {
        if !head && !f.unstaged {
            return Err("仅有暂存改动，请选择恢复到 HEAD。".into());
        }
        check_path(&r.dir, f)?;
        // No Git source means potential data loss. Require explicit consent for
        // this exact path, independently of the file selection and version.
        let missing = absent(f, head);
        if approved.remove(f.path.as_str()) != needs_approval(f, head) {
            return Err(STALE.into());
        }
        let label = match (missing, f.mode.is_empty(), head) {
            (true, true, _) => "取消暂存新增",
            (true, false, _) => "移到废纸篓",
            (false, _, true) if f.kind == "U" => "移到废纸篓后恢复 HEAD",
            (false, _, true) => "恢复到 HEAD",
            _ => "恢复到暂存区版本",
        };
        p.files.push(format!("{label} · {}", f.path));
    }
    // Even a literal Git pathspec matches descendants. Don't restore a staged
    // deletion over a replacement tree (or the reverse), including if the
    // replacement has already been removed from disk.
    if head
        && p.selected
            .iter()
            .any(|f| f.index.is_empty() && !f.head.is_empty())
    {
        let paths = r.run(&["ls-files", "--cached", "-z"])?;
        let indexed: std::collections::BTreeSet<_> = paths.split_terminator('\0').collect();
        for f in p
            .selected
            .iter()
            .filter(|f| f.index.is_empty() && !f.head.is_empty())
        {
            let prefix = format!("{}/", f.path);
            let child = indexed
                .range(prefix.as_str()..)
                .next()
                .is_some_and(|path| path.starts_with(&prefix));
            if child
                || f.path
                    .match_indices('/')
                    .any(|(i, _)| indexed.contains(&f.path[..i]))
            {
                return Err("文件与目录发生替换，请先核对暂存区，避免改变其他路径。".into());
            }
        }
    }
    if !approved.is_empty() {
        return Err(STALE.into());
    }
    p.summary = format!(
        "回滚 {} 个文件，移到废纸篓 {} 个。",
        p.selected.len(),
        p.selected
            .iter()
            .filter(|f| needs_approval(f, head) && !f.mode.is_empty())
            .count()
    );
    Ok(())
}

fn trash(paths: &[PathBuf]) -> Result<()> {
    for batch in paths.chunks(64) {
        let mut child = Command::new("/usr/bin/trash")
            .arg("-s")
            .args(batch)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "系统废纸篓工具不可用，已停止回滚。")?;
        let ok = match child.wait_timeout(Duration::from_secs(30)) {
            Ok(Some(status)) => status.success(),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                false
            }
        };
        if !ok
            || batch
                .iter()
                .any(|p| !matches!(p.symlink_metadata(),Err(e) if e.kind()==ErrorKind::NotFound))
        {
            return Err(
                "移到废纸篓失败，已停止回滚。请检查废纸篓和工作区，未永久删除文件。".into(),
            );
        }
    }
    Ok(())
}

pub(super) fn execute(r: &Repository, p: &Preview, head: bool) -> Result<String> {
    apply(r, p, head, trash)
}

pub(super) fn apply(
    r: &Repository,
    p: &Preview,
    head: bool,
    recycle: impl FnOnce(&[PathBuf]) -> Result<()>,
) -> Result<String> {
    let mut move_out = vec![];
    let mut restore = vec![];
    let mut unstage = vec![];
    for f in &p.selected {
        let path = check_path(&r.dir, f)?;
        if needs_approval(f, head) && !f.mode.is_empty() {
            move_out.push(path)
        }
        if absent(f, head) {
            if head && !f.index.is_empty() {
                unstage.push(f.path.as_str())
            }
        } else {
            restore.push(f.path.as_str());
        }
    }
    if !move_out.is_empty() {
        recycle(&move_out)?;
    }
    // Literal NUL-separated leaves only. Never pass a folder or a wildcard to
    // Git, and never ask Git to unlink a new file from the working tree.
    for (paths, worktree) in [(&restore, true), (&unstage, false)] {
        if paths.is_empty() {
            continue;
        }
        let args = if worktree {
            let mut args = vec![
                "restore",
                "--worktree",
                "--overlay",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ];
            if head {
                args.extend(["--staged", "--source", p.head.as_str()]);
            }
            args
        } else {
            // Exact index entries only. HEAD may contain a directory here.
            vec!["update-index", "--force-remove", "-z", "--stdin"]
        };
        let mut input = paths.join("\0").into_bytes();
        input.push(0);
        r.call(&args, None, Some(input))
            .and_then(|out| out.checked())
            .map_err(|e| {
                format!("回滚未完整执行，部分路径可能已处理。请刷新并核对工作区和废纸篓。{e}")
            })?;
    }
    Ok(format!(
        "已回滚 {} 个文件，移到废纸篓 {} 个。",
        p.selected.len(),
        move_out.len()
    ))
}
