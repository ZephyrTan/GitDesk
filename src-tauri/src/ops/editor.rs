use super::Access;
use crate::repo::{regular_file, safe_path, Result};
use serde::Deserialize;
use std::process::{Command, Stdio};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Editor {
    Vscode,
    Webstorm,
}

pub(super) fn command(access: &Access, path: &str, file: &str, editor: Editor) -> Result<Command> {
    safe_path(file)?;
    let root = access.open(path)?.dir;
    let target = root.join(file);
    const MISSING: &str = "工作区文件已移除、不可读或为链接，请刷新后再试。";
    if !target.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err(MISSING.into());
    }
    regular_file(&target).map_err(|_| MISSING)?;
    let bundle = match editor {
        Editor::Vscode => "com.microsoft.VSCode",
        Editor::Webstorm => "com.jetbrains.WebStorm",
    };
    // LaunchServices receives a single absolute document path, never a shell command.
    let mut cmd = Command::new("/usr/bin/open");
    cmd.args(["-b", bundle])
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

pub fn launch(access: &Access, path: &str, file: &str, editor: Editor) -> Result<()> {
    super::launch::run(
        command(access, path, file, editor)?,
        "无法打开文件，请确认编辑器已安装，或换一个编辑器。",
        "未收到 macOS 回执，请检查编辑器窗口。",
    )
}
