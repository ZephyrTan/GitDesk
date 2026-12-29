use gitdesk::{
    layout::{valid_panes, Layout, Panes},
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
async fn clone_project(
    jobs: tauri::State<'_, ops::Clones>,
    address: String,
    parent: String,
    name: String,
) -> Result<String> {
    let stop = jobs.start()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        ops::clone_project(&address, &parent, &name, &stop)
    })
    .await;
    jobs.finish();
    result.map_err(|_| "克隆中断，请先检查目标目录。")?
}
#[tauri::command]
fn cancel_clone(jobs: tauri::State<'_, ops::Clones>) {
    jobs.cancel();
}
#[tauri::command]
async fn discover_projects(
    paths: Vec<String>,
    children: bool,
    existing: Vec<String>,
) -> Result<repo::Discovery> {
    tauri::async_runtime::spawn_blocking(move || repo::discover_projects(paths, children, existing))
        .await
        .map_err(|_| "识别仓库中断，请重新选择目录。")?
}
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

#[tauri::command]
async fn git_blocks(app: tauri::AppHandle, request: Request) -> Result<ops::hunks::View> {
    tauri::async_runtime::spawn_blocking(move || ops::hunks::view(&access(&app)?, &request))
        .await
        .map_err(|_| "读取代码块中断")?
}
static GENERATING: Mutex<()> = Mutex::new(());
// Only the last verified report can open a local source snapshot.
static LOCATIONS: Mutex<Option<ops::ai::Locations>> = Mutex::new(None);
#[tauri::command]
async fn git_review_source(
    app: tauri::AppHandle,
    token: String,
    index: usize,
    center: Option<usize>,
) -> Result<ops::ai::SourcePage> {
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = LOCATIONS
            .lock()
            .map_err(|_| "审阅记录暂不可用")?
            .clone()
            .ok_or("请重新审阅后定位")?;
        snapshot.page(&access(&app)?, &token, index, center)
    })
    .await
    .map_err(|_| "代码定位任务中断")?
}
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
        *LOCATIONS.lock().map_err(|_| "审阅记录暂不可用")? = fresh.locations(&request, &message)?;
        Ok(message)
    })
    .await
    .map_err(|_| "生成中断，原内容已保留。")?
}
static PENDING: Mutex<Option<(Request, String)>> = Mutex::new(None);
#[tauri::command]
async fn file_authors(
    app: tauri::AppHandle,
    path: String,
    file: String,
    commits: Vec<String>,
) -> Result<Vec<Option<ops::Revision>>> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::attribution::authors(&access(&app)?, &path, &file, &commits)
    })
    .await
    .map_err(|_| "读取作者中断")?
}
#[tauri::command]
async fn line_authors(
    app: tauri::AppHandle,
    path: String,
    query: ops::attribution::Query,
) -> Result<Vec<ops::attribution::Block>> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::attribution::lines(&access(&app)?, &path, query)
    })
    .await
    .map_err(|_| "读取行记录中断")?
}
#[tauri::command]
async fn open_mr(url: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || ops::open_mr(&url))
        .await
        .map_err(|_| "打开浏览器任务中断")?
}
#[tauri::command]
async fn open_editor(
    app: tauri::AppHandle,
    path: String,
    file: String,
    editor: ops::editor::Editor,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::editor::launch(&access(&app)?, &path, &file, editor)
    })
    .await
    .map_err(|_| "打开编辑器任务中断")?
}
#[tauri::command]
async fn git_compare(
    app: tauri::AppHandle,
    path: String,
    head: String,
    source: String,
    tip: String,
) -> Result<ops::journal::Comparison> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::compare(&access(&app)?, &path, &head, &source, &tip)
    })
    .await
    .map_err(|_| "分支比较中断")?
}
#[tauri::command]
async fn git_history(
    app: tauri::AppHandle,
    path: String,
    query: ops::journal::Query,
) -> Result<ops::journal::Page> {
    tauri::async_runtime::spawn_blocking(move || ops::journal::page(&access(&app)?, &path, &query))
        .await
        .map_err(|_| "读取历史中断")?
}
#[tauri::command]
async fn git_branch_coverage(
    app: tauri::AppHandle,
    path: String,
    head: String,
) -> Result<ops::journal::Coverage> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::coverage(&access(&app)?, &path, &head)
    })
    .await
    .map_err(|_| "读取分支合入情况中断")?
}
#[tauri::command]
async fn git_revision_context(
    app: tauri::AppHandle,
    path: String,
    id: String,
) -> Result<ops::journal::Context> {
    tauri::async_runtime::spawn_blocking(move || ops::journal::context(&access(&app)?, &path, &id))
        .await
        .map_err(|_| "读取提交关联中断")?
}
#[tauri::command]
async fn git_integration(
    app: tauri::AppHandle,
    path: String,
    id: String,
    target: String,
    tip: String,
) -> Result<ops::journal::Integration> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::trace(&access(&app)?, &path, &id, &target, &tip)
    })
    .await
    .map_err(|_| "追溯合入记录中断")?
}
#[tauri::command]
async fn git_merge_history(
    app: tauri::AppHandle,
    path: String,
    id: String,
    parent: String,
    skip: usize,
) -> Result<ops::journal::Introduced> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::introduced(&access(&app)?, &path, &id, &parent, skip)
    })
    .await
    .map_err(|_| "读取合入记录中断")?
}
#[tauri::command]
async fn git_revision(
    app: tauri::AppHandle,
    path: String,
    id: String,
) -> Result<ops::journal::Summary> {
    tauri::async_runtime::spawn_blocking(move || ops::journal::summary(&access(&app)?, &path, &id))
        .await
        .map_err(|_| "读取提交中断")?
}
#[tauri::command]
async fn git_revision_files(
    app: tauri::AppHandle,
    path: String,
    from: String,
    id: String,
) -> Result<Vec<ops::journal::File>> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::files_between(&access(&app)?, &path, &from, &id)
    })
    .await
    .map_err(|_| "比较提交中断")?
}
#[tauri::command]
async fn git_revision_diff(
    app: tauri::AppHandle,
    path: String,
    id: String,
    file: String,
    from: Option<String>,
) -> Result<ops::journal::Pair> {
    tauri::async_runtime::spawn_blocking(move || {
        ops::journal::diff(&access(&app)?, &path, &id, &file, from.as_deref())
    })
    .await
    .map_err(|_| "读取历史差异中断")?
}
#[tauri::command]
async fn git_candidate_diff(app: tauri::AppHandle, request: Request) -> Result<Detail> {
    tauri::async_runtime::spawn_blocking(move || ops::candidate_diff(&access(&app)?, &request))
        .await
        .map_err(|_| "读取提交差异中断")?
}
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
) -> std::result::Result<ops::Receipt, ops::Failure> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = PENDING.try_lock().map_err(|_| "已有 Git 操作进行中")?;
        let (request, expected) = guard.take().ok_or("请先重新预览。")?;
        if token != expected {
            return Err("预览已失效，请重试。".into());
        }
        let result = ops::execute(&access(&app)?, &request, &token, &confirmation)?;
        if let Some(next) = &result.merge {
            if next.plan.blocked.is_empty() {
                let action = ops::Action::Merge {
                    source: next.source.clone(),
                };
                *guard = Some((Request { action, ..request }, next.plan.token.clone()));
            }
        }
        Ok(result)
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
#[derive(Default)]
struct LayoutState {
    data: Layout,
    displayed: Option<[u32; 2]>,
    dirty: bool,
}
fn layout_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(settings(app)?.with_file_name("layout-v1.json"))
}

fn restore_window(window: &tauri::WebviewWindow, data: &Layout) -> Option<[u32; 2]> {
    let monitor = window.current_monitor().ok()??;
    let area = monitor
        .work_area()
        .size
        .to_logical::<u32>(monitor.scale_factor());
    let scale = window.scale_factor().ok()?;
    let inner = window.inner_size().ok()?.to_logical::<u32>(scale);
    let outer = window.outer_size().ok()?.to_logical::<u32>(scale);
    let bounds = [
        area.width
            .saturating_sub(outer.width.saturating_sub(inner.width)),
        area.height
            .saturating_sub(outer.height.saturating_sub(inner.height)),
    ];
    let [w, h] = data.fitted(bounds)?;
    if [inner.width, inner.height] != [w, h] {
        window.set_size(tauri::LogicalSize::new(w, h)).ok()?;
        let _ = window.center();
    }
    Some([w, h])
}

#[tauri::command]
fn load_layout(state: tauri::State<'_, Mutex<LayoutState>>) -> Result<Panes> {
    Ok(state.lock().map_err(|_| "无法读取布局")?.data.panes.clone())
}

fn flush_layout(app: &tauri::AppHandle, state: &mut LayoutState) -> Result<()> {
    if state.dirty {
        state
            .data
            .write(&layout_path(app)?)
            .map_err(|_| "布局未保存，请检查磁盘空间")?;
        state.dirty = false;
    }
    Ok(())
}

#[tauri::command]
fn save_layout(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<LayoutState>>,
    panes: Panes,
) -> Result<()> {
    let mut state = state.lock().map_err(|_| "无法保存布局")?;
    let panes = valid_panes(panes);
    if state.data.panes != panes {
        state.data.panes = panes;
        state.dirty = true;
    }
    flush_layout(&app, &mut state)
}

fn flush_on_exit(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Mutex<LayoutState>>() {
        if let Ok(mut layout) = state.lock() {
            let _ = flush_layout(app, &mut layout);
        }
    }
}

fn main() {
    tauri::Builder::default()
        .manage(ops::Clones::default())
        .setup(|app| {
            let data = layout_path(app.handle())
                .map(|p| Layout::read(&p))
                .unwrap_or_default();
            let displayed = app
                .get_webview_window("main")
                .and_then(|w| restore_window(&w, &data));
            app.manage(Mutex::new(LayoutState {
                data,
                displayed,
                dirty: false,
            }));
            // A missing Resources directory must not abort the entire Tauri
            // setup. Only interactive shells using nvm need this resource.
            let shell_dir = app.path().resource_dir().ok().map(|p| p.join("shell"));
            app.manage(Sessions::new(shell_dir));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let app = window.app_handle();
            // Track logical points in memory. Flush at rest and before teardown.
            if let tauri::WindowEvent::Resized(size) = event {
                let Some(state) = app.try_state::<Mutex<LayoutState>>() else {
                    return;
                };
                let Ok(scale) = window.scale_factor() else {
                    return;
                };
                let size = size.to_logical::<u32>(scale);
                if size.width < 960
                    || size.height < 610
                    || window.is_fullscreen().unwrap_or(true)
                    || window.is_minimized().unwrap_or(true)
                {
                    return;
                }
                let now = Some([size.width, size.height]);
                if let Ok(mut layout) = state.lock() {
                    if layout.displayed != now {
                        layout.displayed = now;
                        layout.data.window = now;
                        layout.dirty = true;
                    }
                };
            }
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. }
                    | tauri::WindowEvent::Focused(false)
                    | tauri::WindowEvent::Destroyed
            ) {
                flush_on_exit(app);
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<ops::Clones>().cancel();
                window.state::<Sessions>().shutdown();
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan,
            clone_project,
            cancel_clone,
            discover_projects,
            detail,
            load,
            save,
            load_layout,
            save_layout,
            copy_notes,
            file_authors,
            line_authors,
            open_editor,
            open_mr,
            git_info,
            git_compare,
            git_history,
            git_branch_coverage,
            git_revision_context,
            git_merge_history,
            git_integration,
            git_revision,
            git_revision_files,
            git_revision_diff,
            git_candidate_diff,
            git_ai_configure,
            git_conflict_feedback,
            git_blocks,
            git_ai_preview,
            git_ai_generate,
            git_review_source,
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
                flush_on_exit(app);
                app.state::<ops::Clones>().cancel();
                app.state::<Sessions>().shutdown();
            }
        });
}
