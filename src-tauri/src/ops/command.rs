use crate::repo::{command, root, verify_oid, Result};
use std::{
    io::{Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use wait_timeout::ChildExt;

const LIMIT: usize = 8 * 1024 * 1024;
pub(super) struct Repository {
    pub dir: PathBuf,
    pub git_dir: PathBuf,
}
pub(super) struct Output {
    pub code: i32,
    pub text: String,
    err: String,
}
impl Output {
    pub fn checked(self) -> Result<String> {
        let mut text = self.checked_raw()?;
        if text.ends_with('\n') {
            text.pop();
        }
        Ok(text)
    }
    pub fn checked_raw(self) -> Result<String> {
        if self.code == 0 {
            return Ok(self.text);
        }
        let e = self.err.to_ascii_lowercase();
        // Never forward hook stderr, remote URLs or credential helper output to the UI.
        Err(
            if e.contains("non-fast-forward") || e.contains("fetch first") {
                "远端已有新提交。请获取远端分支，合并后再推送。"
            } else if e.contains("identity unknown") || e.contains("email address") {
                "本机缺少 Git 提交身份，请先配置 user.name 和 user.email。"
            } else if e.contains("authentication")
                || e.contains("permission denied")
                || e.contains("username")
            {
                "认证失败，请检查 Git 凭据、SSH 密钥及访问权限。"
            } else if e.contains("signing failed") || e.contains("failed to sign") {
                "签名失败，请确认本机签名工具和密钥可用。"
            } else if e.contains("would be overwritten") || e.contains("already used by worktree") {
                "存在可能被覆盖的本地文件，或目标分支已在其他工作区打开。"
            } else if e.contains("lock") {
                "Git 仓库正忙或分支已变化，请刷新并检查状态。"
            } else if e.contains("rejected") || e.contains("protected branch") {
                "远端拒绝写入，请检查受保护分支、提交规则和权限。"
            } else if e.contains("could not resolve") || e.contains("connect") {
                "远端连接失败，请检查网络和远端配置。"
            } else {
                "Git 未能完成操作，请检查仓库状态、权限和项目钩子。"
            }
            .to_string(),
        )
    }
}
fn drain(mut stream: impl Read + Send + 'static, limit: usize) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut data = Vec::new();
        let _ = stream
            .by_ref()
            .take(limit as u64 + 1)
            .read_to_end(&mut data);
        let _ = std::io::copy(&mut stream, &mut std::io::sink());
        data
    })
}
impl Repository {
    pub fn open(path: &str) -> Result<Self> {
        let mut r = Self {
            dir: root(path)?,
            git_dir: PathBuf::new(),
        };
        r.git_dir = r.run(&["rev-parse", "--absolute-git-dir"])?.into();
        if !r.git_dir.is_absolute()
            || !r.git_dir.is_dir()
            || Path::new(&r.run(&["rev-parse", "--show-toplevel"])?)
                .canonicalize()
                .ok()
                .as_ref()
                != Some(&r.dir)
        {
            return Err("无法验证项目根目录。".into());
        }
        Ok(r)
    }
    pub fn run(&self, args: &[&str]) -> Result<String> {
        self.call(args, None, None)?.checked()
    }
    pub fn index(&self, idx: &Path, args: &[&str], input: Option<Vec<u8>>) -> Result<String> {
        self.call(args, Some(idx), input)?.checked()
    }
    pub fn call(
        &self,
        args: &[&str],
        index: Option<&Path>,
        input: Option<Vec<u8>>,
    ) -> Result<Output> {
        let mut cmd = command(&self.dir);
        // Normal Git hooks, commit signing, credential helpers and transport rules remain enabled.
        cmd.process_group(0)
            .args([
                "--no-optional-locks",
                "--literal-pathspecs",
                "-c",
                "color.ui=false",
            ])
            .env("LC_ALL", "C")
            .env("GIT_MERGE_AUTOEDIT", "no")
            .env("GIT_EDITOR", "false")
            .args(args)
            .stderr(Stdio::piped())
            .stdout(Stdio::piped())
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            });
        if let Some(f) = index {
            cmd.env("GIT_INDEX_FILE", f);
        }
        let mut child = cmd.spawn().map_err(|_| "无法运行系统 Git。")?;
        let stdout = drain(child.stdout.take().ok_or("无法读取 Git 输出")?, LIMIT);
        let stderr = drain(child.stderr.take().ok_or("无法读取 Git 状态")?, 65536);
        if let (Some(data), Some(mut pipe)) = (input, child.stdin.take()) {
            std::thread::spawn(move || {
                let _ = pipe.write_all(&data);
            });
        }
        let seconds = if matches!(
            args.first(),
            Some(&"remote")
                | Some(&"log")
                | Some(&"rev-parse")
                | Some(&"status")
                | Some(&"for-each-ref")
        ) {
            12
        } else {
            90
        };
        let Some(status) = child
            .wait_timeout(Duration::from_secs(seconds))
            .map_err(|_| "无法获取 Git 状态，请先核对结果。")?
        else {
            let _ = Command::new("/bin/kill")
                .args(["-TERM", "--", &format!("-{}", child.id())])
                .stderr(Stdio::null())
                .status();
            let _ = child.kill();
            let _ = child.wait();
            return Err("Git 超时，结果可能已生效。请先检查本地和远端状态，不要重复执行。".into());
        };
        let data = stdout.join().map_err(|_| "无法读取 Git 输出")?;
        if data.len() > LIMIT {
            return Err("输出超过 8 MiB，请缩小操作范围。".into());
        }
        Ok(Output {
            code: status.code().unwrap_or(-1),
            text: String::from_utf8(data)
                .map_err(|_| "存在无法解析的路径或输出，请重新核对仓库。")?,
            err: String::from_utf8_lossy(&stderr.join().unwrap_or_default()).into_owned(),
        })
    }
    // cat-file --batch adds a delimiter even when a blob lacks its final newline.
    pub(super) fn read_blobs(
        &self,
        ids: &[String],
        max: usize,
    ) -> Result<std::vec::IntoIter<String>> {
        const TEXT: &str = "只支持普通 UTF-8 文本，无法安全核对这些文件。";
        if ids.iter().any(|id| !verify_oid(id)) {
            return Err(TEXT.into());
        }
        let input = ids.iter().map(|s| format!("{s}\n")).collect::<String>();
        let output = self
            .call(&["cat-file", "--batch"], None, Some(input.into_bytes()))
            .map_err(|_| TEXT)?
            .checked_raw()?;
        let mut rest = output.as_str();
        let mut data = Vec::with_capacity(ids.len());
        let mut total = 0;
        for id in ids {
            let (header, raw) = rest.split_once('\n').ok_or(TEXT)?;
            let n = header
                .strip_prefix(&format!("{id} blob "))
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or(TEXT)?;
            total += n;
            if n > 1024 * 1024 || total > max {
                return Err("文件内容过大，无法安全核对。".into());
            }
            let text = raw.get(..n).ok_or(TEXT)?;
            if text.contains('\0') {
                return Err(TEXT.into());
            }
            data.push(text.to_owned());
            rest = raw
                .get(n..)
                .and_then(|s| s.strip_prefix('\n'))
                .ok_or(TEXT)?;
        }
        Ok(data.into_iter())
    }
    pub fn branch(&self) -> Result<String> {
        // --short can yield "heads/topic" if a tag called "topic" exists.
        self.run(&["symbolic-ref", "--quiet", "HEAD"])
            .ok()
            .and_then(|name| name.strip_prefix("refs/heads/").map(str::to_owned))
            .ok_or_else(|| "HEAD 未关联本地分支，请先检出分支。".into())
    }
    pub fn head(&self) -> Result<String> {
        let o = self.call(&["rev-parse", "--verify", "--quiet", "HEAD"], None, None)?;
        if o.code == 1 {
            let r = format!("refs/heads/{}", self.branch()?);
            if self
                .call(&["show-ref", "--verify", "--quiet", &r], None, None)?
                .code
                == 1
            {
                return Ok(String::new());
            }
        }
        let s = o.checked()?;
        if !verify_oid(&s) {
            return Err("HEAD 状态异常。".into());
        }
        Ok(s)
    }
    pub fn require_idle(&self) -> Result<()> {
        if [
            "MERGE_HEAD",
            "REVERT_HEAD",
            "CHERRY_PICK_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
            "BISECT_START",
            "index.lock",
        ]
        .iter()
        .any(|x| self.git_dir.join(x).exists())
        {
            return Err("仓库有未完成的 Git 操作或锁，请先处理，再刷新。".into());
        }
        if !self.run(&["ls-files", "--unmerged", "-z"])?.is_empty() {
            return Err("存在未解决的合并冲突。".into());
        }
        Ok(())
    }
    pub fn clean(&self) -> Result<()> {
        if !self
            .run(&[
                "status",
                "--porcelain=v2",
                "-z",
                "--untracked-files=normal",
                "--ignore-submodules=none",
            ])?
            .is_empty()
        {
            return Err(
                "有未提交或未跟踪的文件。请先处理这些文件，工作台不会自动覆盖或暂存。".into(),
            );
        }
        Ok(())
    }
}
