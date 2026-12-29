use super::{command::Repository, history, push_sync, Preview, STALE};
use crate::repo::{hash, verify_oid, Result};

pub(super) fn names(r: &Repository) -> Result<Vec<String>> {
    Ok(r.run(&["remote"])?
        .lines()
        .filter(|n| {
            !n.starts_with('-')
                && !n.is_empty()
                && n.chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
        })
        .map(str::to_string)
        .collect())
}
pub(super) fn target(r: &Repository, n: &str, push: bool) -> Result<String> {
    if !names(r)?.iter().any(|x| x == n) {
        return Err("请选择仓库中已配置的远端。".into());
    }
    let url = r.run(&["remote", "get-url", "--all", n])?;
    if url.is_empty()
        || url.lines().count() != 1
        || url.contains("::") && !url.starts_with("ssh://")
    {
        return Err("此远端配置了多个地址或自定义传输，无法确认目标。".into());
    }
    if push {
        let mirror = r.call(
            &["config", "--bool", "--get", &format!("remote.{n}.mirror")],
            None,
            None,
        )?;
        if mirror.code != 1 && mirror.checked()? != "false" {
            return Err("不能向镜像远端推送。".into());
        }
        if r.run(&["remote", "get-url", "--push", "--all", n])? != url {
            return Err("拉取和推送地址不同或有多个推送地址，无法核对单一目标。".into());
        }
    }
    Ok(url)
}
pub(super) fn tip(r: &Repository, n: &str, branch: &str) -> Result<String> {
    let target = format!("refs/heads/{branch}");
    let result = r.run(&["ls-remote", "--refs", n, &target])?;
    if result.is_empty() {
        return Ok(String::new());
    }
    let (sha, reference) = result.split_once('\t').ok_or(STALE)?;
    if reference != target || !verify_oid(sha) {
        return Err("无法确认远端分支。".into());
    }
    Ok(sha.into())
}
pub(super) fn plan_fetch(r: &Repository, n: &str, p: &mut Preview) -> Result<()> {
    p.binding = hash(target(r, n, false)?.as_bytes());
    p.summary = format!("获取 {n} 的分支到本地远端引用，不切换分支，不合并。");
    p.target = format!("{n}/*");
    Ok(())
}

fn check_name(r: &Repository, name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 255
        || name == "HEAD"
        || name.starts_with('-')
        || name.starts_with("refs/")
        || name.contains('\0')
        || r.call(
            &["check-ref-format", &format!("refs/heads/{name}")],
            None,
            None,
        )?
        .code
            != 0
    {
        return Err("请填写有效的分支名，不含远端前缀或完整引用路径。".into());
    }
    Ok(())
}

pub(super) fn local_tip(r: &Repository, source: &str) -> Result<String> {
    check_name(r, source)?;
    let id = r
        .run(&[
            "show-ref",
            "--verify",
            "--hash",
            &format!("refs/heads/{source}"),
        ])
        .map_err(|_| "本地源分支不存在，请刷新后重新选择。")?;
    if !verify_oid(&id) {
        return Err(STALE.into());
    }
    Ok(id)
}

pub(super) fn plan_push(
    r: &Repository,
    n: &str,
    dest: &str,
    p: &mut Preview,
    after_commit: bool,
) -> Result<()> {
    bind_push(r, n, dest, p)?;
    let remote = tip(r, n, dest)?;
    if !after_commit && remote == p.head {
        p.blocked = "远端已是这个版本，无需推送。".into();
        return Ok(());
    }
    if !remote.is_empty() && remote != p.head {
        if p.head.is_empty() {
            return Err("远端已有历史，请先在本地建立共同起点。".into());
        }
        if r.call(
            &["merge-base", "--is-ancestor", &remote, &p.head],
            None,
            None,
        )?
        .code
            != 0
        {
            p.sync = true;
            p.commits = history(r, &p.head)?;
            p.other = remote;
            let start = if after_commit {
                "先提交勾选内容，再拉取"
            } else {
                "先拉取"
            };
            let next = if p.branch == dest {
                "同步本地同名分支，再推送。没有待推提交时仅同步。"
            } else {
                "在临时工作区把源分支合入远端目标后推送。不会把目标的改动合回源分支。"
            };
            p.summary = format!("{start} {}（{}），{next}", p.target, &p.other[..10]);
            return Ok(());
        }
        p.commits = history(r, &format!("{remote}..{}", p.head))?;
    } else if remote.is_empty() && !p.head.is_empty() {
        p.commits = history(r, &p.head)?;
    }
    p.summary = if after_commit {
        let operation = if remote.is_empty() {
            "新建"
        } else {
            "更新"
        };
        format!(
            "在 {} 提交勾选的 {} 个文件，再{operation}远端分支 {} 并推送。",
            p.branch,
            p.files.len(),
            p.target
        )
    } else if remote.is_empty() {
        format!(
            "确认后新建远端分支 {}，推送源分支的提交 {}。",
            p.target,
            &p.head[..10]
        )
    } else {
        format!(
            "将远端 {} 更新到 {}，仅推送这一个分支。",
            &remote[..10],
            &p.head[..10]
        )
    };
    p.other = remote;
    Ok(())
}

pub(super) fn push_after_commit(
    r: &Repository,
    n: &str,
    dest: &str,
    p: &Preview,
    conflict: &mut Option<push_sync::Pending>,
) -> Result<String> {
    // Hooks may have changed the remote or branch while the local commit was created.
    r.require_idle()?;
    if hash(target(r, n, true)?.as_bytes()) != p.binding
        || tip(r, n, dest)? != p.other
        || r.branch()? != p.branch
        || r.head()? != p.head
    {
        return Err("远端或分支已变化，已停止推送。".into());
    }
    execute_push(r, n, dest, p, conflict)
}
pub(super) fn fetch(r: &Repository, n: &str, spec: &str) -> Result<()> {
    r.run(&[
        "fetch",
        "--atomic",
        "--no-prune",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--refmap=",
        n,
        spec,
    ])?;
    Ok(())
}

pub(super) fn execute_fetch(r: &Repository, n: &str, p: &Preview) -> Result<String> {
    if hash(target(r, n, false)?.as_bytes()) != p.binding {
        return Err(STALE.into());
    }
    let spec = format!("refs/heads/*:refs/remotes/{n}/*");
    fetch(r, n, &spec)?;
    Ok(format!("已获取 {n} 的远端分支，当前工作区未切换。"))
}

pub(super) fn execute_push(
    r: &Repository,
    n: &str,
    dest: &str,
    p: &Preview,
    conflict: &mut Option<push_sync::Pending>,
) -> Result<String> {
    if hash(target(r, n, true)?.as_bytes()) != p.binding || local_tip(r, &p.branch)? != p.head {
        return Err(STALE.into());
    }
    if p.sync {
        return push_sync::start(r, n, dest, p, conflict);
    }
    send(r, n, dest, &p.head)
}
pub(super) fn send(r: &Repository, n: &str, dest: &str, id: &str) -> Result<String> {
    let spec = format!("{id}:refs/heads/{dest}");
    let sent = r.run(&[
        "push",
        "--no-follow-tags",
        "--recurse-submodules=no",
        "--porcelain",
        n,
        &spec,
    ]);
    let latest = tip(r, n, dest);
    if latest.as_deref() == Ok(id) {
        return Ok(format!("已核对 {n}/{dest}，远端提交为 {}。", &id[..10]));
    }
    if let Err(e) = sent {
        return Err(format!("{e} 远端未核实为目标版本，请先检查再重试。"));
    }
    Err("推送命令已返回，但远端未能核实为目标版本。请先获取并检查，勿重复推送。".into())
}

pub(super) fn bind_push(r: &Repository, n: &str, dest: &str, p: &mut Preview) -> Result<()> {
    check_name(r, dest)?;
    let url = target(r, n, true)?;
    p.binding = hash(url.as_bytes());
    if dest == "master" && url.to_ascii_lowercase().contains("gitlab.com") {
        return Err("此项目的 master 只能通过 GitLab 合并请求更新。".into());
    }
    p.target = format!("{n}/{dest}");
    p.guard = super::important(dest).then(|| dest.to_owned());
    p.protect = p.guard.is_some() || super::important(&p.branch);
    Ok(())
}
