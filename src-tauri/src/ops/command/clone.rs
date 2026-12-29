// A clone has no trusted Repository yet. Keep its destination private until checkout succeeds.
use super::drain;
use crate::repo::{self, Result};
use regex::Regex;
use std::{
    ffi::CString,
    fs,
    io::ErrorKind,
    os::unix::{ffi::OsStrExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

const EXISTS: &str = "目标已存在，未覆盖任何内容。请换个文件夹名，已有仓库可直接「添加仓库」。";
const INVALID: &str = "请使用 HTTPS 或 SSH 仓库地址，勿包含密码、令牌、查询参数或片段。";
const CANCELED: &str = "已取消克隆。";
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(?:",
        r"(?:https://|ssh://(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?)",
        r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?::[0-9]{1,5})?/",
        r"|(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*:",
        r")([\p{L}\p{N}._~%+/-]+)$"
    ))
    .unwrap()
});

fn validate(address: &str, name: &str) -> Result<()> {
    if address.len() > 4096 {
        return Err(INVALID.into());
    }
    let parts = ADDRESS.captures(address).ok_or(INVALID)?;
    let path = parts[1].strip_suffix('/').unwrap_or(&parts[1]);
    if path.split('/').any(|p| matches!(p, "" | "." | ".."))
        || address.contains("://") && tauri::Url::parse(address).is_err()
        || address.starts_with("file:")
        || address.starts_with("http:")
    {
        return Err(INVALID.into());
    }
    if name.is_empty()
        || name.len() > 255
        || name.trim() != name
        || name.starts_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("请输入单个文件夹名，不能以点开头或包含路径分隔符。".into());
    }
    Ok(())
}

#[derive(Default)]
pub struct Clones(Mutex<Option<Arc<AtomicBool>>>);
impl Clones {
    pub fn start(&self) -> Result<Arc<AtomicBool>> {
        let mut active = self.0.lock().map_err(|_| "无法读取克隆状态。")?;
        if active.is_some() {
            return Err("已有克隆任务正在运行。".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        *active = Some(stop.clone());
        Ok(stop)
    }
    pub fn finish(&self) {
        if let Ok(mut active) = self.0.lock() {
            *active = None;
        }
    }
    pub fn cancel(&self) {
        if let Ok(active) = self.0.lock() {
            if let Some(stop) = active.as_ref() {
                stop.store(true, Ordering::Release);
            }
        }
    }
}

fn publish(from: &Path, to: &Path) -> Result<()> {
    let path = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| "路径无效。");
    let (src, dst) = (path(from)?, path(to)?);
    // macOS atomic no-replace, including an empty directory or symlink created during download.
    // SAFETY: both path strings stay NUL-terminated and live throughout this call.
    if unsafe { libc::renamex_np(src.as_ptr(), dst.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err(
            if std::io::Error::last_os_error().kind() == ErrorKind::AlreadyExists {
                EXISTS
            } else {
                "无法保存克隆结果，请检查目录权限、磁盘空间及文件系统支持。"
            }
            .into(),
        );
    }
    Ok(())
}

fn checkout(mut cmd: Command, address: &str, stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        return Err(CANCELED.into());
    }
    let mut child = cmd
        .process_group(0)
        .env("LC_ALL", "C")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "clone",
            "--quiet",
            "--no-recurse-submodules",
            "--",
            address,
            "repo",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "无法运行系统 Git。")?;
    let stderr = drain(
        child.stderr.take().ok_or("无法读取克隆状态。")?,
        super::STDERR_LIMIT,
    );
    let start = Instant::now();
    loop {
        let failure = match child.wait_timeout(Duration::from_millis(150)) {
            Ok(Some(status)) => {
                if status.success() {
                    return Ok(());
                }
                let output = stderr.join().unwrap_or_default();
                return Err(super::diagnostic::describe(
                    Some("clone"),
                    status.code().unwrap_or(-1),
                    &output,
                    None,
                ));
            }
            Ok(None) if stop.load(Ordering::Acquire) => CANCELED,
            Ok(None) if start.elapsed() >= Duration::from_secs(900) => {
                "克隆超过 15 分钟，请检查网络或仓库大小。"
            }
            Ok(None) => continue,
            Err(_) => "无法读取克隆进度，请检查目标目录。",
        };
        // SAFETY: the child was launched in its own process group and has not been reaped.
        unsafe {
            libc::killpg(child.id() as i32, libc::SIGKILL);
        }
        let _ = child.wait();
        return Err(failure.into());
    }
}

pub fn clone_project(address: &str, parent: &str, name: &str, stop: &AtomicBool) -> Result<String> {
    validate(address, name)?;
    clone_into(address, Path::new(parent), name, stop, |cmd| {
        cmd.env("GIT_ALLOW_PROTOCOL", "https:ssh");
    })
}

fn clone_into(
    address: &str,
    parent: &Path,
    name: &str,
    stop: &AtomicBool,
    configure: impl FnOnce(&mut Command),
) -> Result<String> {
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("请选择可访问的本地父目录。".into());
    }
    let parent = parent
        .canonicalize()
        .map_err(|_| "父目录不可用，请重新选择。")?;
    if parent
        .components()
        .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("不能克隆到 Git 内部目录。".into());
    }
    let target = parent.join(name);
    let root = target.to_str().ok_or("目标路径编码不受支持。")?.to_owned();
    match fs::symlink_metadata(&target) {
        Ok(_) => return Err(EXISTS.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(_) => return Err("目标路径无效或无法访问。".into()),
    }
    let stage = tempfile::Builder::new()
        .prefix(".gitdesk-clone-")
        .tempdir_in(&parent)
        .map_err(|_| "无法创建临时目录，请检查父目录的写入权限。")?;
    let mut cmd = repo::command(stage.path());
    configure(&mut cmd);
    checkout(cmd, address, stop)?;
    let from = stage.path().join("repo");
    if !from.join(".git").is_dir() {
        return Err("未找到克隆后的 Git 仓库。".into());
    }
    if stop.load(Ordering::Acquire) {
        return Err(CANCELED.into());
    }
    publish(&from, &target)?;
    Ok(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_git_addresses_and_rejects_secrets_and_traversal() {
        for a in [
            "https://git.example:8443/team/project.git",
            "git@server:org/repo.git",
            "ssh://git@host:2222/group/app",
            "https://example.org/团队/项目/",
        ] {
            assert!(validate(a, "项目 1").is_ok());
        }
        for a in [
            "--upload-pack=x",
            "/tmp/path",
            "file:///local",
            "ext::test",
            "https://example.org",
            "https://user:pass@example.org/org/repo",
            "ssh://git:pass@git.example/org/project",
            "https://host/r?key=value",
            "git@-bad:a",
            "https://host/../folder",
            "git@host:test\nfoo",
            "http://host/repo",
        ] {
            assert!(validate(a, "project").is_err(), "{a}");
        }
        for name in [
            "", ".", "..", ".git", "/tmp", "a/b", "x:y", "a\\b", "name ", "a\nb",
        ] {
            assert!(validate("git@host:org/repo.git", name).is_err());
        }
    }
    #[test]
    fn clone_fixture_into_new_folder_and_scan() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("origin");
        fs::create_dir(&src).unwrap();
        let git = |args: &[&str]| {
            assert!(repo::command(&src)
                .args(args)
                .output()
                .unwrap()
                .status
                .success())
        };
        git(&["init", "-b", "main"]);
        fs::write(src.join("note.txt"), "sample").unwrap();
        git(&["add", "note.txt"]);
        git(&[
            "-c",
            "user.name=Demo",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "sample",
        ]);
        let address = "https://demo.invalid/team/sample.git";
        let config = |cmd: &mut Command| {
            cmd.env("GIT_ALLOW_PROTOCOL", "file")
                .env("GIT_CONFIG_COUNT", "1")
                .env(
                    "GIT_CONFIG_KEY_0",
                    format!("url.{}.insteadOf", src.display()),
                )
                .env("GIT_CONFIG_VALUE_0", address);
        };
        let run = || {
            clone_into(
                address,
                tmp.path(),
                "新 项目",
                &AtomicBool::new(false),
                config,
            )
        };
        let root = run().unwrap();
        assert_eq!(
            fs::read_to_string(Path::new(&root).join("note.txt")).unwrap(),
            "sample"
        );
        assert_eq!(repo::scan(&root, "").unwrap().branch, "main");
        assert_eq!(run().unwrap_err(), EXISTS);
        assert_eq!(
            fs::read_to_string(Path::new(&root).join("note.txt")).unwrap(),
            "sample"
        );
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
    }
    #[test]
    fn no_overwrite_even_for_empty_directories_or_dangling_links() {
        let tmp = tempfile::tempdir().unwrap();
        let from = tmp.path().join("src");
        let dest = tmp.path().join("existing");
        fs::create_dir(&from).unwrap();
        fs::create_dir(&dest).unwrap();
        assert!(publish(&from, &dest).is_err());
        assert!(from.exists());
        std::os::unix::fs::symlink(tmp.path().join("missing"), tmp.path().join("link")).unwrap();
        for name in ["existing", "link"] {
            assert_eq!(
                clone_project(
                    "git@host:repo",
                    tmp.path().to_str().unwrap(),
                    name,
                    &AtomicBool::new(false)
                )
                .unwrap_err(),
                EXISTS
            );
        }
    }
    #[test]
    fn cancellation_and_failure_leave_no_destination() {
        let tmp = tempfile::tempdir().unwrap();
        let jobs = Clones::default();
        let stop = jobs.start().unwrap();
        assert!(jobs.start().is_err());
        jobs.cancel();
        assert_eq!(
            clone_project(
                "git@host:repo",
                tmp.path().to_str().unwrap(),
                "cancel",
                &stop
            )
            .unwrap_err(),
            CANCELED
        );
        jobs.finish();
        let stop = jobs.start().unwrap();
        let err = clone_into(
            "private-fixture-missing",
            tmp.path(),
            "missing",
            &stop,
            |cmd| {
                cmd.env("GIT_ALLOW_PROTOCOL", "file");
            },
        )
        .unwrap_err();
        assert!(!err.contains("private-fixture"));
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
    }
}
