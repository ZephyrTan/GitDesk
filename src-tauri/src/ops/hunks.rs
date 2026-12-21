// The webview sends only the snapshot id and ordinal numbers. Never accept patch
// text or object ids supplied by the UI for writing into the index.
use super::{commit, Access, Action, Repository, Request, STALE};
use crate::repo::{self, Change, Result};
use serde::{Deserialize, Serialize};

const WHOLE: &str =
    "仅支持内容发生变化的普通 UTF-8 文本（两侧各不超过 1 MiB，权限不变）。这个文件仍可整份提交。";
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    pub token: String,
    pub ids: Vec<usize>,
}
#[derive(Serialize)]
pub struct Block {
    pub old: usize,
    pub new: usize,
    pub removed: String,
    pub added: String,
}
#[derive(Serialize)]
pub struct View {
    pub token: String,
    pub blocks: Vec<Block>,
    #[serde(skip)]
    unchanged: Vec<String>,
}

pub fn view(access: &Access, q: &Request) -> Result<View> {
    let Action::Commit { files, .. } = &q.action else {
        return Err(STALE.into());
    };
    if files.len() != 1 || files[0].blocks.is_some() {
        return Err(STALE.into());
    }
    let r = access.open(&q.path)?;
    r.require_idle()?;
    if r.branch()? != q.branch || r.head()? != q.head {
        return Err(STALE.into());
    }
    let (items, _) = commit::selection(&r, access, files)?;
    read(&r, &items[0])
}

// A zero-length range names the line BEFORE the insertion.
fn range(field: Option<&str>, sign: char) -> Result<(usize, usize)> {
    let field = field.and_then(|s| s.strip_prefix(sign)).ok_or(STALE)?;
    let (at, n) = field.split_once(',').unwrap_or((field, "1"));
    let n: usize = n.parse().map_err(|_| STALE)?;
    let at: usize = at.parse().map_err(|_| STALE)?;
    let start = at.checked_sub(usize::from(n != 0)).ok_or(STALE)?;
    Ok((start, start.checked_add(n).ok_or(STALE)?))
}
fn read(r: &Repository, f: &Change) -> Result<View> {
    let mode = if f.staged { &f.index_mode } else { &f.mode };
    if !matches!(mode.as_str(), "100644" | "100755") || *mode != f.head_mode || f.head.is_empty() {
        return Err(WHOLE.into());
    }
    let mut local = f.clone();
    local.old.clone_from(&f.head);
    local.old_mode.clone_from(&f.head_mode);
    let data = repo::detail(r.dir.to_str().ok_or(STALE)?, &local, f.staged)?;
    if data.bytes.is_some() {
        return Err(WHOLE.into());
    }
    let mut args = vec![
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--unified=0",
        "--inter-hunk-context=0",
        "--diff-algorithm=myers",
        "--no-indent-heuristic",
    ];
    if f.staged {
        args.push("--cached")
    }
    args.extend(["HEAD", "--", &f.path]);
    let patch = r.run(&args)?;
    // Read Git's coordinates, splice original bytes (including CRLF and an
    // absent final newline), and verify every unchanged interval on both sides.
    let old: Vec<_> = data.before.split_inclusive('\n').collect();
    let new: Vec<_> = data.after.split_inclusive('\n').collect();
    let (mut a, mut b) = (0, 0);
    let mut blocks = vec![];
    let mut unchanged = vec![];
    for line in patch.lines().filter_map(|s| s.strip_prefix("@@ ")) {
        if blocks.len() >= 500 {
            return Err("超过 500 个代码块，请按整份文件提交。".into());
        }
        let mut parts = line.split_whitespace();
        let (x, end) = range(parts.next(), '-')?;
        let (y, next) = range(parts.next(), '+')?;
        if end > old.len() || next > new.len() || x < a || y < b || old[a..x] != new[b..y] {
            return Err(STALE.into());
        }
        unchanged.push(old[a..x].concat());
        blocks.push(Block {
            old: x + 1,
            new: y + 1,
            removed: old[x..end].concat(),
            added: new[y..next].concat(),
        });
        (a, b) = (end, next);
    }
    if blocks.is_empty() {
        return Err(WHOLE.into());
    }
    if old[a..] != new[b..] {
        return Err("Git 转换后的内容与原文件不同，请整份提交。".into());
    }
    unchanged.push(old[a..].concat());
    let token = repo::hash(
        &serde_json::to_vec(&(&f.path, &f.head, &f.stage_version, &f.version, &blocks))
            .map_err(|_| STALE)?,
    );
    Ok(View {
        token,
        blocks,
        unchanged,
    })
}

pub(super) fn assemble(r: &Repository, f: &Change, pick: &Selection) -> Result<(String, usize)> {
    let view = read(r, f)?;
    let total = view.blocks.len();
    if pick.token != view.token
        || pick.ids.is_empty()
        || pick.ids.len() >= total
        || pick.ids.last().is_none_or(|i| *i >= total)
        || pick.ids.windows(2).any(|w| w[0] >= w[1])
    {
        return Err(STALE.into());
    }
    let mut content = String::new();
    for (i, h) in view.blocks.iter().enumerate() {
        content.push_str(&view.unchanged[i]);
        content.push_str(if pick.ids.binary_search(&i).is_ok() {
            &h.added
        } else {
            &h.removed
        });
    }
    content.push_str(&view.unchanged[total]);
    Ok((content, total))
}
