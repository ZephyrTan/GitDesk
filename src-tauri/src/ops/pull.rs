//! Pull only the approved remote tip. A divergent history never merges in this operation.
use super::{remote, Preview, Repository, STALE};
use crate::repo::{hash, Result};
use serde::Serialize;

#[derive(Serialize, Debug)]
pub struct Upstream {
    pub remote: String,
    pub branch: String,
}

pub(super) fn upstream_fields(remote: &str, reference: &str) -> Option<Upstream> {
    let branch = reference.strip_prefix("refs/heads/")?;
    (remote != "." && !remote.is_empty() && !branch.is_empty()).then(|| Upstream {
        remote: remote.into(),
        branch: branch.into(),
    })
}

pub(super) fn upstream(r: &Repository, branch: &str) -> Result<Option<Upstream>> {
    let local = format!("refs/heads/{branch}");
    let rows = r.run(&[
        "for-each-ref",
        "--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)",
        &local,
    ])?;
    for row in rows.lines() {
        let mut fields = row.split('\t');
        if fields.next() != Some(local.as_str()) {
            continue;
        }
        return Ok(upstream_fields(
            fields.next().unwrap_or_default(),
            fields.next().unwrap_or_default(),
        ));
    }
    Ok(None)
}

pub(super) fn plan(r: &Repository, n: &str, source: &str, p: &mut Preview) -> Result<()> {
    r.clean()?;
    let url = remote::target(r, n, false)?;
    let tracking = upstream(r, &p.branch)?;
    let expected = tracking
        .as_ref()
        .filter(|u| u.remote == n)
        .map_or(p.branch.as_str(), |u| u.branch.as_str());
    if source != expected
        || source == "HEAD"
        || source.starts_with('-')
        || r.call(
            &["check-ref-format", &format!("refs/heads/{source}")],
            None,
            None,
        )?
        .code
            != 0
    {
        return Err("上游配置已变化或无效，请刷新后核对拉取来源。".into());
    }
    p.target = format!("{n}/{source}");
    p.binding = hash(url.as_bytes());
    p.other = remote::tip(r, n, source)?;
    if p.other.is_empty() {
        return Err(format!("远端没有分支 {}，未修改本地文件。", p.target));
    }
    p.summary = format!(
        "从 {} 拉取 {} 到当前分支 {}。",
        p.target,
        &p.other[..10],
        p.branch
    );
    if p.head == p.other {
        p.summary
            .push_str("当前已是最新版本，确认后仅同步远端记录。");
    }
    Ok(())
}

pub(super) enum Outcome {
    Done(String),
    Diverged(String),
}

pub(super) fn ancestor(r: &Repository, old: &str, new: &str) -> Result<bool> {
    match r
        .call(&["merge-base", "--is-ancestor", old, new], None, None)?
        .code
    {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err("无法核对提交关系，请检查仓库历史。".into()),
    }
}

pub(super) fn execute(r: &Repository, n: &str, source: &str, p: &Preview) -> Result<Outcome> {
    if hash(remote::target(r, n, false)?.as_bytes()) != p.binding {
        return Err(STALE.into());
    }
    let tracking = fetch_tip(r, n, source, &p.other)?;
    r.require_idle()?;
    r.clean()?;
    if r.run(&["rev-parse", "--verify", &tracking])? != p.other
        || r.branch()? != p.branch
        || r.head()? != p.head
    {
        return Err("拉取期间分支或提交已变化，未合并。请刷新后重新预览。".into());
    }
    if ancestor(r, &p.other, &p.head)? {
        return Ok(Outcome::Done(if p.head == p.other {
            format!("{} 已是最新版本。", p.branch)
        } else {
            format!("{} 已包含远端最新提交，本地领先的提交已保留。", p.branch)
        }));
    }
    if !ancestor(r, &p.head, &p.other)? {
        return Ok(Outcome::Diverged(tracking));
    }
    fast_forward(r, &p.other)?;
    if r.branch()? != p.branch || r.head()? != p.other {
        return Err("拉取结果与预览不一致，请先核实分支历史。".into());
    }
    Ok(Outcome::Done(format!(
        "已从 {} 快进到 {}，工作区已更新。",
        p.target,
        &p.other[..10]
    )))
}

pub(super) fn fetch_tip(r: &Repository, n: &str, source: &str, expected: &str) -> Result<String> {
    let tracking = format!("refs/remotes/{n}/{source}");
    if r.call(&["symbolic-ref", "-q", &tracking], None, None)?.code != 1 {
        return Err("跟踪引用异常，已停止拉取。".into());
    }
    remote::fetch(r, n, &format!("refs/heads/{source}:{tracking}"))?;
    if r.run(&["rev-parse", "--verify", &tracking])? != expected {
        return Err("拉取期间远端已变化，请重新预览。".into());
    }
    Ok(tracking)
}
pub(super) fn fast_forward(r: &Repository, id: &str) -> Result<()> {
    r.run(&[
        "merge",
        "--no-edit",
        "--no-overwrite-ignore",
        "--no-autostash",
        "--no-squash",
        "--ff-only",
        id,
    ])?;
    Ok(())
}
