use super::{history, paths, remote, Preview, Repository, STALE};
use crate::repo::{hash, verify_oid, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
    time::Duration,
};
use wait_timeout::ChildExt;

const HOST: &str = "gitlab.com";
const AUTH: &str = "请核对 GitLab.com 的钥匙串登录与 API 权限。";
const NET: &str = "无法连接 GitLab.com，请检查网络、证书和登录状态。";
const UNKNOWN: &str = "未能核实创建结果，请先在 GitLab 查看已有 MR，勿重复发送。";
const BAD: &str = "无法核对 GitLab 返回的项目、分支或 MR。";
const REMOTE: &str = "仅支持同一 GitLab.com 项目，请核对远端地址。";
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub remote: String,
    pub target: String,
    pub title: String,
    pub description: String,
}
fn project(url: &str) -> Result<&str> {
    let path = [
        "https://gitlab.com/",
        "https://oauth2@gitlab.com/",
        "git@gitlab.com:",
        "ssh://git@gitlab.com/",
        "ssh://git@gitlab.com:22/",
        "https://gitlab.com:443/",
    ]
    .into_iter()
    .find_map(|base| url.strip_prefix(base))
    .ok_or(REMOTE)?;
    let path = path.strip_suffix(".git").unwrap_or(path);
    if path.len() > 1024
        || !path.contains('/')
        || path.split('/').any(|part| {
            part.is_empty()
                || part.starts_with(['.', '-'])
                || part.ends_with('.')
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err(REMOTE.into());
    }
    Ok(path)
}
fn encode(part: &str) -> String {
    let mut out = String::new();
    for b in part.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char)
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}
fn process(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    cmd.current_dir("/")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}
struct Client {
    secret: String,
}
impl Client {
    fn login() -> Result<Self> {
        let mut child = process("/usr/bin/git")
            .args(["credential-osxkeychain", "get"])
            .env("HOME", std::env::var_os("HOME").ok_or(AUTH)?)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .spawn()
            .map_err(|_| AUTH)?;
        let query = format!("protocol=https\nhost={HOST}\nusername=oauth2\n\n");
        let wrote = child
            .stdin
            .take()
            .is_some_and(|mut s| s.write_all(query.as_bytes()).is_ok());
        if !wrote
            || !matches!(child.wait_timeout(Duration::from_secs(10)),Ok(Some(status)) if status.success())
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AUTH.into());
        }
        let out = child.wait_with_output().map_err(|_| AUTH)?;
        let s = std::str::from_utf8(&out.stdout).map_err(|_| AUTH)?;
        let secret = s
            .lines()
            .find_map(|l| l.strip_prefix("password="))
            .ok_or(AUTH)?;
        if secret.is_empty()
            || secret.len() > 1024
            || !secret
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-_=~".contains(&c))
        {
            return Err(AUTH.into());
        }
        Ok(Self {
            secret: secret.into(),
        })
    }
}
pub(super) trait Api {
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value>;
}
#[derive(Default)]
pub(super) struct Session {
    client: std::cell::OnceCell<Result<Client>>,
    start: std::cell::OnceCell<std::time::Instant>,
}
impl Api for Session {
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        if self.start.get_or_init(std::time::Instant::now).elapsed() > Duration::from_secs(25) {
            return Err("GitLab 预检超时，未发送创建请求，请检查网络。".into());
        }
        self.client
            .get_or_init(Client::login)
            .as_ref()
            .map_err(Clone::clone)?
            .request(path, body)
    }
}
impl Api for Client {
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        // Fixed origin, no redirects, proxies or user curl config. Both header and body travel via stdin.
        let err = if body.is_some() { UNKNOWN } else { NET };
        let mut config = format!("header = \"PRIVATE-TOKEN: {}\"\n", self.secret);
        if let Some(data) = body {
            let encoded = serde_json::to_string(&data.to_string()).map_err(|_| BAD)?;
            config.push_str(&format!(
                "header = \"Content-Type: application/json\"\ndata = {encoded}\n"
            ));
        }
        let mut child = process("/usr/bin/curl")
            .args([
                "--disable",
                "--noproxy",
                "*",
                "--proto",
                "=https",
                "--silent",
                "--globoff",
                "--connect-timeout",
                "5",
                "--max-time",
                "12",
                "--max-filesize",
                "2097152",
                "--write-out",
                "\n%{http_code}",
                "--config",
                "-",
                "--url",
                &format!("https://{HOST}/api/v4/{path}"),
            ])
            .spawn()
            .map_err(|_| NET)?;
        let sent = child
            .stdin
            .take()
            .is_some_and(|mut s| s.write_all(config.as_bytes()).is_ok());
        let out = child.wait_with_output().map_err(|_| err)?;
        if !sent || !out.status.success() {
            return Err(err.into());
        }
        let (raw, status) = std::str::from_utf8(&out.stdout)
            .map_err(|_| err)?
            .rsplit_once('\n')
            .ok_or(err)?;
        match (body.is_some(), status) {
            (false, "200") | (true, "201") => serde_json::from_str(raw).map_err(|_| err.into()),
            (_, "401" | "403") => Err(AUTH.into()),
            (_, "404") => {
                Err("项目或远端分支不存在，或没有权限。请先推送当前分支并核对目标。".into())
            }
            (_, "409" | "400" | "422") => {
                Err("GitLab 拒绝请求，请检查分支、标题和已有 MR。".into())
            }
            _ => Err(err.into()),
        }
    }
}
fn branch(api: &impl Api, root: &str, name: &str) -> Result<String> {
    let data = api.request(
        &format!("{root}/repository/branches/{}", encode(name)),
        None,
    )?;
    let id = data["commit"]["id"].as_str().ok_or(BAD)?;
    if data["name"] != name || !verify_oid(id) {
        return Err(BAD.into());
    }
    Ok(id.into())
}
fn link(project: &str, id: u64, mr: &Value, from: &str, to: &str) -> Result<String> {
    if mr["source_project_id"] != id
        || mr["target_project_id"] != id
        || mr["source_branch"] != from
        || mr["target_branch"] != to
        || mr["state"] != "opened"
    {
        return Err(BAD.into());
    }
    let iid = mr["iid"].as_u64().filter(|i| *i > 0).ok_or(BAD)?;
    Ok(mr_url(project, iid))
}

fn mr_url(path: &str, iid: u64) -> String {
    format!("https://{HOST}/{path}/-/merge_requests/{iid}")
}

fn browser_command(url: &str) -> Result<Command> {
    const INVALID: &str = "只允许打开 GitLab.com 合并请求链接。";
    let (base, number) = url.rsplit_once("/-/merge_requests/").ok_or(INVALID)?;
    let name = project(base).map_err(|_| INVALID)?;
    let iid = number
        .parse::<u64>()
        .ok()
        .filter(|i| *i > 0)
        .ok_or(INVALID)?;
    // project() also accepts SSH remotes and credential prefixes. Only the
    // exact HTTPS form emitted by link() is safe to pass to the browser.
    if mr_url(name, iid) != url {
        return Err(INVALID.into());
    }
    let mut cmd = Command::new("/usr/bin/open");
    cmd.arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}
pub fn open_mr(url: &str) -> Result<()> {
    super::launch::run(
        browser_command(url)?,
        "未能打开默认浏览器，请复制链接。",
        "未收到 macOS 回执，请检查浏览器窗口。",
    )
}
fn validate(r: &Repository, p: &Preview, d: &Draft) -> Result<String> {
    if d.target == p.branch
        || d.target.is_empty()
        || d.target.len() > 255
        || d.target.starts_with('-')
        || r.call(
            &["check-ref-format", &format!("refs/heads/{}", d.target)],
            None,
            None,
        )?
        .code
            != 0
    {
        return Err("请指定与当前分支不同的有效目标分支。".into());
    }
    if d.title.trim().is_empty()
        || d.title.chars().count() > 255
        || d.title.chars().any(char::is_control)
        || d.description.len() > 16000
        || d.description.contains('\0')
        || d.description
            .lines()
            .any(|l| l.trim_start().starts_with('/'))
    {
        return Err("请检查标题和说明，暂不允许以 / 开头的 GitLab 快捷指令。".into());
    }
    let url = remote::target(r, &d.remote, true)?;
    Ok(project(&url)?.into())
}
pub(super) fn plan(api: &impl Api, r: &Repository, p: &mut Preview, d: &Draft) -> Result<()> {
    let name = validate(r, p, d)?;
    p.project_name = name.clone();
    inspect(api, r, p, d, &name)
}
fn inspect(api: &impl Api, r: &Repository, p: &mut Preview, d: &Draft, name: &str) -> Result<()> {
    let user = api.request("user", None)?;
    let uid = user["id"].as_u64().filter(|id| *id > 0).ok_or(AUTH)?;
    if user["state"] != "active" {
        return Err(AUTH.into());
    }
    let project = api.request(&format!("projects/{}", encode(name)), None)?;
    let id = project["id"].as_u64().filter(|id| *id > 0).ok_or(BAD)?;
    if project["path_with_namespace"] != name {
        return Err(REMOTE.into());
    }
    let root = format!("projects/{id}");
    let query=format!("{root}/merge_requests?state=opened&scope=all&source_branch={}&target_branch={}&per_page=20",encode(&p.branch),encode(&d.target));
    let opened = api.request(&query, None)?;
    let list = opened.as_array().ok_or(BAD)?;
    p.target = d.target.clone();
    p.protect = matches!(
        p.target.as_str(),
        "master" | "main" | "pre" | "test" | "develop-all"
    );
    p.summary = name.into();
    if let Some(existing) = list.iter().find(|v| v["source_project_id"] == id) {
        let url = link(name, id, existing, &p.branch, &d.target)?;
        p.blocked = format!("已有同方向 MR，未重复创建。 {url}");
        return Ok(());
    }
    if list.len() >= 20 {
        return Err("同名来源分支过多，请先在 GitLab 核查。".into());
    }
    p.other = branch(api, &root, &p.target)?;
    if branch(api, &root, &p.branch)? != p.head {
        return Err("本地与远端源分支不一致。请先核对推送状态，再创建 MR。".into());
    }
    let base = r
        .run(&["merge-base", &p.head, &p.other])
        .map_err(|_| "本地缺少目标提交或共同祖先，请先获取远端，再核对分支。")?;
    if !verify_oid(&base) {
        return Err(BAD.into());
    }
    if base == p.head {
        p.blocked = "目标分支已包含当前提交，无需创建 MR。".into();
        return Ok(());
    }
    p.commits = history(r, &format!("{}..{}", p.other, p.head))?;
    p.files = paths(r, &base, &p.head)?;
    p.summary = format!(
        "{name} · 源提交 {} · 目标提交 {}",
        &p.head[..10],
        &p.other[..10]
    );
    p.binding = hash(format!("{name}\n{id}\n{uid}").as_bytes());
    p.project_id = id;
    Ok(())
}
fn create(api: &impl Api, p: &Preview, d: &Draft, name: &str) -> Result<String> {
    let body = json!({"source_branch":p.branch,"target_branch":d.target,"title":d.title,"description":d.description});
    let mr = api.request(
        &format!("projects/{}/merge_requests", p.project_id),
        Some(&body),
    )?;
    let url = link(name, p.project_id, &mr, &p.branch, &p.target).map_err(|_| UNKNOWN)?;
    if mr["sha"].as_str() != Some(p.head.as_str()) {
        return Ok(format!("MR 已创建，源提交未核实，请立即检查。 {url}"));
    }
    Ok(format!("已创建 MR，等待项目审批。 {url}"))
}
pub(super) fn execute(api: &impl Api, r: &Repository, p: &Preview, d: &Draft) -> Result<String> {
    if validate(r, p, d)? != p.project_name {
        return Err(STALE.into());
    }
    create(api, p, d, &p.project_name)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_canonical_mr_links_reach_default_browser() {
        let url = mr_url("team/sub-group/demo_app", 42);
        let cmd = browser_command(&url).unwrap();
        assert_eq!(cmd.get_program(), "/usr/bin/open");
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            vec![std::ffi::OsStr::new(&url)]
        );
        for bad in [
            url.replace("https:", "http:"),
            url.replace(HOST, "external.invalid"),
            url.replace(HOST, &format!("{HOST}@external.invalid")),
            url.replace(HOST, &format!("oauth2@{HOST}")),
            url.replace("team", ".."),
            url.replace("team", "%2e%2e"),
            url.replace("/-/merge_requests/", "/-/issues/"),
            url.replace("42", "0"),
            url.replace("42", "1/merge"),
            format!("{url}?x=1"),
            format!("{url}#123"),
            format!("{url}\n"),
            "file:///tmp/test".into(),
        ] {
            assert!(browser_command(&bad).is_err());
        }
    }
    #[test]
    fn strict_remote() {
        for path in [
            "git@gitlab.com:a/b/c.git",
            "https://gitlab.com/a/b/c.git",
            "ssh://git@gitlab.com/a/b/c",
        ] {
            assert_eq!(project(path).unwrap(), "a/b/c")
        }
        for path in [
            "https://gitlab.com.something.org/a/b",
            "https://gitlab.com/a/../b",
            "https://gitlab.com/a/b?x",
            "https://gitlab.com@wrong.invalid/a/b",
            "http://gitlab.com/a/b",
            "https://gitlab.com/a/%2fb",
        ] {
            assert!(project(path).is_err())
        }
        assert_eq!(encode("a/b&c"), "a%2Fb%26c");
    }
    #[test]
    #[ignore = "explicit read-only check of the local GitLab.com login"]
    fn keychain_read_only() {
        let data = Client::login()
            .and_then(|c| c.request("user", None))
            .unwrap();
        assert!(data["id"].as_u64().is_some() && data["state"] == "active")
    }
}
