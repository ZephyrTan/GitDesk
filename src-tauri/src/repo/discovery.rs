use super::{git, root, Result};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Default, Serialize)]
pub struct Discovery {
    pub roots: Vec<String>,
    pub duplicates: usize,
    pub invalid: usize,
}

fn directory_id(path: &Path) -> Option<(u64, u64)> {
    let m = fs::metadata(path).ok()?;
    m.is_dir().then(|| (m.dev(), m.ino()))
}

fn candidates(paths: Vec<String>, children: bool, invalid: &mut usize) -> Result<Vec<PathBuf>> {
    if !children {
        return Ok(paths.into_iter().map(PathBuf::from).collect());
    }
    let [parent] = paths.as_slice() else {
        return Err("请选择一个父目录。".into());
    };
    let mut found = Vec::new();
    for entry in fs::read_dir(parent).map_err(|_| "无法读取父目录，请检查访问权限。")?
    {
        let Ok(entry) = entry else {
            *invalid += 1;
            continue;
        };
        if entry.file_name() == ".git" {
            continue;
        }
        // Do not follow links out of a selected parent. An explicitly picked
        // repository may still be a link, and gets resolved below.
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => found.push(entry.path()),
            Err(_) => *invalid += 1,
            _ => {}
        }
    }
    found.sort_unstable();
    Ok(found)
}

// One read-only discovery per batch. No status, diff, fetch or index refresh.
pub fn discover_projects(
    paths: Vec<String>,
    children: bool,
    existing: Vec<String>,
) -> Result<Discovery> {
    let start = Instant::now();
    let mut report = Discovery::default();
    let candidates = candidates(paths, children, &mut report.invalid)?;
    let configured: HashSet<_> = existing.into_iter().map(PathBuf::from).collect();
    // File identity also catches case aliases on macOS, without conflating
    // independent worktrees sharing the same Git common directory.
    let mut seen: HashSet<_> = configured
        .iter()
        .filter_map(|path| directory_id(path))
        .collect();
    for candidate in candidates {
        if start.elapsed() > Duration::from_secs(30) {
            return Err("识别仓库超时，本批没有导入。请分批选择目录。".into());
        }
        if configured.contains(&candidate) {
            report.duplicates += 1;
            continue;
        }
        let Some(canonical) = candidate.to_str().and_then(|path| root(path).ok()) else {
            report.invalid += 1;
            continue;
        };
        let Some(id) = directory_id(&canonical) else {
            report.invalid += 1;
            continue;
        };
        if configured.contains(&canonical) || seen.contains(&id) {
            report.duplicates += 1;
            continue;
        }
        // A stray .git entry or a nested folder inheriting its parent's repo
        // must not be accepted. This supports both .git directories and files.
        let Some(path) = canonical.to_str() else {
            report.invalid += 1;
            continue;
        };
        let valid = git(&canonical, &["rev-parse", "--show-toplevel"], 8192)
            .is_ok_and(|raw| raw.strip_suffix(b"\n") == Some(path.as_bytes()));
        if valid {
            seen.insert(id);
            report.roots.push(path.to_owned());
        } else {
            report.invalid += 1
        }
    }
    Ok(report)
}
