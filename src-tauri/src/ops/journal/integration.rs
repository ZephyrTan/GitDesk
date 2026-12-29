//! Trace a commit from a particular branch tip down its first-parent chain.
//! A branch name is only a current reference, never the historical identity.
use super::{branch_snapshot, revision, verify_oid, Access, Result, Revision, INVALID, STALE};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Integration {
    Direct,
    Merge {
        commit: Revision,
        sources: Vec<usize>,
    },
}

const LIMIT: usize = 10_000;
const UNKNOWN: &str = "在本机记录中无法确认合入点，请刷新分支或检查仓库历史是否完整。";

pub fn trace(
    access: &Access,
    path: &str,
    id: &str,
    target: &str,
    tip: &str,
) -> Result<Integration> {
    if !verify_oid(id) || !verify_oid(tip) {
        return Err(INVALID.into());
    }
    let repo = access.open(path)?;
    if branch_snapshot(&repo, None)?
        .tips
        .get(target)
        .map(String::as_str)
        != Some(tip)
    {
        return Err(STALE.into());
    }
    if tip == id {
        return Ok(Integration::Direct);
    }
    // Keep all and only nodes that are both descendants of id and ancestors
    // of tip. First-parent traversal alone would have hidden the side branch.
    let graph = repo.run(&[
        "rev-list",
        "--topo-order",
        "--ancestry-path",
        "--parents",
        &format!("--max-count={}", LIMIT + 1),
        &format!("{id}..{tip}"),
        "--",
    ])?;
    let Some((found, sources)) = entry(&graph, id, tip)? else {
        return Ok(Integration::Direct);
    };
    if repo.shallow {
        return Err("浅克隆的父提交可能缺失，无法核实最早的合入点。".into());
    }
    let commit = revision(&repo, found)?;
    if commit.parents.len() < 2 || sources.iter().any(|i| *i >= commit.parents.len()) {
        return Err(UNKNOWN.into());
    }
    Ok(Integration::Merge { commit, sources })
}

fn entry<'a>(graph: &'a str, id: &str, tip: &'a str) -> Result<Option<(&'a str, Vec<usize>)>> {
    let mut nodes = HashMap::new();
    for (i, line) in graph.lines().enumerate() {
        // A truncated walk would make a missing first parent ambiguous.
        if i >= LIMIT {
            return Err("合入路径超过 10,000 条记录，无法安全确认合入点。".into());
        }
        let (oid, parents) = line.split_once(' ').ok_or(UNKNOWN)?;
        nodes.insert(oid, parents);
    }
    let mut cursor = tip;
    for _ in 0..=nodes.len() {
        if cursor == id {
            return Ok(None);
        }
        let parents = nodes.get(cursor).ok_or(UNKNOWN)?;
        let mut iter = parents.split_ascii_whitespace();
        let first = iter.next().ok_or(UNKNOWN)?;
        if first == id || nodes.contains_key(first) {
            cursor = first;
            continue;
        }
        let sources: Vec<_> = iter
            .enumerate()
            .filter_map(|(n, p)| (p == id || nodes.contains_key(p)).then_some(n + 1))
            .collect();
        if sources.is_empty() {
            return Err(UNKNOWN.into());
        }
        return Ok(Some((cursor, sources)));
    }
    Err(UNKNOWN.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incomplete_or_reordered_walk_never_guesses() {
        assert!(entry("x base", "absent", "x").is_err());
        assert!(entry(&"x parent\n".repeat(LIMIT + 1), "parent", "x").is_err());
        assert!(entry("first start\nlast first", "start", "last")
            .unwrap()
            .is_none());
        assert_eq!(
            entry(
                "via start\nentry base start via\nnewer entry start",
                "start",
                "newer"
            )
            .unwrap(),
            Some(("entry", vec![1, 2]))
        );
    }
}
