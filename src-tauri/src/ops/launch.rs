use crate::repo::Result;
use std::{process::Command, time::Duration};
use wait_timeout::ChildExt;

// Callers validate the target and construct /usr/bin/open without a shell.
pub(super) fn run(mut cmd: Command, failed: &str, timeout: &str) -> Result<()> {
    let mut child = cmd.spawn().map_err(|_| "无法启动 macOS 打开服务。")?;
    match child.wait_timeout(Duration::from_secs(8)) {
        Ok(Some(status)) if status.success() => Ok(()),
        Ok(Some(_)) => Err(failed.into()),
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            Err(timeout.into())
        }
    }
}
