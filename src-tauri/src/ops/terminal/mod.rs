//! Project tools never execute package contents while discovering Node or listing scripts.
mod pty;
use super::Access;
use crate::repo::{self, Result};
pub use pty::{Frame, Sessions};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env, fs,
    io::Read,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Serialize, Default)]
pub struct Tools {
    pub versions: Vec<String>,
    pub recommended: Option<String>,
    pub scripts: BTreeMap<String, String>,
    pub manifest: String,
    pub notice: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Launch {
    pub path: String,
    pub node: Option<String>,
    pub script: Option<String>,
    pub manifest: Option<String>,
}

fn project(access: &Access, path: &str) -> Result<PathBuf> {
    access.base(path)?;
    let root = repo::root(path)?;
    if root != Path::new(path) {
        return Err("项目位置已变化，请刷新。".into());
    }
    Ok(root)
}

pub(super) fn small_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "无法读取文件或文件是符号链接。")?;
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= limit)
    {
        return Err("文件过大或不是普通文件。".into());
    }
    let mut data = Vec::new();
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| "读取失败。")?;
    if data.len() as u64 > limit {
        return Err("文件过大。".into());
    }
    Ok(data)
}

#[derive(Deserialize)]
struct Package {
    #[serde(default)]
    scripts: BTreeMap<String, String>,
    #[serde(default)]
    engines: serde_json::Value,
}
fn package(root: &Path) -> Result<(String, Package)> {
    let path = root.join("package.json");
    if !path.exists() {
        return Err("项目根目录没有 package.json，仍可使用终端。".into());
    }
    let data = small_file(&path, 1024 * 1024).map_err(|e| format!("package.json · {e}"))?;
    let package: Package =
        serde_json::from_slice(data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&data))
            .map_err(|_| "package.json 或 scripts 格式不正确。")?;
    Ok((repo::hash(&data), package))
}

const CLI: &str = "lib/node_modules/npm/bin/npm-cli.js";
type Versions = BTreeMap<[u32; 3], PathBuf>;
fn nvm_dir() -> Option<PathBuf> {
    env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".nvm")))
}
fn label([a, b, c]: [u32; 3]) -> String {
    format!("v{a}.{b}.{c}")
}
fn installed_in(nvm: &Path) -> Versions {
    let mut out = Versions::new();
    let Ok(entries) = fs::read_dir(nvm.join("versions/node")) else {
        return out;
    };
    // nvm records a complete version in each directory name. Do not invoke
    // node, source shell profiles, or include unrelated installations on PATH.
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(v) = name.strip_prefix('v') else {
            continue;
        };
        let Ok(parts) = v
            .split('.')
            .map(str::parse::<u32>)
            .collect::<std::result::Result<Vec<_>, _>>()
        else {
            continue;
        };
        let Ok(key) = <[u32; 3]>::try_from(parts) else {
            continue;
        };
        let dir = entry.path();
        if name == label(key)
            && entry.file_type().is_ok_and(|ty| ty.is_dir())
            && dir
                .join("bin/node")
                .metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        {
            out.insert(key, dir);
        }
    }
    out
}
fn installed() -> Versions {
    nvm_dir().map(|dir| installed_in(&dir)).unwrap_or_default()
}

fn hint(path: &Path) -> Option<String> {
    let bytes = small_file(path, 256).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    let value = text
        .lines()
        .map(|s| s.split('#').next().unwrap_or("").trim())
        .find(|s| !s.is_empty())?;
    let key = value.strip_prefix("lts/").unwrap_or(value);
    (!key.is_empty()
        && key.len() <= 64
        && (value == "lts/*"
            || key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                && !key.starts_with('.')))
    .then(|| value.to_owned())
}
fn recommend_in(root: &Path, versions: &[String], nvm: &Path) -> Option<String> {
    let aliases = nvm.join("alias");
    let Some(mut value) = hint(&root.join(".nvmrc"))
        .or_else(|| hint(&root.join(".node-version")))
        .or_else(|| hint(&aliases.join("default")))
    else {
        return versions.first().cloned();
    };
    for _ in 0..8 {
        if matches!(value.as_str(), "node" | "stable") {
            return versions.first().cloned();
        }
        let v = value.strip_prefix('v').unwrap_or(&value);
        if v.split('.').all(|s| s.parse::<u32>().is_ok()) {
            let exact = format!("v{v}");
            let pattern = format!("{exact}.");
            return versions
                .iter()
                .find(|item| **item == exact || item.starts_with(&pattern))
                .cloned()
                .or(Some(exact));
        }
        let Some(alias) = hint(&aliases.join(&value)) else {
            break;
        };
        value = alias;
    }
    Some(value)
}

// Only interpret a single inclusive numeric lower bound. Do not guess
// npm ranges with exclusions, alternatives, or upper bounds.
fn numeric_version(value: &str) -> Option<[u32; 3]> {
    let mut parts = [0; 3];
    for (i, v) in value.trim().split('.').enumerate() {
        *parts.get_mut(i)? = v.parse().ok()?;
    }
    Some(parts)
}
fn recommended(root: &Path, versions: &[String], pkg: Option<&Package>) -> Option<String> {
    if versions.is_empty() {
        return None;
    }
    let dir = nvm_dir()?;
    let fallback = recommend_in(root, versions, &dir);
    if root.join(".nvmrc").exists() || root.join(".node-version").exists() {
        return fallback;
    }
    let Some(min) = pkg
        .and_then(|p| p.engines["node"].as_str())
        .and_then(|rule| rule.trim().strip_prefix(">="))
        .and_then(numeric_version)
    else {
        return fallback;
    };
    let fits = |s: &str| {
        s.strip_prefix('v')
            .and_then(numeric_version)
            .is_some_and(|v| v >= min)
    };
    fallback
        .filter(|v| fits(v) && versions.contains(v))
        .or_else(|| versions.iter().find(|v| fits(v)).cloned())
        .or_else(|| Some(label(min)))
}

fn selected_node<'a>(id: &str, versions: &'a Versions) -> Result<&'a PathBuf> {
    versions
        .iter()
        .find(|(v, _)| label(**v) == id)
        .map(|(_, p)| p)
        .ok_or_else(|| {
            "所选 Node 不可用或项目要求的版本未安装。请在「Node 版本」中重新选择。".into()
        })
}

pub(super) fn git_node(root: &Path, preference: Option<&str>) -> Result<Option<PathBuf>> {
    let preference = preference.filter(|s| !s.is_empty());
    if preference.is_none()
        && !["package.json", ".nvmrc", ".node-version"]
            .iter()
            .any(|file| root.join(file).exists())
    {
        return Ok(None);
    }
    let versions = installed();
    if let Some(id) = preference {
        return selected_node(id, &versions).cloned().map(Some);
    }
    if versions.is_empty() {
        return Ok(None);
    }
    let names: Vec<_> = versions.keys().rev().copied().map(label).collect();
    let pkg = package(root).ok();
    recommended(root, &names, pkg.as_ref().map(|(_, p)| p))
        .map(|id| selected_node(&id, &versions).cloned())
        .transpose()
}

// Load nvm only on demand, using the signed bundle's startup script. No
// per-session file is created and no project-controlled startup code runs.
fn shell_init(cmd: &mut Command, shell_dir: Option<&Path>) -> Result<()> {
    if cmd.get_program() != "/bin/zsh" {
        return Ok(());
    }
    if let Some(dir) = nvm_dir().filter(|dir| dir.join("nvm.sh").is_file()) {
        let shell_dir = verified_shell_dir(shell_dir)?;
        cmd.args(["-d", "-i"])
            .env("ZDOTDIR", shell_dir)
            .env("NVM_DIR", dir);
    } else {
        cmd.args(["-f", "-i"]);
    }
    Ok(())
}

fn verified_shell_dir(shell_dir: Option<&Path>) -> Result<&Path> {
    const MISSING: &str = "缺少终端启动资源，请从完整的 GitDesk.app 打开项目终端。";
    let dir = shell_dir.ok_or(MISSING)?;
    let rc = small_file(&dir.join(".zshrc"), 4096).map_err(|_| MISSING)?;
    if rc != include_bytes!("../../../shell/.zshrc") {
        return Err("终端启动脚本不一致，请检查 GitDesk 安装包。".into());
    }
    Ok(dir)
}

pub fn tools(access: &Access, path: &str) -> Result<Tools> {
    let dir = project(access, path)?;
    let versions: Vec<_> = installed().keys().rev().copied().map(label).collect();
    let pkg = package(&dir);
    let mut info = Tools {
        recommended: recommended(&dir, &versions, pkg.as_ref().ok().map(|(_, p)| p)),
        versions,
        ..Tools::default()
    };
    match pkg {
        Ok((manifest, package)) => {
            info.manifest = manifest;
            info.scripts = package.scripts;
        }
        Err(e) => info.notice = e,
    }
    Ok(info)
}

pub(super) fn apply_node(cmd: &mut Command, selected: Option<&Path>) -> Result<()> {
    let mut paths = vec![];
    if let Some(n) = selected {
        paths.push(n.join("bin"));
    }
    paths.extend(
        [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ]
        .map(PathBuf::from),
    );
    // Keep existing absolute paths for Git credential and signing helpers.
    if cmd.get_program() == "/usr/bin/git" {
        if let Some(path) = env::var_os("PATH") {
            for dir in env::split_paths(&path).filter(|p| p.is_absolute()) {
                if !paths.contains(&dir) {
                    paths.push(dir);
                }
            }
        }
    }
    if let Some(nvm) = nvm_dir() {
        cmd.env("NVM_DIR", nvm);
    }
    if let Some(n) = selected {
        cmd.env("NVM_BIN", n.join("bin"))
            .env("NVM_INC", n.join("include/node"));
    }
    cmd.env(
        "PATH",
        env::join_paths(paths).map_err(|_| "Node 路径无效。")?,
    )
    .env_remove("NODE_OPTIONS")
    .env_remove("NODE_PATH");
    Ok(())
}

fn command(access: &Access, q: &Launch, versions: &Versions) -> Result<Command> {
    let dir = project(access, &q.path)?;
    let selected = match &q.node {
        Some(id) => Some(selected_node(id, versions)?),
        None if versions.is_empty() && q.script.is_none() => None,
        None => return Err("请先选择已安装的 Node 版本。".into()),
    };
    let mut cmd = if let Some(key) = &q.script {
        let node = selected.ok_or("缺少 Node 和 npm。")?;
        let (manifest, pkg) = package(&dir)?;
        if q.manifest.as_ref() != Some(&manifest) || !pkg.scripts.contains_key(key) {
            return Err("package.json 已变化，请刷新并重新核对命令。".into());
        }
        if key.is_empty() || key.starts_with('-') || key.chars().any(char::is_control) {
            return Err("此脚本名不适合作为 npm 参数，请在终端手动执行。".into());
        }
        if !node.join(CLI).is_file() || !node.join("bin/npm").is_file() {
            return Err("此 nvm 版本没有配套 npm，请选择其他版本。".into());
        }
        let mut cmd = Command::new(node.join("bin/node"));
        cmd.arg(node.join(CLI))
            .arg("run-script")
            .arg(key)
            .env("npm_config_update_notifier", "false")
            .env("npm_config_fund", "false");
        cmd
    } else {
        let mut shell = Command::new("/bin/zsh");
        // User rc files and version managers can silently replace the selected Node.
        shell.env("PROMPT", "%1~ %# ");
        shell
    };
    apply_node(&mut cmd, selected.map(PathBuf::as_path))?;
    cmd.current_dir(&dir)
        .env("PWD", &dir)
        .env("SHELL", "/bin/zsh")
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor")
        .env("LANG", "en_US.UTF-8");
    Ok(cmd)
}

impl Sessions {
    pub fn start(&self, access: &Access, q: &Launch) -> Result<u32> {
        self.spawn(command(access, q, &installed())?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{os::unix::fs::symlink, time::Instant};

    fn fixture() -> (tempfile::TempDir, Access, Launch) {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().canonicalize().unwrap();
        fs::create_dir(dir.join(".git")).unwrap();
        let path = dir.to_str().unwrap().to_owned();
        let data = serde_json::json!({"sources":[{"root":path,"base":""}],"marks":{},"notes":[]});
        let access = Access::load(&data.to_string()).unwrap();
        (
            t,
            access,
            Launch {
                path,
                node: None,
                script: None,
                manifest: None,
            },
        )
    }

    fn fixture_npm(dir: &Path) {
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::create_dir_all(dir.join(CLI).parent().unwrap()).unwrap();
        fs::write(dir.join(CLI), "").unwrap();
        fs::write(dir.join("bin/npm"), "").unwrap();
    }
    #[test]
    fn unavailable_terminal_resource_is_local_to_the_shell_and_never_uses_a_project_script() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let state = Sessions::new(None);
        state.shutdown();
        for missing in [None, Some(dir)] {
            assert!(verified_shell_dir(missing)
                .unwrap_err()
                .contains("完整的 GitDesk.app"));
        }
        fs::write(dir.join(".zshrc"), b"unexpected content").unwrap();
        assert!(verified_shell_dir(Some(dir))
            .unwrap_err()
            .contains("不一致"));
        fs::write(dir.join(".zshrc"), include_bytes!("../../../shell/.zshrc")).unwrap();
        assert_eq!(verified_shell_dir(Some(dir)).unwrap(), dir);
    }

    #[test]
    fn follows_only_nvm_installations_and_aliases() {
        let t = tempfile::tempdir().unwrap();
        let nvm = t.path().join("nvm");
        let versions = nvm.join("versions/node");
        for prefix in [
            versions.join("v20.2.1"),
            versions.join("v20.12.0"),
            versions.join("v18.20.8"),
            t.path().join("node-v24"),
        ] {
            fs::create_dir_all(prefix.join("bin")).unwrap();
            symlink("/usr/bin/true", prefix.join("bin/node")).unwrap();
        }
        fs::create_dir_all(nvm.join("alias/lts")).unwrap();
        fs::write(nvm.join("alias/default"), "18\n").unwrap();
        let list: Vec<_> = installed_in(&nvm)
            .keys()
            .rev()
            .copied()
            .map(label)
            .collect();
        assert_eq!(list, ["v20.12.0", "v20.2.1", "v18.20.8"]);
        assert_eq!(recommend_in(t.path(), &list, &nvm).unwrap(), "v18.20.8");
        fs::write(t.path().join(".nvmrc"), "# target\n20 # project\n").unwrap();
        assert_eq!(recommend_in(t.path(), &list, &nvm).unwrap(), "v20.12.0");
        fs::write(t.path().join(".nvmrc"), "lts/iron\n").unwrap();
        fs::write(nvm.join("alias/lts/iron"), "v20.2.1\n").unwrap();
        assert_eq!(recommend_in(t.path(), &list, &nvm).unwrap(), "v20.2.1");
        fs::remove_file(versions.join("v20.2.1/bin/node")).unwrap();
        assert_eq!(installed_in(&nvm).len(), 2);
    }
    #[test]
    fn project_manifest_is_bound_to_the_project_and_preview() {
        let (tmp, access, mut q) = fixture();
        let path = tmp.path().join("package.json");
        assert!(tools(&Access::default(), &q.path).is_err());
        assert!(!tools(&access, &q.path).unwrap().notice.is_empty());
        fs::write(
            &path,
            r#"{"scripts":{"start":"one","prestart":"setup","-v":"two"}}"#,
        )
        .unwrap();
        let info = tools(&access, &q.path).unwrap();
        assert_eq!(info.scripts.len(), 3);
        let prefix = tmp.path().join("test node");
        fixture_npm(&prefix);
        let versions = BTreeMap::from([([20, 1, 0], prefix.clone())]);
        q.node = Some("v20.1.0".into());
        q.script = Some("start".into());
        q.manifest = Some(info.manifest);
        let cmd = command(&access, &q, &versions).unwrap();
        assert_eq!(cmd.get_program(), prefix.join("bin/node"));
        assert_eq!(cmd.get_args().last().unwrap(), "start");
        assert_eq!(cmd.get_current_dir().unwrap(), Path::new(&q.path));
        q.script = Some("-v".into());
        assert!(command(&access, &q, &versions).is_err());
        q.script = Some("start".into());
        fs::write(&path, r#"{"scripts":{"start":"changed"}}"#).unwrap();
        assert!(command(&access, &q, &versions).is_err());
        fs::remove_file(&path).unwrap();
        symlink("other", &path).unwrap();
        fs::write(tmp.path().join("other"), "{}").unwrap();
        assert!(package(tmp.path()).is_err());
        assert!(command(&access, &q, &versions).is_err());
    }

    #[test]
    fn node_hints_cannot_run_commands_or_substitute_an_unavailable_version() {
        let (tmp, access, mut q) = fixture();
        let versions = vec!["v22.2.1".into(), "v20.1.2".into(), "v20.0.7".into()];
        for (text, want) in [
            ("20\n", "v20.1.2"),
            ("v20.0", "v20.0.7"),
            ("16", "v16"),
            ("$(touch x)", "v22.2.1"),
        ] {
            fs::write(tmp.path().join(".nvmrc"), text).unwrap();
            assert_eq!(
                recommend_in(tmp.path(), &versions, tmp.path()).unwrap(),
                want
            );
        }
        assert!(!tmp.path().join("x").exists());
        q.node = Some("/tmp/bin".into());
        assert!(command(&access, &q, &Versions::new()).is_err());
    }

    fn collect(s: &Sessions, id: u32, until: &str) -> String {
        let now = Instant::now();
        let mut data = Vec::new();
        while now.elapsed().as_secs() < 8 {
            let frame = s.read(id).unwrap();
            data.extend(STANDARD.decode(frame.data).unwrap());
            let out = String::from_utf8_lossy(&data);
            if let Some(exit) = frame.exit {
                assert_eq!(exit, "已退出 · 0");
                return out.to_string();
            }
            if !until.is_empty() && out.contains(until) {
                return out.to_string();
            }
        }
        panic!("pty timeout")
    }
    #[test]
    fn real_tty_interactive_size_and_release() {
        let (_tmp, access, q) = fixture();
        let s = Sessions::default();
        let shell = command(&access, &q, &Versions::new()).unwrap();
        let id = s.spawn(shell).unwrap();
        s.resize(id, 96, 32).unwrap();
        s.write(id, "stty size\r").unwrap();
        assert!(collect(&s, id, "32 96").contains("32 96"));
        s.write(id, "exit 0\r").unwrap();
        collect(&s, id, "");
        assert!(s.read(id).is_err());
        s.close(id).unwrap();
        let id = s
            .spawn(command(&access, &q, &Versions::new()).unwrap())
            .unwrap();
        s.close(id).unwrap();
        assert!(s.write(id, "ignored").is_err());
    }
    #[test]
    fn project_tools_many_scripts() {
        let (tmp, access, q) = fixture();
        let scripts = (0..2000)
            .map(|i| (format!("test-{i}"), "echo ok"))
            .collect::<BTreeMap<_, _>>();
        fs::write(
            tmp.path().join("package.json"),
            serde_json::json!({"scripts":scripts}).to_string(),
        )
        .unwrap();
        let mut times = vec![];
        for _ in 0..20 {
            let t = Instant::now();
            let result = tools(&access, &q.path).unwrap();
            assert_eq!(result.scripts.len(), 2000);
            assert_eq!(result.scripts["test-1999"], "echo ok");
            times.push(t.elapsed().as_micros());
        }
        times.sort();
        eprintln!(
            "2000 script project tools x20, median {}us p95 {}us",
            times[9], times[18]
        );
    }

    #[test]
    #[ignore = "explicit local check of installed Node and npm with disposable scripts"]
    fn real_installed_runtimes() {
        let versions = installed();
        let sessions = Sessions::default();
        assert!(versions.keys().any(|v| v[0] == 20));
        assert!(versions.keys().any(|v| v[0] == 22));
        for (v, prefix) in &versions {
            let (tmp, access, mut q) = fixture();
            let version = label(*v);
            let manifest = serde_json::json!({"name":"fixture","version":"1.0.0","private":true,"scripts":{
                "versions":"node -e \"console.log('NODE='+process.version);console.log('NPM='+process.env.npm_node_execpath);console.log('PWD='+process.cwd())\"",
                "wait":"node listen.cjs"
            }});
            fs::write(tmp.path().join("package.json"), manifest.to_string()).unwrap();
            q.manifest = Some(package(tmp.path()).unwrap().0);
            q.node = Some(version.clone());
            let start = |req: &Launch| {
                let mut cmd = command(&access, req, &versions).unwrap();
                cmd.env("HOME", &q.path)
                    .env("npm_config_cache", tmp.path().join("cache"))
                    .env("npm_config_offline", "true")
                    .env("npm_config_userconfig", "/dev/null");
                sessions.spawn(cmd).unwrap()
            };
            let shell = start(&q);
            sessions
                .write(
                    shell,
                    "node -v && npm -v && echo CURRENT=$(nvm current) && echo $PWD\rexit 0\r",
                )
                .unwrap();
            let output = collect(&sessions, shell, "");
            assert!(output.contains(&version) && output.contains(&q.path));
            assert!(output.contains(&format!("CURRENT={version}")));
            q.script = Some("versions".into());
            let out = collect(&sessions, start(&q), "");
            assert!(out.contains(&format!("NODE={version}")));
            assert!(out.contains(&format!("NPM={}/bin/node", prefix.display())));
            assert!(out.contains(&format!("PWD={}", q.path)));
            eprintln!("{version} shell, nvm current and npm match");
            if v[0] == 22 {
                // A replacement dev server has to acquire the very same port.
                fs::write(
                    tmp.path().join("listen.cjs"),
                    r#"
                    const fs = require('fs'), server = require('net').createServer()
                    const port = fs.existsSync('port') ? Number(fs.readFileSync('port','utf8')) : 0
                    server.listen(port, '127.0.0.1', () => {
                        fs.writeFileSync('port', String(server.address().port))
                        console.log('RUNNING')
                    })
                "#,
                )
                .unwrap();
                q.script = Some("wait".into());
                let id = start(&q);
                let before = collect(&sessions, id, "RUNNING\r\n");
                assert!(before.contains("RUNNING\r\n"));
                let port = fs::read_to_string(tmp.path().join("port")).unwrap();
                sessions.close(id).unwrap();
                assert!(sessions.read(id).is_err());
                let next = start(&q);
                assert_ne!(next, id);
                let id = next;
                assert!(collect(&sessions, id, "RUNNING\r\n").contains("RUNNING\r\n"));
                assert_eq!(fs::read_to_string(tmp.path().join("port")).unwrap(), port);
                eprintln!("npm restart re-acquired the same local port");
                sessions.write(id, "\x03").unwrap();
                let t = Instant::now();
                while sessions.read(id).unwrap().exit.is_none() {
                    assert!(t.elapsed().as_secs() < 5);
                }
                assert!(sessions.read(id).is_err());
                eprintln!("npm Ctrl+C exited and reaped");
            }
        }
    }

    #[test]
    fn commands_in_two_projects_use_separate_paths() {
        let (t1, a, q) = fixture();
        let (t2, b, q2) = fixture();
        let s = Sessions::default();
        let mut ids = vec![];
        for (tmp, access, mut q, major) in [(&t1, a, q, 20), (&t2, b, q2, 22)] {
            let bin = tmp.path().join("bin");
            fixture_npm(tmp.path());
            let file = bin.join("node");
            fs::write(&file, format!("#!/bin/sh\necho runtime-{major}-$2-$3\n")).unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
            fs::write(
                tmp.path().join("package.json"),
                r#"{"scripts":{"dev":"mock"}}"#,
            )
            .unwrap();
            q.manifest = Some(package(tmp.path()).unwrap().0);
            q.node = Some(format!("v{major}.0.0"));
            q.script = Some("dev".into());
            let versions = BTreeMap::from([([major, 0, 0], tmp.path().to_owned())]);
            ids.push((
                major,
                s.spawn(command(&access, &q, &versions).unwrap()).unwrap(),
            ));
            q.script = None;
            let id = s.spawn(command(&access, &q, &versions).unwrap()).unwrap();
            s.write(id, "node\r").unwrap();
            assert!(
                collect(&s, id, &format!("runtime-{major}")).contains(&format!("runtime-{major}"))
            );
            s.close(id).unwrap();
        }
        for (major, id) in ids {
            assert!(collect(&s, id, "").contains(&format!("runtime-{major}-run-script-dev")));
        }
    }
}
