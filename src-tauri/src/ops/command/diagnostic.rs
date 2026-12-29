// Only return fixed descriptions, never fragments of stderr, stdout or argv.
fn reason(e: &str) -> &'static str {
    let has = |items: &[&str]| items.iter().any(|s| e.contains(s));
    if has(&[
        "command not found",
        "not found",
        "no such file",
        "not recognized",
        "cannot find module",
    ]) {
        if has(&["npx:", "npx ", "'npx'", "\"npx\""]) {
            return "找不到 npx。请在「Node 版本」选择带 npm 和 npx 的版本。";
        }
        if has(&[
            "node:",
            "'node'",
            "\"node\"",
            "node: no",
            "env: node",
            "node command",
        ]) {
            return "找不到 Node。请在「Node 版本」选择已安装的 nvm 版本。";
        }
        if has(&[
            "pnpm:",
            "npm:",
            "yarn:",
            "lint-staged",
            "commitlint",
            "eslint",
        ]) {
            return "项目钩子缺少包管理器或检查工具，请核对项目依赖和 Node 版本。";
        }
    }
    if has(&[
        "ebadengine",
        "unsupported engine",
        "incompatible with this module",
        "requires node.js",
        "requires a minimum node",
    ]) {
        "Node 版本不兼容，请按项目要求切换「Node 版本」。"
    } else if has(&["type-empty", "subject-empty", "type-enum"]) {
        "Commitlint 拒绝了提交标题。请使用项目允许的类型和摘要，例如 fix: 修复登录跳转。"
    } else if has(&["header-max-length", "body-max-line-length"]) {
        "Commitlint 检测到提交说明过长，请缩短标题或拆分正文。"
    } else if has(&[
        "commitlint",
        "commit-msg script failed",
        "subject-case",
        "subject-full-stop",
        "body-leading-blank",
    ]) {
        "提交说明检查未通过，请核对 commit-msg 钩子和项目 Commitlint 规则。"
    } else if e.contains("error ts")
        && e.split("error ts")
            .skip(1)
            .any(|v| v.starts_with(|c: char| c.is_ascii_digit()))
    {
        "TypeScript 检查未通过，请核对报错位置和类型定义。"
    } else if e.contains("eslint") {
        "ESLint 检查未通过，请检查本次提交的代码和项目 ESLint 配置。"
    } else if e.contains("lint-staged") {
        "lint-staged 检查失败，请核对暂存改动和项目检查任务。"
    } else if has(&["pre-commit script failed", "pre-commit hook failed"]) {
        "pre-commit 钩子执行失败，请检查项目提交前任务。"
    } else if has(&["pre-push script failed", "pre-push hook failed"]) {
        "pre-push 钩子执行失败，请检查项目推送前任务。"
    } else if has(&["non-fast-forward", "fetch first"]) {
        "远端已有新提交。请获取远端分支，合并后再推送。"
    } else if has(&["identity unknown", "email address", "user.email"]) {
        "本机缺少 Git 提交身份，请先配置 user.name 和 user.email。"
    } else if has(&[
        "authentication",
        "permission denied (publickey",
        "username",
        "http basic: access denied",
        "error: 401",
    ]) {
        "Git 认证失败，请检查钥匙串凭据或 SSH 密钥。"
    } else if has(&["signing failed", "failed to sign"]) {
        "签名失败，请确认签名工具和密钥可用。"
    } else if has(&["would be overwritten", "already used by worktree"]) {
        "存在可能被覆盖的本地文件，或目标分支已在其他工作区打开。"
    } else if has(&[
        "index.lock",
        "cannot lock ref",
        "unable to lock",
        "another git process",
    ]) {
        "Git 仓库正忙或分支已变化，请刷新并检查状态。"
    } else if has(&[
        "protected branch",
        "not allowed to push",
        "error: 403",
        "remote rejected",
        "pre-receive hook declined",
    ]) {
        "远端拒绝写入，请检查受保护分支、提交规则和推送权限。"
    } else if has(&[
        "permission denied",
        "operation not permitted",
        "read-only file system",
    ]) {
        "文件或命令访问被拒绝，请检查本机仓库和钩子的读写、执行权限。"
    } else if has(&["could not resolve", "connect", "timed out"]) {
        "远端连接失败，请检查网络和远端配置。"
    } else if has(&["husky", "hook failed"]) {
        "项目钩子执行失败，请检查脚本及其依赖。"
    } else {
        "未识别具体原因，请核对仓库状态和项目钩子。"
    }
}

pub(super) fn describe(
    command: Option<&str>,
    code: i32,
    stderr: &[u8],
    node: Option<&std::path::Path>,
) -> String {
    if command == Some("clone") {
        let error = String::from_utf8_lossy(stderr).to_ascii_lowercase();
        let detail = if error.contains("host key verification failed") {
            "SSH 主机身份未通过验证，请先核实主机指纹。"
        } else if error.contains("not found")
            || error.contains("403")
            || error.contains("does not exist")
        {
            "请检查仓库地址和读取权限。"
        } else if error.contains("no space left") {
            "目标磁盘空间不足。"
        } else if error.contains("certificate") {
            "HTTPS 证书验证失败，请核对服务器地址与证书。"
        } else if error.contains("could not read from remote") {
            "无法读取远端，请检查 SSH 密钥及仓库访问权限。"
        } else {
            match reason(&error) {
                s if s.starts_with("Git 认证") || s.starts_with("远端连接") => s,
                _ => "请检查仓库地址、访问权限及网络连接。",
            }
        };
        return format!("Git 克隆失败（退出码 {code}）。{detail}");
    }
    let step = match command {
        Some("commit") => "提交",
        Some("push") => "推送",
        Some("ls-remote") => "核对远端",
        Some("merge") => "合并",
        Some("cherry-pick") => "挑选提交",
        Some("switch") => "切换分支",
        Some("fetch") => "获取远端",
        Some("update-index" | "write-tree" | "read-tree" | "add") => "准备暂存区",
        _ => "操作",
    };
    let version = node
        .and_then(|p| p.file_name()?.to_str())
        .filter(|v| v.starts_with('v') && v[1..].bytes().all(|b| b.is_ascii_digit() || b == b'.'))
        .map(|v| format!(" · Node {v}"))
        .unwrap_or_default();
    let detail = reason(&String::from_utf8_lossy(stderr).to_ascii_lowercase());
    format!("Git {step}失败（退出码 {code}{version}）。{detail}")
}

#[test]
fn diagnostics_are_specific_and_do_not_echo_untrusted_output() {
    for (s,label) in [
        ("pre-commit: line 1: npx: command not found\nhusky - pre-commit script failed (code 127)","找不到 npx"),
        ("env: node: No such file or directory","找不到 Node"),
        ("eslint --fix failed\nhusky - pre-commit script failed","ESLint"),
        ("[type-empty]\n[subject-empty]","Commitlint"),
        ("husky - commit-msg script failed","commit-msg"),
        ("husky - pre-push script failed","pre-push"),
        ("Permission denied (publickey)","认证"),
        ("index.lock: File exists","正忙"),
        ("remote: protected branch","远端拒绝"),
        ("cannot create file: permission denied","本机"),
        ("unknown","未识别"),
    ] {
        let msg=describe(Some("commit"),1,format!("{s}\n/demo/private confidential-fixture").as_bytes(),None);
        assert!(msg.contains(label) && !msg.contains("private") && !msg.contains("fixture"));
    }
}
