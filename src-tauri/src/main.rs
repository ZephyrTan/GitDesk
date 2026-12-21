use gitdesk::{
    ops::{
        self,
        terminal::{self, Launch, Sessions},
        Access, Request,
    },
    repo,
};
use repo::{Change, Detail, Result, Review};
use std::sync::Mutex;
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::PathBuf,
    process::{Command, Stdio},
};
use tauri::Manager;
#[tauri::command]
async fn scan(path: String, base: String) -> Result<Review> {
    tauri::async_runtime::spawn_blocking(move || repo::scan(&path, &base))
        .await
        .map_err(|_| "读取任务中断")?
}
#[tauri::command]
async fn detail(path: String, file: Change, staged: bool, offset: Option<u64>) -> Result<Detail> {
    tauri::async_runtime::spawn_blocking(move || {
        repo::detail_page(&path, &file, staged, offset.unwrap_or(0))
    })
    .await
    .map_err(|_| "读取任务中断")?
}
fn settings(app: &tauri::AppHandle) -> Result<PathBuf> {
    let p = app.path().app_data_dir().map_err(|_| "无法定位用户目录")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&p)
        .map_err(|_| "无法创建私有目录")?;
    Ok(p.join("review-v1.json"))
}
#[tauri::command]
fn load(app: tauri::AppHandle) -> Result<String> {
    match fs::read_to_string(settings(&app)?) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        _ => Err("无法读取审阅记录，已禁用保存以保护旧数据".into()),
    }
}
#[tauri::command]
fn save(app: tauri::AppHandle, data: String) -> Result<()> {
    if data.len() > 16 * 1024 * 1024 {
        return Err("审阅记录过大或格式异常".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&data).map_err(|_| "审阅记录格式异常。")?;
    if let Some(value) = parsed.get("commitAi") {
        let model: ops::ai::CommitModel =
            serde_json::from_value(value.clone()).map_err(|_| "提交模型设置无效。")?;
        model.validate()?;
    }
    let p = settings(&app)?;
    let tmp = p.with_extension(format!("{}.new", std::process::id()));
    let mut f = fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .custom_flags(0x20000000)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| "无法写入审阅进度")?;
    f.write_all(data.as_bytes())
        .and_then(|_| f.sync_data())
        .and_then(|_| fs::rename(tmp, p))
        .map_err(|_| "审阅进度未保存，请检查磁盘空间".into())
}
#[tauri::command]
fn copy_notes(text: String) -> Result<()> {
    let mut child = Command::new("/usr/bin/pbcopy")
        .env("LC_CTYPE", "UTF-8")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| "剪贴板不可用")?;
    child
        .stdin
        .take()
        .ok_or("剪贴板不可用")?
        .write_all(text.as_bytes())
        .map_err(|_| "复制失败")?;
    if !child.wait().is_ok_and(|s| s.success()) {
        return Err("复制失败".into());
    }
    Ok(())
}
fn access(app: &tauri::AppHandle) -> Result<Access> {
    Access::load(&load(app.clone())?)
}
#[tauri::command]
async fn git_ai_configure(
    endpoint: String,
    model: String,
    key: String,
) -> Result<ops::ai::CommitModel> {
    tauri::async_runtime::spawn_blocking(move || ops::provider::configure(&endpoint, &model, &key))
        .await
        .map_err(|_| "无法保存模型设置。")?
}

#[tauri::command]
async fn git_conflict_feedback(
    app: tauri::AppHandle,
    request: Request,
    original: String,
    scope: ops::feedback::Scope,
) -> Result<ops::feedback::Feedback> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::feedback::preview(&access(&app)?, &request, &original, &scope)
    })
    .await
    .map_err(|_| "生成冲突反馈中断，请重新打开预览。")?
}

static GENERATING: Mutex<()> = Mutex::new(());
#[tauri::command]
async fn git_ai_preview(app: tauri::AppHandle, request: Request) -> Result<ops::ai::Input> {
    tauri::async_runtime::spawn_blocking(move || ops::ai::input(&access(&app)?, &request))
        .await
        .map_err(|_| "无法获取预览内容。")?
}
#[tauri::command]
async fn git_ai_generate(app: tauri::AppHandle, request: Request, token: String) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = GENERATING
            .try_lock()
            .map_err(|_| "已有 AI 生成任务，请稍后重试。")?;
        let message = ops::ai::generate(&access(&app)?, &request, &token)?;
        let fresh = ops::ai::input(&access(&app)?, &request)?;
        if fresh.token != token {
            return Err("生成期间仓库或模型配置有变化，请刷新并重新生成。".into());
        }
        Ok(message)
    })
    .await
    .map_err(|_| "生成中断，原内容已保留。")?
}
static PENDING: Mutex<Option<(Request, String)>> = Mutex::new(None);
#[tauri::command]
async fn git_info(app: tauri::AppHandle, path: String, source: String) -> Result<ops::Info> {
    tauri::async_runtime::spawn_blocking(move || ops::info(&access(&app)?, &path, &source))
        .await
        .map_err(|_| "读取分支中断")?
}
#[tauri::command]
async fn git_preview(app: tauri::AppHandle, request: Request) -> Result<ops::Preview> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = PENDING.try_lock().map_err(|_| "已有 Git 操作进行中")?;
        *guard = None;
        let plan = ops::preview(&access(&app)?, &request)?;
        if plan.blocked.is_empty() {
            *guard = Some((request, plan.token.clone()));
        }
        Ok(plan)
    })
    .await
    .map_err(|_| "预览中断")?
}
#[tauri::command]
async fn git_execute(
    app: tauri::AppHandle,
    token: String,
    confirmation: String,
) -> Result<ops::Receipt> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = PENDING.try_lock().map_err(|_| "已有 Git 操作进行中")?;
        let (request, expected) = guard.take().ok_or("请先重新预览。")?;
        if token != expected {
            return Err("预览已失效，请重试。".into());
        }
        ops::execute(&access(&app)?, &request, &token, &confirmation)
    })
    .await
    .map_err(|_| "Git 操作中断，请检查当前状态")?
}
#[tauri::command]
async fn project_tools(app: tauri::AppHandle, path: String) -> Result<terminal::Tools> {
    tauri::async_runtime::spawn_blocking(move || terminal::tools(&access(&app)?, &path))
        .await
        .map_err(|_| "读取项目工具中断")?
}
#[tauri::command]
async fn terminal_start(app: tauri::AppHandle, request: Launch) -> Result<u32> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Sessions>().start(&access(&app)?, &request)
    })
    .await
    .map_err(|_| "启动终端中断")?
}
#[tauri::command]
async fn terminal_read(app: tauri::AppHandle, id: u32) -> Result<terminal::Frame> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Sessions>().read(id))
        .await
        .map_err(|_| "终端读取中断")?
}
#[tauri::command]
async fn terminal_write(app: tauri::AppHandle, id: u32, data: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Sessions>().write(id, &data))
        .await
        .map_err(|_| "终端输入中断")?
}
#[tauri::command]
fn terminal_resize(tabs: tauri::State<'_, Sessions>, id: u32, cols: u16, rows: u16) -> Result<()> {
    tabs.resize(id, cols, rows)
}
#[tauri::command]
async fn terminal_close(app: tauri::AppHandle, id: u32) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Sessions>().close(id))
        .await
        .map_err(|_| "终端关闭中断")?
}
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(Sessions::new(app.path().resource_dir()?.join("shell")));
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Sessions>().shutdown();
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan,
            detail,
            load,
            save,
            copy_notes,
            git_info,
            git_ai_configure,
            git_conflict_feedback,
            git_ai_preview,
            git_ai_generate,
            git_preview,
            git_execute,
            project_tools,
            terminal_start,
            terminal_read,
            terminal_write,
            terminal_resize,
            terminal_close
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 GitDesk")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                app.state::<Sessions>().shutdown();
            }
        });
}
