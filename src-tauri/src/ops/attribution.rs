// Scan once, then look up only the file or bounded line range being inspected.
use super::{log_entries, Access, Revision};
use crate::repo::{safe_path, verify_oid, Result};
use serde::{Deserialize, Serialize};

const INVALID: &str = "无法定位提交，请刷新后重试";
pub fn authors(
    access: &Access,
    path: &str,
    file: &str,
    commits: &[String],
) -> Result<Vec<Option<Revision>>> {
    safe_path(file)?;
    if commits.len() > 2 || commits.iter().any(|id| !verify_oid(id)) {
        return Err(INVALID.into());
    }
    let repo = access.open(path)?;
    commits
        .iter()
        .map(|id| Ok(log_entries(&repo, id, Some(file))?.pop()))
        .collect()
}

#[derive(Deserialize)]
pub struct Query {
    pub file: String,
    pub commit: String,
    pub start: usize,
    pub end: usize,
    // Only supplied for an already displayed in-memory worktree or index snapshot.
    pub contents: Option<String>,
}
#[derive(Serialize, Default, Debug)]
pub struct Block {
    pub start: usize,
    pub count: usize,
    pub id: String,
    pub author: String,
    pub timestamp: i64,
    pub subject: String,
}
pub fn lines(access: &Access, path: &str, q: Query) -> Result<Vec<Block>> {
    safe_path(&q.file)?;
    if !verify_oid(&q.commit)
        || q.start == 0
        || q.end < q.start
        || q.end > 30000
        || q.end - q.start >= 128
        || q.contents
            .as_ref()
            .is_some_and(|s| s.len() > 1024 * 1024 || s.contains('\0'))
    {
        return Err(INVALID.into());
    }
    let r = access.open(path)?;
    let range = format!("{},{}", q.start, q.end);
    let mut args = vec!["blame", "--no-textconv", "--incremental", "-L", &range];
    let local = q.contents.is_some();
    // Git anchors --contents at HEAD. Never mix a stale view with a newer tip.
    if local {
        if r.head()? != q.commit {
            return Err(INVALID.into());
        }
        args.extend(["--contents", "-"]);
    } else {
        args.push(&q.commit)
    }
    args.extend(["--", &q.file]);
    let raw = r
        .call(&args, None, q.contents.map(String::into_bytes))?
        .checked()?;
    if local && r.head()? != q.commit {
        return Err(INVALID.into());
    }
    parse(&raw)
}
fn parse(raw: &str) -> Result<Vec<Block>> {
    let mut blocks: Vec<Block> = vec![];
    let mut lines = raw.lines();
    while let Some(header) = lines.next() {
        let mut fields = header.split_ascii_whitespace();
        let id = fields.next().filter(|s| verify_oid(s)).ok_or(INVALID)?;
        let start = fields.nth(1).and_then(|s| s.parse().ok()).ok_or(INVALID)?;
        let count = fields.next().and_then(|s| s.parse().ok()).ok_or(INVALID)?;
        let mut block = Block {
            start,
            count,
            id: id.into(),
            ..Default::default()
        };
        // Incremental blame emits metadata only the first time a commit appears.
        if let Some(prev) = blocks.iter().find(|b| b.id == id) {
            block.author.clone_from(&prev.author);
            block.subject.clone_from(&prev.subject);
            block.timestamp = prev.timestamp;
        }
        for line in lines.by_ref() {
            if line.starts_with("filename ") {
                break;
            }
            if let Some(s) = line.strip_prefix("author ") {
                block.author = s.chars().take(128).collect()
            }
            if let Some(s) = line.strip_prefix("author-time ") {
                block.timestamp = s.parse().unwrap_or_default()
            }
            if let Some(s) = line.strip_prefix("summary ") {
                block.subject = s.chars().take(255).collect()
            }
        }
        blocks.push(block)
    }
    Ok(blocks)
}
