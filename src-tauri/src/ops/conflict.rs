use super::{commit, Preview, Repository, STALE};
use crate::repo::{safe_path, verify_oid, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

const SPECIAL: &str = "涉及重命名、特殊文件、权限差异或不支持的冲突类型，请用其他工具处理。";
const LIMIT: &str =
    "三栏编辑支持最多 32 个冲突文件，单个版本不超过 1 MiB，所有版本合计不超过 6 MiB。";

const IN_PROGRESS: &str = "合并已启动但未能核实结果。请检查 Git 状态和历史，勿重复提交。";
const MB: usize = 1024 * 1024;
#[derive(Serialize, Debug)]
pub struct Conflict {
    pub path: String,
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
    pub merged: String,
    #[serde(skip)]
    mode: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Resolution {
    pub path: String,
    // None is an explicit deletion. An empty string creates an empty file.
    pub content: Option<String>,
}
type Entry = (String, String);
fn entries(r: &Repository, revision: &str, paths: &[String]) -> Result<BTreeMap<String, Entry>> {
    let mut args = vec!["ls-tree", "-z", "--full-tree", revision, "--"];
    args.extend(paths.iter().map(String::as_str));
    let mut result = BTreeMap::new();
    for item in r.run(&args)?.split_terminator('\0') {
        let (meta, path) = item.split_once('\t').ok_or(SPECIAL)?;
        let (mode, oid) = meta.split_once(" blob ").ok_or(SPECIAL)?;
        if !verify_oid(oid) || !matches!(mode, "100644" | "100755") {
            return Err(SPECIAL.into());
        }
        result.insert(path.to_string(), (mode.into(), oid.into()));
    }
    Ok(result)
}
pub(super) fn markers(s: &str) -> bool {
    s.lines().any(|line| {
        line.starts_with("<<<<<<<")
            || line.starts_with(">>>>>>>")
            || line.starts_with("|||||||")
            || line == "======="
    })
}

pub(super) fn inspect(r: &Repository, p: &Preview) -> Result<Vec<Conflict>> {
    if p.files.is_empty() {
        return Err(SPECIAL.into());
    }
    if p.files.len() > 32 || p.files.iter().map(String::len).sum::<usize>() > 32768 {
        return Err(LIMIT.into());
    }
    let mut stages: BTreeMap<&str, [Option<Entry>; 3]> = BTreeMap::new();
    let mut ids = Vec::new();
    for line in p.stages.split_terminator('\0') {
        let (meta, path) = line.split_once('\t').ok_or(SPECIAL)?;
        safe_path(path)?;
        let parts: Vec<_> = meta.split(' ').collect();
        if parts.len() != 3 || !matches!(parts[0], "100644" | "100755") || !verify_oid(parts[1]) {
            return Err(SPECIAL.into());
        }
        let n = match parts[2] {
            "1" => 0,
            "2" => 1,
            "3" => 2,
            _ => return Err(SPECIAL.into()),
        };
        let slot = &mut stages.entry(path).or_default()[n];
        if slot.replace((parts[0].into(), parts[1].into())).is_some() {
            return Err(SPECIAL.into());
        }
        ids.push(parts[1].to_owned());
    }
    let left = entries(r, &p.head, &p.files)?;
    let right = entries(r, &p.other, &p.files)?;
    let merged = entries(r, &p.tree, &p.files)?;
    ids.extend(merged.values().map(|(_, id)| id.clone()));
    let data: HashMap<_, _> = ids
        .iter()
        .cloned()
        .zip(r.read_blobs(&ids, 6 * MB)?)
        .collect();
    let mut result = vec![];
    for (path, [base, ours, theirs]) in stages {
        let (mode, id) = merged.get(path).ok_or(SPECIAL)?;
        if ours.as_ref() != left.get(path)
            || theirs.as_ref() != right.get(path)
            || [&base, &ours, &theirs]
                .iter()
                .filter(|s| s.is_some())
                .count()
                < 2
            || [&ours, &theirs]
                .into_iter()
                .flatten()
                .any(|(m, _)| m != mode)
        {
            return Err(SPECIAL.into());
        }
        let read = |entry: Option<Entry>| entry.map(|(_, id)| data[&id].clone());
        let file = Conflict {
            path: path.into(),
            mode: mode.clone(),
            base: read(base),
            ours: read(ours),
            theirs: read(theirs),
            merged: data[id].clone(),
        };
        if [&file.ours, &file.theirs, &file.base]
            .into_iter()
            .flatten()
            .any(|s| markers(s))
        {
            return Err("源文件已有冲突标记，请先核对原文。".into());
        }
        result.push(file);
    }
    Ok(result)
}
pub(super) fn validate(p: &Preview, files: &[Resolution]) -> Result<()> {
    if files.len() != p.conflicts.len() {
        return Err("每个冲突文件都需要处理。".into());
    }
    let mut total = 0;
    for (src, out) in p.conflicts.iter().zip(files) {
        if src.path != out.path {
            return Err(STALE.into());
        }
        if let Some(s) = &out.content {
            if s.contains('\0') || markers(s) {
                return Err("合并结果含有冲突标记或二进制内容，请重新检查。".into());
            }
            total += s.len();
            if s.len() > MB || total > 6 * MB {
                return Err(LIMIT.into());
            }
        } else if src.ours.is_some() && src.theirs.is_some() {
            return Err("未检测到删除冲突，无法删除该文件。".into());
        }
    }
    Ok(())
}
// Build the intended final tree before touching the real index or working directory.
pub(super) fn resolved_tree(r: &Repository, p: &Preview, files: &[Resolution]) -> Result<String> {
    let tmp = tempfile::tempdir_in(&r.git_dir).map_err(|_| "无法创建合并临时目录。")?;
    let idx = tmp.path().join("resolved");
    r.index(&idx, &["read-tree", &p.tree], None)?;
    let mut patch = vec![];
    for (src, out) in p.conflicts.iter().zip(files) {
        let id = if let Some(s) = &out.content {
            let id = r
                .call(
                    &["hash-object", "-w", "--stdin"],
                    None,
                    Some(s.as_bytes().to_vec()),
                )?
                .checked()?;
            if !verify_oid(&id) {
                return Err(STALE.into());
            }
            id
        } else {
            String::new()
        };
        commit::line(&mut patch, &src.mode, &id, &out.path, p.head.len());
    }
    r.index(&idx, &["update-index", "-z", "--index-info"], Some(patch))?;
    r.index(&idx, &["write-tree"], None)
}
pub(super) fn apply(
    r: &Repository,
    p: &Preview,
    source: &str,
    files: &[Resolution],
) -> std::result::Result<String, super::Failure> {
    apply_checked(r, p, source, files, false)
}
pub(super) fn apply_checked(
    r: &Repository,
    p: &Preview,
    source: &str,
    files: &[Resolution],
    detached: bool,
) -> std::result::Result<String, super::Failure> {
    let valid_head = || -> Result<bool> {
        Ok(r.head()? == p.head
            && if detached {
                r.call(&["symbolic-ref", "-q", "HEAD"], None, None)?.code == 1
            } else {
                r.branch()? == p.branch && super::resolve(r, source)? == p.other
            })
    };
    let tree = resolved_tree(r, p, files)?;
    r.require_idle()?;
    r.clean()?;
    if !valid_head()? {
        return Err(STALE.into());
    }
    let merge = r.call(
        &[
            "-c",
            "merge.conflictStyle=diff3",
            "-c",
            "rerere.enabled=false",
            "merge",
            "--no-edit",
            "--no-commit",
            "--no-ff",
            "--no-squash",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-rerere-autoupdate",
            &p.other,
        ],
        None,
        None,
    )?;
    if merge.code != 1 {
        return Err(format!("实际合并没有产生预期冲突。{IN_PROGRESS}").into());
    }
    let valid = || -> Result<bool> {
        Ok(valid_head()? && r.run(&["rev-parse", "--verify", "MERGE_HEAD"])? == p.other)
    };
    // Guard against rerere, alternate merge strategies and changes after the preview.
    if !valid()?
        || r.run(&["ls-files", "--unmerged", "-z"])? != p.stages
        || r.run(&["rev-parse", "--verify", "AUTO_MERGE"])? != p.tree
        || r.call(
            &[
                "diff",
                "--quiet",
                "--no-ext-diff",
                "--no-textconv",
                &p.tree,
                "--",
            ],
            None,
            None,
        )?
        .code
            != 0
    {
        return Err(format!("冲突或工作区与预览不同。{IN_PROGRESS}").into());
    }
    let tree_arg = format!("--source={tree}");
    let mut args = vec![
        "restore",
        &tree_arg,
        "--staged",
        "--worktree",
        "--no-recurse-submodules",
        "--",
    ];
    // Git restore cannot remove an unmerged index entry missing from the target tree.
    let mut remove = vec!["rm", "--"];
    let initial = args.len();
    for f in files {
        if f.content.is_some() {
            args.push(&f.path)
        } else {
            remove.push(&f.path)
        }
    }
    if args.len() > initial {
        r.run(&args)
            .map_err(|_| format!("无法应用所选结果。{IN_PROGRESS}"))?;
    }
    if remove.len() > 2 {
        r.run(&remove)
            .map_err(|_| format!("无法确认所选删除项。{IN_PROGRESS}"))?;
    }
    if !valid()? || r.run(&["write-tree"])? != tree {
        return Err(format!("解决后的索引与预览不同。{IN_PROGRESS}").into());
    }
    let name = source
        .strip_prefix("refs/heads/")
        .or_else(|| source.strip_prefix("refs/remotes/"))
        .unwrap_or(source);
    let msg = format!("合并 {name} 到 {} 并解决冲突", p.branch);
    r.commit(&["commit", "--quiet", "-m", &msg], None, None)
        .map_err(|mut e| {
            e.message.push_str(IN_PROGRESS);
            e
        })?;
    let actual = r.head()?;
    if !verify_oid(&actual)
        || (if detached {
            r.call(&["symbolic-ref", "-q", "HEAD"], None, None)?.code != 1
        } else {
            r.branch()? != p.branch
        })
        || r.run(&["rev-parse", "HEAD^{tree}"])? != tree
        || r.run(&["log", "-1", "--format=%P", "HEAD"])? != format!("{} {}", p.head, p.other)
    {
        return Err(format!("最终提交和预览不一致。{IN_PROGRESS}").into());
    }
    Ok(format!(
        "已解决 {} 个文件的冲突，合并到 {}，本地提交 {}。",
        files.len(),
        p.branch,
        &actual[..10]
    ))
}
