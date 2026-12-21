pub mod ai;
pub mod attribution;
mod branch;
mod command;
mod commit;
mod conflict;
pub mod editor;
pub mod feedback;
mod gitlab;
pub use gitlab::open_mr;
pub mod hunks;
mod launch;
pub mod provider;
mod remote;
pub mod terminal;
use conflict::{Conflict, Resolution};
#[cfg(test)]
mod tests;
use crate::repo::{hash, verify_oid, Result};
pub use command::Failure;
use command::Repository;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const STALE: &str = "仓库状态、选择或审阅记录已变化，请刷新后重新预览。";
#[derive(Deserialize, Default)]
pub struct Access {
    sources: Vec<Source>,
    #[serde(default, rename = "commitAi")]
    commit_ai: Option<ai::CommitModel>,
    marks: HashMap<String, String>,
    notes: Vec<Note>,
}
#[derive(Deserialize)]
struct Source {
    root: String,
    base: String,
    node: Option<String>,
}
#[derive(Deserialize)]
struct Note {
    root: String,
    path: String,
    branch: String,
    #[serde(default)]
    resolved: bool,
}
impl Access {
    pub fn load(data: &str) -> Result<Self> {
        serde_json::from_str(data).map_err(|_| "请先添加本地仓库，并确认审阅记录已经保存。".into())
    }
    fn source(&self, root: &str) -> Result<&Source> {
        self.sources
            .iter()
            .find(|s| {
                s.root == root
                    || crate::repo::root(&s.root).is_ok_and(|p| p == std::path::Path::new(root))
            })
            .ok_or_else(|| "只能操作已添加的本地仓库。".into())
    }
    fn base(&self, root: &str) -> Result<&str> {
        Ok(&self.source(root)?.base)
    }
    fn open(&self, path: &str) -> Result<Repository> {
        self.base(path)?;
        let r = Repository::open(path)?;
        if r.dir.to_str() != Some(path) {
            return Err("仓库路径已变化，请重新添加。".into());
        }
        Ok(r)
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    path: String,
    version: String,
    stage_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blocks: Option<hunks::Selection>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    MergeRequest(gitlab::Draft),
    CommitAndPush {
        files: Vec<Pick>,
        message: String,
        remote: String,
    },
    Commit {
        files: Vec<Pick>,
        message: String,
    },
    Review {
        files: Vec<Pick>,
    },
    Suggest {
        source: String,
        original: String,
        file: String,
        index: usize,
    },
    Push {
        remote: String,
    },
    Fetch {
        remote: String,
    },
    Merge {
        source: String,
    },
    Resolve {
        source: String,
        original: String,
        files: Vec<Resolution>,
    },
    Switch {
        source: String,
    },
    Create {
        name: String,
    },
    CherryPick {
        sha: String,
    },
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Request {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub action: Action,
}
#[derive(Serialize, Default, Debug)]
pub struct Revision {
    pub id: String,
    pub date: String,
    pub author: String,
    pub subject: String,
}
#[derive(Serialize)]
pub struct Info {
    pub branch: String,
    pub head: String,
    pub refs: Vec<String>,
    pub remotes: Vec<String>,
    pub history: Vec<Revision>,
    pub busy: bool,
}
#[derive(Serialize, Default, Debug)]
pub struct Preview {
    pub branch: String,
    pub head: String,
    pub target: String,
    pub summary: String,
    pub blocked: String,
    pub files: Vec<String>,
    pub commits: Vec<Revision>,
    pub protect: bool,
    pub token: String,
    pub conflicts: Vec<Conflict>,
    #[serde(skip)]
    project_id: u64,
    #[serde(skip)]
    project_name: String,
    #[serde(skip)]
    stages: String,
    #[serde(skip)]
    other: String,
    #[serde(skip)]
    tree: String,
    #[serde(skip)]
    binding: String,
    #[serde(skip)]
    selected: Vec<commit::Selected>,
}
fn refs(r: &Repository) -> Result<Vec<String>> {
    Ok(r.run(&[
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes",
    ])?
    .lines()
    .filter(|s| !s.ends_with("/HEAD"))
    .map(String::from)
    .collect())
}
fn resolve(r: &Repository, source: &str) -> Result<String> {
    if !refs(r)?.iter().any(|s| s == source) {
        return Err("所选分支已变化，请刷新。".into());
    }
    let id = r.run(&["rev-parse", "--verify", &format!("{source}^{{commit}}")])?;
    if !verify_oid(&id) {
        return Err(STALE.into());
    }
    Ok(id)
}
fn log_entries(r: &Repository, range: &str, path: Option<&str>) -> Result<Vec<Revision>> {
    // NUL separates columns even when a name or subject contains a tab.
    let mut args = vec![
        "log",
        "--no-decorate",
        "--no-show-signature",
        "--no-notes",
        "--no-ext-diff",
        if path.is_some() {
            "--max-count=1"
        } else {
            "--max-count=40"
        },
        "--format=%H%x00%as%x00%an%x00%s",
        range,
        "--",
    ];
    if let Some(file) = path {
        args.push(file);
    }
    let output = r.run(&args)?;
    Ok(output
        .lines()
        .filter_map(|line| {
            let mut cols = line.splitn(4, '\0');
            let id = cols.next()?.to_string();
            let date = cols.next()?.to_string();
            let author = cols.next()?.chars().take(128).collect();
            let subject = cols.next()?.chars().take(255).collect();
            Some(Revision {
                id,
                date,
                author,
                subject,
            })
        })
        .collect())
}
fn history(r: &Repository, range: &str) -> Result<Vec<Revision>> {
    log_entries(r, range, None)
}
pub fn info(access: &Access, path: &str, source: &str) -> Result<Info> {
    let r = access.open(path)?;
    let branch = r.branch()?;
    let head = r.head()?;
    let id = if source.is_empty() {
        head.clone()
    } else {
        resolve(&r, source)?
    };
    let history = if id.is_empty() {
        vec![]
    } else {
        history(&r, &id)?
    };
    Ok(Info {
        branch,
        head,
        history,
        refs: refs(&r)?,
        remotes: remote::names(&r)?,
        busy: r.require_idle().is_err(),
    })
}
fn paths(r: &Repository, old: &str, new: &str) -> Result<Vec<String>> {
    Ok(r.run(&[
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        old,
        new,
        "--",
    ])?
    .split_terminator('\0')
    .map(String::from)
    .collect())
}
fn integrate(r: &Repository, p: &mut Preview, source: &str, pick: bool) -> Result<()> {
    r.clean()?;
    let mut args = vec![
        "-c",
        "merge.conflictStyle=diff3",
        "merge-tree",
        "--write-tree",
        "-z",
        "--no-messages",
    ];
    let option;
    if pick {
        if !verify_oid(source) {
            return Err("提交 ID 无效。".into());
        }
        let parent = r.run(&["log", "-1", "--format=%P", source, "--"])?;
        if !verify_oid(&parent) {
            return Err("请选择只有一个父提交的普通提交。".into());
        }
        option = format!("--merge-base={parent}");
        args.push(&option);
        p.other = source.into();
        p.commits = history(r, &format!("{source}^!"))?;
        p.summary = format!(
            "将 {} 的改动应用到 {}，创建新的本地提交。",
            &source[..10],
            p.branch
        );
    } else {
        p.other = resolve(r, source)?;
        if r.call(
            &["merge-base", "--is-ancestor", &p.other, &p.head],
            None,
            None,
        )?
        .code
            == 0
        {
            p.blocked = "当前分支已包含来源分支，无需合并。".into();
            return Ok(());
        }
        let ff = r
            .call(
                &["merge-base", "--is-ancestor", &p.head, &p.other],
                None,
                None,
            )?
            .code
            == 0;
        let label = source
            .trim_start_matches("refs/heads/")
            .trim_start_matches("refs/remotes/");
        p.summary = format!(
            "将 {label}（{}）合入 {}，{}。",
            &p.other[..10],
            p.branch,
            if ff {
                "快进到该提交"
            } else {
                "创建本地合并提交"
            }
        );
        p.commits = history(r, &format!("{}..{}", p.head, p.other))?;
    }
    args.extend(["HEAD", p.other.as_str()]);
    let result = r.call(&args, None, None)?;
    if !matches!(result.code, 0 | 1) {
        return Err("无法模拟合并。请检查共同祖先以及系统 Git 的 merge-tree 支持。".into());
    }
    let mut pieces = result.text.split_terminator('\0');
    p.tree = pieces.next().ok_or(STALE)?.into();
    if !verify_oid(&p.tree) {
        return Err("无法解析合并预览。".into());
    }
    if result.code == 1 {
        p.stages = pieces
            .take_while(|s| !s.is_empty())
            .map(|s| format!("{s}\0"))
            .collect();
        p.files = p
            .stages
            .split_terminator('\0')
            .filter_map(|s| s.split_once('\t').map(|(_, path)| path.to_owned()))
            .collect();
        p.files.dedup();
        p.blocked = if pick {
            "挑选提交遇到冲突，未改动分支和工作区。".into()
        } else {
            match conflict::inspect(r, p) {
                Ok(files) => {
                    p.conflicts = files;
                    "发现冲突。进入三栏编辑器逐处处理，确认合并前不会修改工作区。".into()
                }
                Err(reason) => format!("预检发现冲突。{reason} 分支和工作区未改变。"),
            }
        };
    } else {
        p.files = paths(r, &p.head, &p.tree)?;
        if pick && p.files.is_empty() {
            p.blocked = "该提交的改动已存在。".into()
        }
    }
    Ok(())
}
fn plan(r: &Repository, access: &Access, q: &Request, api: &impl gitlab::Api) -> Result<Preview> {
    r.require_idle()?;
    let branch = r.branch()?;
    let head = r.head()?;
    if q.branch != branch || q.head != head {
        return Err(STALE.into());
    }
    if head.is_empty()
        && !matches!(
            q.action,
            Action::Commit { .. } | Action::CommitAndPush { .. } | Action::Fetch { .. }
        )
    {
        return Err("请先创建首个提交。".into());
    }
    let protect = matches!(
        branch.as_str(),
        "main" | "master" | "test" | "develop-all" | "pre"
    ) && !matches!(
        q.action,
        Action::Switch { .. } | Action::Create { .. } | Action::Fetch { .. }
    );
    let mut p = Preview {
        target: branch.clone(),
        branch,
        head,
        protect,
        ..Default::default()
    };
    match &q.action {
        Action::MergeRequest(d) => gitlab::plan(api, r, &mut p, d)?,
        Action::Commit { files, message } | Action::CommitAndPush { files, message, .. } => {
            if message.trim().is_empty() || message.len() > 16384 || message.contains('\0') {
                return Err("请填写有效的提交说明。".into());
            }
            (p.selected, p.files) = commit::selection(r, access, files)?;
            if let Action::CommitAndPush { remote, .. } = &q.action {
                remote::plan_push(r, remote, &mut p, true)?;
            } else {
                p.summary = format!(
                    "在 {} 本地提交勾选的 {} 个文件，其他改动和暂存保留。",
                    p.branch,
                    p.files.len()
                );
            }
        }
        Action::Review { .. } | Action::Suggest { .. } => return Err(STALE.into()),
        Action::Push { remote: n } => remote::plan_push(r, n, &mut p, false)?,
        Action::Fetch { remote: n } => remote::plan_fetch(r, n, &mut p)?,
        Action::Merge { source } => integrate(r, &mut p, source, false)?,
        Action::Resolve {
            source,
            original,
            files,
        } => {
            let initial = Request {
                action: Action::Merge {
                    source: source.clone(),
                },
                ..q.clone()
            };
            p = plan(r, access, &initial, api)?;
            if original != &p.token || p.conflicts.is_empty() {
                return Err(STALE.into());
            }
            conflict::validate(&p, files)?;
            p.binding = std::mem::take(&mut p.token);
            p.blocked.clear();
            p.summary = format!(
                "将 {} 合入 {}，已解决 {} 个文件的冲突。确认后创建本地合并提交。",
                source
                    .strip_prefix("refs/heads/")
                    .or_else(|| source.strip_prefix("refs/remotes/"))
                    .unwrap_or(source),
                p.branch,
                files.len()
            );
            p.files.extend(paths(r, &p.head, &p.tree)?);
            p.files.sort();
            p.files.dedup();
        }
        Action::CherryPick { sha } => integrate(r, &mut p, sha, true)?,
        Action::Switch { source } => branch::plan(r, &mut p, source)?,
        Action::Create { name } => {
            if name.is_empty()
                || name.starts_with('-')
                || name == "HEAD"
                || name.len() > 240
                || r.call(
                    &["check-ref-format", &format!("refs/heads/{name}")],
                    None,
                    None,
                )?
                .code
                    != 0
                || refs(r)?.contains(&format!("refs/heads/{name}"))
            {
                return Err("请输入尚未使用的有效本地分支名。".into());
            }
            p.target = name.clone();
            p.other = p.head.clone();
            p.summary = format!(
                "从当前提交 {} 新建并切换到 {name}，保留现有改动。",
                &p.head[..10]
            );
        }
    }
    p.token =
        hash(&serde_json::to_vec(&(q, &p, &p.other, &p.tree, &p.binding)).map_err(|_| STALE)?);
    Ok(p)
}
pub fn preview(access: &Access, q: &Request) -> Result<Preview> {
    plan(
        &access.open(&q.path)?,
        access,
        q,
        &gitlab::Session::default(),
    )
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    message: String,
    push_error: Option<String>,
}
pub fn execute(
    access: &Access,
    q: &Request,
    token: &str,
    confirmation: &str,
) -> std::result::Result<Receipt, Failure> {
    execute_with(access, q, token, confirmation, &gitlab::Session::default())
}
fn execute_with(
    access: &Access,
    q: &Request,
    token: &str,
    confirmation: &str,
    api: &impl gitlab::Api,
) -> std::result::Result<Receipt, Failure> {
    let mut r = access.open(&q.path)?;
    let mut p = plan(&r, access, q, api)?;
    if !p.blocked.is_empty() {
        return Err(p.blocked.into());
    }
    if token != p.token {
        return Err(STALE.into());
    }
    let guard = if matches!(q.action, Action::MergeRequest(_)) {
        &p.target
    } else {
        &p.branch
    };
    if p.protect && confirmation != guard {
        return Err("重要分支需要输入分支名确认。".into());
    }
    if r.branch()? != p.branch || r.head()? != p.head {
        return Err(STALE.into());
    }
    // Resolve once per confirmed operation. Both halves of commit-and-push
    // share the same runtime even if the commit changes package.json.
    if !matches!(q.action, Action::MergeRequest(_) | Action::Fetch { .. }) {
        r.node = terminal::git_node(&r.dir, access.source(&q.path)?.node.as_deref())?;
    }
    let mut push_error = None;
    let result: Result<String> = match &q.action {
        Action::MergeRequest(d) => gitlab::execute(api, &r, &p, d),
        Action::Commit { message, .. } | Action::CommitAndPush { message, .. } => {
            // Push only the verified commit ID, never a freshly resolved HEAD.
            let id = commit::execute(&r, &p.branch, &p.head, &p.selected, message)?;
            let mut text = format!(
                "已在 {} 创建提交 {}，包含 {} 个文件。",
                p.branch,
                &id[..10],
                p.selected.len()
            );
            if let Action::CommitAndPush { remote, .. } = &q.action {
                p.head = id;
                match remote::push_after_commit(&r, remote, &p) {
                    Ok(done) => text.push_str(&done),
                    Err(reason) => {
                        push_error = Some(format!(
                            "本地提交已保留。{reason} 请先核对远端，如有需要只重试推送。"
                        ))
                    }
                }
            }
            Ok(text)
        }
        Action::Review { .. } | Action::Suggest { .. } => Err(STALE.into()),
        Action::Push { remote: n } => remote::execute(&r, n, true, &p),
        Action::Fetch { remote: n } => remote::execute(&r, n, false, &p),
        Action::Switch { .. } | Action::Create { .. } => branch::execute(&r, &p, &q.action),
        Action::Resolve { source, files, .. } => Ok(conflict::apply(&r, &p, source, files)?),
        Action::Merge { .. } | Action::CherryPick { .. } => {
            let pick = matches!(q.action, Action::CherryPick { .. });
            let result = if pick {
                r.run(&["cherry-pick", &p.other])
            } else {
                let message = format!(
                    "Merge {} into {}",
                    if let Action::Merge { source } = &q.action {
                        source
                            .trim_start_matches("refs/heads/")
                            .trim_start_matches("refs/remotes/")
                    } else {
                        ""
                    },
                    p.branch
                );
                r.run(&[
                    "merge",
                    "--no-edit",
                    "--no-overwrite-ignore",
                    "--no-autostash",
                    "--no-squash",
                    "--commit",
                    "--ff",
                    "-m",
                    &message,
                    &p.other,
                ])
            };
            if let Err(e) = result {
                return Err(format!("{e} 可能已进入冲突或待提交状态，请刷新核对。").into());
            }
            let actual = r.head()?;
            if actual == p.head
                || !verify_oid(&actual)
                || r.branch()? != p.branch
                || r.run(&["rev-parse", "HEAD^{tree}"])? != p.tree
                || (!pick
                    && r.call(
                        &["merge-base", "--is-ancestor", &p.other, &actual],
                        None,
                        None,
                    )?
                    .code
                        != 0)
            {
                return Err(
                    "操作已执行，但提交结果与预览不一致。请检查历史，不要重复执行。".into(),
                );
            }
            Ok(format!(
                "已{}到 {}，本地提交 {}。",
                if pick { "挑选" } else { "合并" },
                p.branch,
                &actual[..10]
            ))
        }
    };
    Ok(Receipt {
        message: result?,
        push_error,
    })
}
