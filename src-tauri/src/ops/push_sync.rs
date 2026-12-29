//! Integrate exactly the confirmed remote tip. Never check out a different
//! branch in the user's workspace or merge an environment back into a feature.
use super::{conflict, merge_tree, pull, remote, Preview, Repository, Resolution, STALE};
use crate::repo::{hash, verify_oid, Result};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Route {
    remote: String,
    source: String,
    target: String,
    local: String,
    upstream: String,
    branch: String,
    head: String,
}
impl Route {
    fn same(&self) -> bool {
        self.source == self.target
    }
    pub(super) fn right(&self) -> String {
        if self.same() {
            self.tracking()
        } else {
            self.source.clone()
        }
    }
    fn tracking(&self) -> String {
        format!("{}/{}", self.remote, self.target)
    }
    fn check(&self, r: &Repository, binding: &str, fetched: bool) -> Result<()> {
        r.require_idle()?;
        if r.branch()? != self.branch
            || r.head()? != self.head
            || remote::local_tip(r, &self.source)? != self.local
            || hash(remote::target(r, &self.remote, true)?.as_bytes()) != binding
            || (!fetched && remote::tip(r, &self.remote, &self.target)? != self.upstream)
        {
            return Err("源分支、工作区或远端目标已变化，已停止推送。请重新预览。".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub original: String,
    pub files: Vec<Resolution>,
}
#[derive(Serialize, Debug)]
pub struct Pending {
    pub route: Route,
    pub plan: Preview,
}

pub(super) fn start(
    r: &Repository,
    n: &str,
    dest: &str,
    p: &Preview,
    pending: &mut Option<Pending>,
) -> Result<String> {
    let route = Route {
        remote: n.into(),
        target: dest.into(),
        source: p.branch.clone(),
        local: p.head.clone(),
        upstream: p.other.clone(),
        branch: r.branch()?,
        head: r.head()?,
    };
    pull::fetch_tip(r, n, dest, &route.upstream)?;
    // fetch_tip just verified the remote commit. No second network lookup here.
    route.check(r, &p.binding, true)?;
    if pull::ancestor(r, &route.upstream, &route.local)? {
        return remote::send(r, n, dest, &route.local);
    }
    if pull::ancestor(r, &route.local, &route.upstream)? {
        if route.same() {
            update_local(r, &route, &route.upstream)?;
            return Ok(format!(
                "已拉取并快进 {}，本地与远端一致，无需再推送。",
                route.source
            ));
        }
        return Ok(format!(
            "已拉取 {}，目标已包含源分支的全部提交，无需推送。",
            route.tracking()
        ));
    }
    let plan = review(r, &route)?;
    if !plan.blocked.is_empty() {
        let message = if plan.conflicts.is_empty() {
            plan.blocked.clone()
        } else {
            "已拉取目标，发现冲突。解决并确认前不会推送。".into()
        };
        *pending = Some(Pending { route, plan });
        return Ok(message);
    }
    finish(r, &route, &plan, None)
}

// Used for the editor, feedback, AI suggestions and the final confirmation.
// All inputs must still match the refs fetched by the original operation.
pub(super) fn review(r: &Repository, route: &Route) -> Result<Preview> {
    let mut p = Preview {
        branch: route.source.clone(),
        ..Default::default()
    };
    remote::bind_push(r, &route.remote, &route.target, &mut p)?;
    if !verify_oid(&route.upstream)
        || !verify_oid(&route.local)
        || r.branch()? != route.branch
        || r.head()? != route.head
        || remote::local_tip(r, &route.source)? != route.local
        || r.run(&[
            "show-ref",
            "--verify",
            "--hash",
            &format!("refs/remotes/{}", route.tracking()),
        ])? != route.upstream
    {
        return Err(STALE.into());
    }
    if route.same() {
        p.head = route.local.clone();
        p.other = route.upstream.clone();
    } else {
        if p.protect && p.guard.is_none() {
            p.guard = Some(route.source.clone())
        }
        p.branch = route.tracking();
        p.head = route.upstream.clone();
        p.other = route.local.clone();
    }
    let left = p.head.clone();
    merge_tree(r, &mut p, None, &left)?;
    p.summary = format!(
        "已拉取 {}，将 {} 合入 {}。",
        route.tracking(),
        route.right(),
        p.branch
    );
    p.token =
        hash(&serde_json::to_vec(&(route, &p, &p.tree, &p.stages, &p.binding)).map_err(|_| STALE)?);
    Ok(p)
}

pub(super) fn resolve(p: &mut Preview, route: &Route, answer: &Answer) -> Result<()> {
    if p.conflicts.is_empty() || p.token != answer.original {
        return Err(STALE.into());
    }
    conflict::validate(p, &answer.files)?;
    p.blocked.clear();
    p.summary = format!(
        "已解决 {} 个文件的冲突，确认后{}并推送到 {}。",
        answer.files.len(),
        if route.same() {
            "同步本地同名分支"
        } else {
            "在临时工作区合并"
        },
        route.tracking()
    );
    Ok(())
}

// Never update a checked-out ref behind another worktree's index. Background
// branches use a compare-and-swap on the exact local ref, never a blind reset.
fn update_local(r: &Repository, route: &Route, id: &str) -> Result<()> {
    if !pull::ancestor(r, &route.local, id)? || remote::local_tip(r, &route.source)? != route.local
    {
        return Err(STALE.into());
    }
    if route.branch == route.source {
        r.clean()?;
        if r.branch()? != route.source || r.head()? != route.local {
            return Err(STALE.into());
        }
        pull::fast_forward(r, id)?;
        if r.head()? != id || r.branch()? != route.branch {
            return Err("本地已执行同步，结果有变，请核对后重新推送。".into());
        }
    } else {
        let reference = format!("refs/heads/{}", route.source);
        let row = r.run(&[
            "for-each-ref",
            "--format=%(refname)%09%(symref)%09%(worktreepath)",
            &reference,
        ])?;
        if row != format!("{reference}\t\t") {
            return Err("源分支正在其他工作区使用或引用异常，请在对应工作区同步。".into());
        }
        r.run(&[
            "update-ref",
            "--no-deref",
            "-m",
            "GitDesk: sync before push",
            &reference,
            id,
            &route.local,
        ])?;
    }
    Ok(())
}

fn in_worktree(
    r: &Repository,
    route: &Route,
    p: &Preview,
    answer: Option<&Answer>,
) -> Result<String> {
    let dir = tempfile::Builder::new()
        .prefix("gitdesk-sync-")
        .tempdir()
        .map_err(|_| "无法创建临时工作区。")?;
    let path = dir.path().join("merge");
    let path = path.to_str().ok_or(STALE)?;
    let added = r.run(&["worktree", "add", "--quiet", "--detach", path, &p.head]);
    let result = (|| -> Result<String> {
        added?;
        let mut tmp = Repository::open(path)?;
        tmp.node = r.node.clone();
        if tmp.head()? != p.head || tmp.call(&["symbolic-ref", "-q", "HEAD"], None, None)?.code != 1
        {
            return Err(STALE.into());
        }
        tmp.clean()?;
        if let Some(answer) = answer {
            // Conflict marker labels use HEAD in the real merge. Rebuild that
            // preview and require both the stages and the resolved tree to match.
            let mut actual = Preview {
                head: p.head.clone(),
                other: p.other.clone(),
                branch: p.branch.clone(),
                ..Default::default()
            };
            merge_tree(&tmp, &mut actual, None, "HEAD")?;
            if actual.stages != p.stages {
                return Err(STALE.into());
            }
            conflict::validate(&actual, &answer.files)?;
            if conflict::resolved_tree(&tmp, &actual, &answer.files)?
                != conflict::resolved_tree(r, p, &answer.files)?
            {
                return Err(STALE.into());
            }
            let incoming = route.right();
            conflict::apply_checked(&tmp, &actual, &incoming, &answer.files, true)
                .map_err(|_| "临时工作区解决冲突失败，请核对合并内容和项目钩子。")?;
        } else {
            let msg = if route.same() {
                format!("Merge {} into {}", route.tracking(), route.source)
            } else {
                format!("Merge {} into {}", route.source, route.target)
            };
            tmp.run(&[
                "merge",
                "--no-edit",
                "--no-autostash",
                "--no-squash",
                "--no-ff",
                "--commit",
                "-m",
                &msg,
                &p.other,
            ])?;
            if tmp.run(&["rev-parse", "HEAD^{tree}"])? != p.tree {
                return Err(STALE.into());
            }
        }
        let id = tmp.head()?;
        if !verify_oid(&id)
            || tmp.run(&["log", "-1", "--format=%P", "HEAD"])? != format!("{} {}", p.head, p.other)
        {
            return Err("临时合并结果与预期不一致，已停止推送。".into());
        }
        Ok(id)
    })();
    if std::path::Path::new(path).join(".git").is_file()
        && r.run(&["worktree", "remove", "--force", path]).is_err()
    {
        return Err("临时工作区清理失败，未推送。请检查 Git 工作区列表。".into());
    }
    result
}

pub(super) fn finish(
    r: &Repository,
    route: &Route,
    p: &Preview,
    answer: Option<&Answer>,
) -> Result<String> {
    if answer.is_some() {
        route.check(r, &p.binding, false)?;
    }
    if route.same() && route.branch == route.source {
        r.clean()?
    }
    let id = in_worktree(r, route, p, answer)?;
    route.check(r, &p.binding, false)?;
    if route.same() {
        update_local(r, route, &id)?;
        if remote::local_tip(r, &route.source)? != id
            || remote::tip(r, &route.remote, &route.target)? != route.upstream
        {
            return Err("本地已同步，远端或源分支已变化。请重新预览推送。".into());
        }
    }
    let sent = remote::send(r, &route.remote, &route.target, &id).map_err(|e| {
        if route.same() {
            format!("本地合并已保留。{e}")
        } else {
            e
        }
    })?;
    Ok(format!("已拉取、合并并推送。{sent}"))
}
