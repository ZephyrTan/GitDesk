//! Switching an existing branch or creating one from an explicit remote-tracking ref.
use super::{paths, remote, Action, Preview, Repository, STALE};
use crate::repo::{verify_oid, Result};

pub(super) fn plan(r: &Repository, p: &mut Preview, source: &str) -> Result<()> {
    r.clean()?;
    let tracking = source.strip_prefix("refs/remotes/");
    let name = if let Some(remote_ref) = tracking {
        let (remote_name, branch) = remote_ref.split_once('/').ok_or(STALE)?;
        if !remote::names(r)?.iter().any(|n| n == remote_name) {
            return Err("远端配置已变化，请刷新分支列表。".into());
        }
        branch
    } else {
        source.strip_prefix("refs/heads/").ok_or(STALE)?
    };
    if name == p.branch
        || name.starts_with('-')
        || name == "HEAD"
        || source.ends_with("/HEAD")
        || r.call(&["check-ref-format", "--branch", name], None, None)?
            .code
            != 0
    {
        return Err("请选择其他有效分支。".into());
    }
    // Read both names together. Never repoint a branch that appeared after preview.
    let local = format!("refs/heads/{name}");
    let mut args = vec!["for-each-ref",
        "--format=%(refname)%09%(objectname)%09%(symref)%09%(if)%(worktreepath)%(then)1%(else)0%(end)",
        source];
    if tracking.is_some() {
        args.push(&local);
    }
    for line in r.run(&args)?.lines() {
        let mut fields = line.split('\t');
        let reference = fields.next().ok_or(STALE)?;
        if tracking.is_some() && reference == local {
            return Err("同名本地分支已存在，请刷新并选择本地分支。".into());
        }
        if reference != source {
            continue;
        }
        let id = fields.next().ok_or(STALE)?;
        if !verify_oid(id) || fields.next() != Some("") {
            return Err("无法切换到符号引用或无效分支。".into());
        }
        if fields.next() == Some("1") {
            return Err("目标分支已在其他工作区打开，请在那里操作。".into());
        }
        p.other = id.to_owned();
    }
    if p.other.is_empty() {
        return Err("所选分支已不存在，请刷新。".into());
    }
    p.target = name.into();
    p.files = paths(r, &p.head, &p.other)?;
    p.summary = if let Some(remote_ref) = tracking {
        format!("从 {} 切到新建的本地分支 {name}，跟踪 {remote_ref}（{}）。使用本机保存的远端版本，不拉取或推送。",p.branch,&p.other[..10])
    } else {
        format!(
            "从 {} 切换到本地分支 {name}（{}），同步更新工作区。",
            p.branch,
            &p.other[..10]
        )
    };
    Ok(())
}

pub(super) fn execute(r: &Repository, p: &Preview, action: &Action) -> Result<String> {
    let mut args = vec![
        "switch",
        "--no-guess",
        "--no-overwrite-ignore",
        "--no-recurse-submodules",
    ];
    let mut track = None;
    match action {
        Action::Create { .. } => args.extend(["--no-track", "-c", &p.target, &p.other]),
        Action::Switch { source } if source.starts_with("refs/remotes/") => {
            // -c (never -C) lets Git enforce name collisions and worktree locks.
            args.extend(["--track=direct", "-c", &p.target, "--", source]);
            track = Some(source);
        }
        Action::Switch { .. } => args.extend(["--", &p.target]),
        _ => return Err(STALE.into()),
    }
    r.run(&args)?;
    if r.branch()? != p.target || r.head()? != p.other {
        return Err("切换结果与预览不符，请刷新查看当前分支。".into());
    }
    if let Some(source) = track {
        let upstream = r.run(&["rev-parse", "--symbolic-full-name", "@{upstream}"]);
        if upstream.as_ref().ok() != Some(source) {
            return Err("本地分支已切换，但跟踪关系未能核实，请检查上游配置。".into());
        }
        return Ok(format!(
            "已切换到 {}，跟踪 {}。",
            p.target,
            source.trim_start_matches("refs/remotes/")
        ));
    }
    Ok(format!("已切换到 {}。", p.target))
}
