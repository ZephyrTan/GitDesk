//! One macOS pseudo-terminal per tab. Pull one bounded chunk at a time so a
//! verbose build can't enqueue unlimited output in a hidden webview.
use crate::repo::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Write},
    os::unix::{
        io::{AsRawFd, FromRawFd},
        process::CommandExt,
    },
    process::{Child, Command},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

const CLOSED: &str = "该终端已关闭。";
const IO_ERROR: &str = "终端连接中断，请关闭此会话后重试。";
#[derive(Serialize)]
pub struct Frame {
    pub data: String,
    pub exit: Option<String>,
}
struct Session {
    master: File,
    child: Child,
}
pub struct Sessions {
    shell_dir: Option<std::path::PathBuf>,
    next: AtomicU32,
    tabs: Mutex<HashMap<u32, Session>>,
}

fn tty_size(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize {
        ws_col: cols.clamp(2, 600),
        ws_row: rows.clamp(1, 250),
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

fn spawn_pty(mut cmd: Command) -> io::Result<Session> {
    let (mut m, mut s) = (-1, -1);
    let mut size = tty_size(100, 24);
    // SAFETY: openpty fills both owned descriptors on success. FromRawFd takes
    // each exactly once. The child inherits only cloned stdio after exec.
    let (master, slave) = unsafe {
        if libc::openpty(
            &mut m,
            &mut s,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        ) != 0
        {
            return Err(io::Error::last_os_error());
        }
        (File::from_raw_fd(m), File::from_raw_fd(s))
    };
    // SAFETY: both fds remain open until the child has been spawned.
    unsafe {
        if libc::fcntl(m, libc::F_SETFD, libc::FD_CLOEXEC) < 0
            || libc::fcntl(s, libc::F_SETFD, libc::FD_CLOEXEC) < 0
            || libc::fcntl(m, libc::F_SETFL, libc::O_NONBLOCK) < 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    cmd.stdin(slave.try_clone()?)
        .stdout(slave.try_clone()?)
        .stderr(slave);
    // SAFETY: after fork only use system calls, no locks or allocations. Stdin
    // is the slave; make it the controlling tty for job control and Ctrl+C.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(Session {
        master,
        child: cmd.spawn()?,
    })
}
impl Session {
    fn request_stop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(None)) {
            return;
        }
        // Only target this dedicated session's foreground job and its leader.
        let pid = self.child.id() as i32;
        unsafe {
            let fg = libc::tcgetpgrp(self.master.as_raw_fd());
            if fg > 1 && fg != pid && libc::getsid(fg) == pid {
                libc::killpg(fg, libc::SIGKILL);
            }
            libc::killpg(pid, libc::SIGKILL);
        }
        let _ = self.child.kill();
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        // On app exit, release every PTY without blocking the macOS main
        // thread in waitpid. Any pending children are reaped by the OS.
        self.request_stop();
    }
}
#[cfg(test)]
impl Default for Sessions {
    fn default() -> Self {
        Self::new(Some(
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("shell"),
        ))
    }
}
impl Sessions {
    pub fn new(shell_dir: Option<std::path::PathBuf>) -> Self {
        Self {
            shell_dir,
            next: AtomicU32::new(0),
            tabs: Mutex::new(HashMap::new()),
        }
    }
    pub(super) fn spawn(&self, mut cmd: Command) -> Result<u32> {
        super::shell_init(&mut cmd, self.shell_dir.as_deref())?;
        let mut tabs = self.tabs.lock().map_err(|_| IO_ERROR)?;
        if tabs.len() >= 8 {
            return Err("最多同时运行 8 个会话，请先关闭一个。".into());
        }
        let tab =
            spawn_pty(cmd).map_err(|_| "启动终端失败，请检查所选 Node 的可执行权限和项目路径。")?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        tabs.insert(id, tab);
        Ok(id)
    }
    fn fd(&self, id: u32) -> Result<File> {
        self.tabs
            .lock()
            .map_err(|_| IO_ERROR)?
            .get(&id)
            .ok_or(CLOSED)?
            .master
            .try_clone()
            .map_err(|_| IO_ERROR.into())
    }
    pub fn read(&self, id: u32) -> Result<Frame> {
        let mut fd = self.fd(id)?;
        let mut buf = [0u8; 32768];
        let mut p = libc::pollfd {
            fd: fd.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: p is a single valid pollfd and fd is a live private clone.
        let ready = unsafe { libc::poll(&mut p, 1, 1000) };
        if ready < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return Err(IO_ERROR.into());
        }
        if ready > 0 {
            match fd.read(&mut buf) {
                Ok(n) if n > 0 => {
                    return Ok(Frame {
                        data: STANDARD.encode(&buf[..n]),
                        exit: None,
                    })
                }
                Err(e)
                    if !matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) && e.raw_os_error() != Some(libc::EIO) =>
                {
                    return Err(IO_ERROR.into())
                }
                _ => {}
            }
        }
        let mut tabs = self.tabs.lock().map_err(|_| IO_ERROR)?;
        let status = tabs
            .get_mut(&id)
            .ok_or(CLOSED)?
            .child
            .try_wait()
            .map_err(|_| IO_ERROR)?;
        let exit = status.map(|s| {
            tabs.remove(&id);
            s.code()
                .map(|code| format!("已退出 · {code}"))
                .unwrap_or_else(|| "已终止".into())
        });
        Ok(Frame {
            data: String::new(),
            exit,
        })
    }
    pub fn write(&self, id: u32, data: &str) -> Result<()> {
        if data.len() > 65536 {
            return Err("单次输入过长，请分段粘贴。".into());
        }
        let mut fd = self.fd(id)?;
        let mut remaining = data.as_bytes();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while !remaining.is_empty() {
            match fd.write(remaining) {
                Ok(0) => return Err(CLOSED.into()),
                Ok(n) => remaining = &remaining[n..],
                Err(e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        && std::time::Instant::now() < until =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(10))
                }
                Err(_) => return Err("输入未完整送达，请核对终端。".into()),
            }
        }
        Ok(())
    }
    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<()> {
        let fd = self.fd(id)?;
        let size = tty_size(cols, rows);
        // SAFETY: live master and stack-allocated winsize for the duration of ioctl.
        if unsafe { libc::ioctl(fd.as_raw_fd(), libc::TIOCSWINSZ as _, &size) } < 0 {
            return Err(IO_ERROR.into());
        }
        Ok(())
    }
    pub fn close(&self, id: u32) -> Result<()> {
        if let Some(tab) = self.tabs.lock().map_err(|_| IO_ERROR)?.get_mut(&id) {
            tab.request_stop();
        }
        self.wait_for_exit(id, Duration::from_secs(3))
    }
    // Keep the session registered until the child is reaped. A concurrent
    // terminal_read may reap it first. Never wait while holding the map lock.
    fn wait_for_exit(&self, id: u32, timeout: Duration) -> Result<()> {
        let start = Instant::now();
        let mut discard = [0u8; 8192];
        loop {
            {
                let mut tabs = self.tabs.lock().map_err(|_| IO_ERROR)?;
                let Some(tab) = tabs.get_mut(&id) else {
                    return Ok(());
                };
                if tab.child.try_wait().map_err(|_| IO_ERROR)?.is_some() {
                    tabs.remove(&id);
                    return Ok(());
                }
                // macOS can keep the session leader in exit until pending
                // PTY output is consumed. After an explicit close there may
                // no longer be a webview reader. The master is nonblocking.
                // Read one bounded chunk per poll; EAGAIN/EIO are normal.
                let _ = tab.master.read(&mut discard);
            }
            if start.elapsed() >= timeout {
                return Err("原进程尚未退出，请稍后重试。".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    pub fn shutdown(&self) {
        if let Ok(mut tabs) = self.tabs.lock() {
            tabs.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_a_tab_with_unread_output_reaps_the_child_without_a_webview_reader() {
        let sessions = Sessions::default();
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "printf 'pending prompt'; exec /bin/sleep 10"]);
        let id = sessions.spawn(cmd).unwrap();
        let master = sessions.fd(id).unwrap();
        let mut pending = libc::pollfd {
            fd: master.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: poll inspects this one live descriptor without consuming
        // bytes. This reproduces a hidden tab with no active reader.
        assert_eq!(unsafe { libc::poll(&mut pending, 1, 2000) }, 1);
        assert_ne!(pending.revents & libc::POLLIN, 0);
        drop(master);
        sessions.close(id).unwrap();
        assert!(sessions.fd(id).is_err());
    }

    #[test]
    fn timeout_keeps_the_original_session_until_reaped() {
        let sessions = Sessions::default();
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("10");
        let id = sessions.spawn(cmd).unwrap();
        assert!(sessions
            .wait_for_exit(id, Duration::from_millis(30))
            .is_err());
        assert!(sessions.fd(id).is_ok());
        sessions.close(id).unwrap();
        assert!(sessions.fd(id).is_err());
        sessions.close(id).unwrap();
    }
}
