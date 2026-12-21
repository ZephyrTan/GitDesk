import { notify as say } from './toast'
import { present, ToastHost } from './ToastHost'
import { ProjectStatus } from './ProjectStatus'
import { BasePicker } from './BranchPicker'
import { createRoot } from 'react-dom/client'
import { useEffect, useEffectEvent, useRef, useState, useMemo, type ReactNode } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardCheck,
  Copy,
  FolderGit2,
  FolderPlus,
  Pin,
  GitBranch,
  GitPullRequest,
  GitCommitHorizontal,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  AlertCircle,
  ShieldCheck,
  Keyboard,
  FlaskConical,
  Square,
  ChevronUp,
  Clock3,
} from 'lucide-react'
import { demo } from './demo'
import { fileTree } from './tree'
import { FileTree, indent } from './FileTree'
import { Viewer } from './viewer'
import {
  items,
  name,
  initial,
  projectRows,
  togglePin,
  assess,
  matches,
  exportNotes,
  labels,
  type Review,
  type Memory,
  type Editor,
  type Detail,
  type Source,
  type Item,
  type Note,
} from './model'
import './styles.css'
import { copyFeedback } from './clipboard'
import { ProjectDock } from './ProjectDock'
import type { ToolRequest } from './projectTools'
import { RepoMenu, menuTrigger, type MenuTarget } from './RepoMenu'
import type { GitEntry } from './git'
import { loadPaneSizes, ResizeHandle, savePaneSizes } from './ResizeHandle'
import { GitPanel, type CommitDraft } from './GitPanel'

const desktop = isTauri()
const snapshots = new Map<string, string>()
let saving = Promise.resolve()
function remember(key: string, text: string) {
  snapshots.delete(key)
  snapshots.set(key, text)
  let n = 0
  for (const [k, s] of Array.from(snapshots.entries()).reverse()) {
    n += s.length * 2
    if (n > 16 * 1024 * 1024) snapshots.delete(k)
  }
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = modal.current!
    const dismissDialog = present(d)
    d.querySelector('textarea')?.focus()
    return dismissDialog
  }, [])
  return (
    <dialog
      ref={modal}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button title="关闭" className="icon" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  )
}
function App() {
  const [tool, setTool] = useState<ToolRequest>()
  const running = useRef(new Map<number, string>())
  const [entry, setEntry] = useState<GitEntry>()
  const [context, setContext] = useState<MenuTarget>()
  const commitDrafts = useRef(new Map<string, CommitDraft>())
  const [fromCommit, setFromCommit] = useState('')
  const [memory, setMemory] = useState<Memory>(initial)
  const [loaded, setLoaded] = useState(false),
    [failure, setFailure] = useState(''),
    [saveError, setSaveError] = useState('')
  const [real, setReal] = useState<Review[]>([]),
    [round, setRound] = useState(0)
  const [selection, setSelection] = useState(''),
    [mode, setMode] = useState('auto')
  const [focusNote, setFocusNote] = useState<Note>()
  const [refreshDetail, retry] = useState(0)
  const [split, setSplit] = useState(true),
    [checking, setChecking] = useState(false)
  const [filter, setFilter] = useState('all'),
    [query, setQuery] = useState('')
  const [fold, setFold] = useState(() => new Set<string>())
  const [popup, setPopup] = useState(''),
    [draft, setDraft] = useState(''),
    [where, setWhere] = useState(''),
    [target, setTarget] = useState<Item>()
  const [result, setResult] = useState<{ id: string; detail?: Detail; error?: string }>({ id: '' })
  const [stamp, setStamp] = useState('')
  const busy = useRef(false),
    seq = useRef(0),
    search = useRef<HTMLInputElement>(null),
    list = useRef<HTMLElement>(null)
  const live = useRef(memory)
  live.current = memory
  const { sources, marks, notes: records } = memory
  const notes = useMemo(() => records.filter((n) => !n.resolved), [records])
  const sample = !sources.length
  const example = useMemo(() => demo(round), [round])
  const reviews = sample ? example.reviews : real
  const all = useMemo(() => items(reviews, marks), [reviews, marks])
  const groups = useMemo(() => {
    const byRepo = new Map<Review, Item[]>()
    for (const entry of all) {
      if (!matches(entry, filter, query)) continue
      const list = byRepo.get(entry.repo)
      if (list) list.push(entry)
      else byRepo.set(entry.repo, [entry])
    }
    return reviews.map((repo) =>
      fileTree(
        byRepo.get(repo) || [],
        (x) => x.file.path,
        (x) => x.complete,
      ),
    )
  }, [all, reviews, filter, query])
  const projects = useMemo(
    () => projectRows(reviews, sources, memory.pinned),
    [reviews, sources, memory.pinned],
  )
  const toolProjects = useMemo(
    () =>
      projects.map(({ repo, source }) => ({
        root: repo.root,
        source: source.root,
        unavailable: !!repo.error,
      })),
    [projects],
  )
  const visible = useMemo(() => projects.flatMap(({ index }) => groups[index].files), [groups, projects])
  const cur = visible.find((x) => x.key === selection) || visible[0]
  const idx = visible.indexOf(cur)
  const file = cur?.file
  const key = cur?.key
  const snapshotKey = JSON.stringify([key, file?.old, file?.oldMode, file?.mode])
  const previous = cur?.changed && !cur.approved ? snapshots.get(snapshotKey) : undefined
  const auto = mode === 'auto' || selection !== key
  const view =
    (mode === 'stage' || (auto && cur?.approved && !cur?.indexOk)) && file?.staged
      ? 'stage'
      : (auto || mode === 'since') && previous !== undefined
        ? 'since'
        : 'work'
  const detailId = JSON.stringify([key, file?.version, file?.stageVersion, file?.issue, view === 'stage'])
  const detail = result.id === detailId ? result.detail : undefined
  const err = result.id === detailId ? result.error || '' : ''
  const gate = useMemo(() => assess(all, reviews, notes), [all, reviews, notes])
  const pendingByRepo = useMemo(() => {
    const counts = new Map<Review, number>()
    for (const x of gate.pending) counts.set(x.repo, (counts.get(x.repo) ?? 0) + 1)
    return counts
  }, [gate.pending])
  const done = all.length - gate.pending.length
  const reviewed = view === 'stage' ? cur?.indexOk : cur?.approved
  const notesHere = notes.filter((n) => n.key === key)
  const allFolded = projects.length > 0 && projects.every(({ repo }) => fold.has(repo.root))
  const FoldIcon = allFolded ? ChevronsUpDown : ChevronsDownUp
  const filters = [
    ['all', '全部', all.length],
    ['pending', '待审', gate.pending.length],
    ['changed', '复审', all.filter((x) => x.changed).length],
    ['new', '未跟踪', all.filter((x) => x.file.kind === 'U').length],
  ] as const
  function update(next: Memory, confirmation?: string) {
    live.current = next
    setMemory(next)
    if (!next.sources.length && !memory.sources.length) return
    if (desktop) {
      const data = JSON.stringify(next)
      saving = saving
        .then(() => invoke<void>('save', { data }))
        .then(() => {
          setSaveError('')
          if (confirmation) say(confirmation, 'success')
        })
        .catch((e) => {
          setSaveError(String(e))
          say('设置或审阅记录未保存，请检查本机存储空间', 'error')
        })
    }
  }
  async function refresh(src = live.current.sources, manual = false, announce = false) {
    if (busy.current && !manual) return
    const request = ++seq.current
    busy.current = true
    setChecking(true)
    const results: Review[] = []
    for (let i = 0; i < src.length; i += 3) {
      const chunk = await Promise.all(
        src.slice(i, i + 3).map(async (s) => {
          try {
            return await invoke<Review>('scan', { path: s.root, base: s.base })
          } catch (e) {
            return { ...s, error: String(e), refs: [], branch: '', files: [] } as Review
          }
        }),
      )
      if (request !== seq.current) return
      results.push(...chunk)
    }
    const now = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    setStamp(now)
    setReal(results)
    if (announce) {
      const errors = results.filter((r) => r.error).length
      if (errors) say(errors + ' 个仓库刷新失败，请检查项目状态', 'error')
      else
        say(
          results.length ? '已刷新 ' + results.length + ' 个仓库' : '暂无本地仓库可刷新',
          results.length ? 'success' : 'info',
        )
    }
    setChecking(false)
    busy.current = false
    if (manual && request === seq.current) retry((r) => r + 1)
  }
  useEffect(() => {
    let canceled = false
    async function boot() {
      try {
        const [raw] = desktop
          ? await Promise.all([invoke<string>('load'), loadPaneSizes((text) => say(text, 'warning'))])
          : ['']
        const m: Memory = raw ? JSON.parse(raw) : initial()
        if (!Array.isArray(m.sources) || !Array.isArray(m.notes) || !m.marks)
          throw Error('审阅记录无法解析，已暂停写入')
        if (canceled) return
        setMemory(m)
        live.current = m
        setLoaded(true)
        await refresh(m.sources)
      } catch (e) {
        setFailure(String(e))
      }
    }
    boot()
    return () => {
      canceled = true
    }
  }, [])
  useEffect(() => {
    if (!desktop || !loaded) return
    let timer = 0
    const resize = () => {
      clearTimeout(timer)
      timer = window.setTimeout(savePaneSizes, 300)
    }
    window.addEventListener('resize', resize)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', resize)
    }
  }, [loaded])
  useEffect(() => {
    if (!loaded || sample || popup) return
    const tick = () => {
      if (!document.hidden && document.hasFocus()) refresh()
    }
    const timer = setInterval(tick, 10000)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [loaded, sample, popup, sources])
  const onDrop = useEffectEvent((paths: string[]) => add(paths))
  useEffect(() => {
    if (!desktop || !loaded || popup) return
    const subscription = getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === 'drop') onDrop(e.payload.paths)
    })
    return () => {
      subscription.then((u) => u())
    }
  }, [loaded, popup])
  useEffect(() => {
    if (!cur || file.issue) {
      setResult({ id: '' })
      return
    }
    let ignore = false
    ;(async () => {
      try {
        const data = sample
          ? example.content.get(file.version)
          : await invoke<Detail>('detail', { path: cur.repo.root, file, staged: view === 'stage' })
        if (!ignore) setResult({ id: detailId, detail: data })
      } catch (e) {
        if (!ignore) setResult({ id: detailId, error: String(e) })
      }
    })()
    return () => {
      ignore = true
    }
  }, [detailId, sample, refreshDetail])
  useEffect(() => {
    if (cur && selection !== key) {
      setSelection(key)
      setMode('auto')
    }
    document.querySelector('.file.selected')?.scrollIntoView({ block: 'nearest' })
  }, [key, view])
  function changeSources(next: Source[]) {
    const roots = next.map((s) => s.root)
    if (Array.from(running.current.values()).some((root) => !roots.includes(root))) {
      close()
      say('请先关闭该项目正在运行的终端和脚本', 'warning')
      return
    }
    if (tool && !roots.includes(tool.source) && !running.current.size) setTool(undefined)
    const nextMemory =
      sample || !next.length
        ? initial()
        : {
            ...memory,
            pinned: memory.pinned?.filter((root) => roots.includes(root)),
            notes: records.filter((n) => roots.includes(n.root)),
            marks: Object.fromEntries(
              Object.entries(marks).filter(([k]) =>
                roots.some((root) => k.startsWith('[' + JSON.stringify(root) + ',')),
              ),
            ),
          }
    const delta = next.length - memory.sources.length
    update(
      { ...nextMemory, sources: next, commitAi: memory.commitAi },
      delta > 0 ? '已添加 ' + delta + ' 个仓库' : delta < 0 ? '已从列表移出仓库' : '对比基准已更新',
    )
    setFold(new Set())
    setFilter('all')
    setQuery('')
    setSelection('')
    setMode('auto')
    setPopup('')
    snapshots.clear()
    setFromCommit('')
    commitDrafts.current.clear()
    setReal([])
    refresh(next, true)
  }
  async function add(paths?: string[]) {
    if (!desktop) {
      say('请在 Mac 上打开 GitDesk.app 选择本地仓库')
      return
    }
    try {
      const selected =
        paths ?? (await open({ directory: true, multiple: true, title: '选择项目根目录（可多选）' }))
      if (!selected?.length) return
      const next = [...live.current.sources]
      for (const root of new Set(selected)) {
        if (!next.some((s) => s.root === root)) next.push({ root, base: '' })
      }
      if (next.length === live.current.sources.length) {
        say('仓库已在列表中', 'warning')
        return
      }
      changeSources(next)
    } catch (e) {
      say(String(e), 'error')
    }
  }
  function jump(x: Item, stage = false, clear = false) {
    if (!x) return
    if (clear) {
      setQuery('')
      setFilter('all')
    }
    setSelection(x.key)
    setMode(stage ? 'stage' : 'auto')
    setFocusNote(undefined)
    setPopup('')
    setFold((prev) => {
      if (!prev.has(x.repo.root)) return prev
      const next = new Set(prev)
      next.delete(x.repo.root)
      return next
    })
  }
  function step(delta: number) {
    if (visible.length) jump(visible[(idx + visible.length + delta) % visible.length])
  }
  function accept(back = false) {
    if (!cur || popup || !detail || file.issue || !document.querySelector('.diff[data-ready="true"]')) {
      say('请先查看完整差异', 'warning')
      return
    }
    const stage = view === 'stage',
      nextMarks = { ...marks }
    if (reviewed) {
      delete nextMarks[key + (stage ? '#' : '')]
      if (!stage && detail.identical) delete nextMarks[key + '#']
      update({ ...memory, marks: nextMarks })
      say('已撤销审阅标记', 'success')
      return
    }
    if (!stage) {
      nextMarks[key] = file.version
      if (detail.bytes || detail.localOnly) snapshots.delete(snapshotKey)
      else remember(snapshotKey, detail.after)
    }
    if (stage || detail.identical) nextMarks[key + '#'] = file.stageVersion
    update({ ...memory, marks: nextMarks })
    if (!stage && file.staged && !detail.identical && !cur.indexOk) {
      setMode('stage')
      say('暂存内容与工作区不同，已切到本次暂存')
      return
    }
    if (stage && !cur.approved) {
      setMode('work')
      say('暂存已核对，请继续看全部差异')
      return
    }
    if (back) {
      openGit(true)
      return
    }
    const next = [...visible.slice(idx + 1), ...visible.slice(0, idx)].find(
      (x) => !x.complete && !x.file.issue,
    )
    if (next) jump(next)
    else
      say(gate.pending.length === 1 ? '文件已全部审阅，提交前请再检查' : '当前筛选内没有其他可预览的待审文件')
  }
  function annotate(at: string) {
    if (!cur) return
    setTarget(cur)
    setWhere((view === 'stage' ? '暂存区' : view === 'since' ? '上次审阅后' : '全部差异') + ' · ' + at)
    setDraft('')
    setPopup('newNote')
  }
  function saveNote() {
    if (!target || !draft.trim()) return
    const note: Note = {
      version: where.startsWith('暂存区') ? target.file.stageVersion : target.file.version,
      id: crypto.randomUUID(),
      root: target.repo.root,
      path: target.file.path,
      branch: target.repo.branch,
      key: target.key,
      body: draft.trim(),
      location: where,
    }
    update({ ...memory, notes: [...records, note] })
    setPopup('')
    say('已添加批注，可在「反馈给 AI」中复制', 'success')
  }
  function locate(n: Note) {
    const x = all.find((a) => a.key === n.key)
    if (!x) {
      close()
      say('对应文件已不在当前比较范围', 'warning')
      return
    }
    const staged = n.location.startsWith('暂存区')
    jump(x, staged, true)
    setMode(staged ? 'stage' : n.location.startsWith('上次审阅后') ? 'since' : 'work')
    setFocusNote({ ...n })
    if (n.version !== (staged ? x.file.stageVersion : x.file.version))
      say('代码版本已变，标记的是原行号，请重新核对', 'warning')
  }
  const editor: Editor = memory.editor === 'webstorm' ? 'webstorm' : 'vscode'
  const editorLock = useRef(false)
  const [opening, setOpening] = useState(false)
  const unavailable =
    sample || !desktop
      ? '请先添加本地仓库'
      : cur?.file.kind === 'D'
        ? '工作区文件已删除'
        : !cur || !['100644', '100755'].includes(cur.file.mode)
          ? '仅支持工作区中的普通文件'
          : ''
  async function openEditor() {
    if (popup || context || editorLock.current || !cur) return
    if (unavailable) return say(unavailable, 'warning')
    editorLock.current = true
    setOpening(true)
    try {
      await saving
      await invoke('open_editor', { path: cur.repo.root, file: cur.file.path, editor })
    } catch (e) {
      say(String(e), 'error')
    } finally {
      editorLock.current = false
      setOpening(false)
    }
  }
  async function copy() {
    try {
      await copyFeedback(exportNotes(notes), '已复制反馈，可以粘贴给 AI')
      setPopup('')
    } catch {
      close()
    }
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (popup || !loaded) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key === 'f') {
        e.preventDefault()
        search.current?.focus()
        return
      }
      if ((e.target as Element)?.matches('input,textarea,select')) return
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        if (
          e.defaultPrevented ||
          e.isComposing ||
          (e.target as HTMLElement)?.closest('[contenteditable],.xterm,.dock-work,.dock-header')
        )
          return
        e.preventDefault()
        if (!e.repeat) void openEditor()
      } else if (mod && e.key === 'k') {
        e.preventDefault()
        openGit()
      } else if (mod && e.key === 'Enter') {
        e.preventDefault()
        accept()
      } else if (mod && !e.shiftKey && e.key === 'o') {
        e.preventDefault()
        add()
      } else if (mod && e.key === 'r') {
        e.preventDefault()
        refresh(sources, true, true)
      } else if (!mod && (e.key === 'j' || e.key === 'k')) step(e.key === 'j' ? 1 : -1)
      else if (!mod && e.key === 'c') annotate('文件')
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  function menu(target: MenuTarget) {
    if (target.item && target.item.key !== key) jump(target.item)
    setContext(target)
    setPopup('context')
  }
  function pinProject(project: (typeof projects)[number]) {
    const next = live.current
    update({ ...next, pinned: togglePin(next.pinned, project.source.root) })
    close()
    if (!project.pinned) list.current?.scrollTo({ top: 0 })
    say((project.pinned ? '已取消置顶 · ' : '已置顶 · ') + name(project.repo.root), 'success')
  }
  function openEntry(initial: GitEntry) {
    setEntry(initial)
    setContext(undefined)
    setFromCommit('')
    setPopup('git')
    // The branch picker reads only the selected repository. After switching,
    // GitPanel syncs the reviews and comparison base through the normal flow.
    if (initial.mode !== 'branches') refresh(sources, true)
  }
  function openGit(resume = false) {
    if (!resume) setEntry(undefined)
    setFromCommit('')
    setPopup('git')
    refresh(sources, true)
  }
  function close() {
    setContext(undefined)
    setPopup('')
  }
  const menuProject = context && projects.find((p) => p.repo.root === context.repo.root)
  if (failure || !loaded) return <div className="center">{failure || '正在打开 GitDesk…'}</div>
  return (
    <div className="shell">
      <div className="topbar">
        <div className="brand">
          <span className="logo">
            <GitPullRequest size={20} />
          </span>
          GitDesk
          <button
            className="git-entry"
            title="提交、推送、合并和历史 ⌘K"
            onClick={() => openGit()}
            disabled={!reviews.length}
          >
            <GitCommitHorizontal size={16} /> Git 操作
          </button>
        </div>
        <div className="topActions">
          <div className="progress">
            <span>审阅进度</span>
            <progress value={done} max={all.length || 1} />
            <b>
              {done} / {all.length}
            </b>
          </div>
          <span className="grow" />
          <button className="icon" title="快捷键与帮助" onClick={() => setPopup('help')}>
            <Keyboard size={18} />
          </button>
          <button
            className="icon"
            title="刷新 ⌘R"
            onClick={() => {
              refresh(sources, true, true)
            }}
          >
            <RefreshCw size={16} className={checking ? 'spin' : ''} />
          </button>
          <button className="outline" onClick={() => setPopup('notes')}>
            <MessageSquare size={16} />
            反馈给 AI {notes.length > 0 && <b>{notes.length}</b>}
          </button>
          <button
            className="outline"
            onClick={() => {
              setPopup('check')
              refresh(sources, true)
            }}
          >
            <ClipboardCheck size={16} />
            提交前检查
          </button>
        </div>
      </div>
      {saveError && (
        <div role="alert" className="warning">
          {saveError}
        </div>
      )}
      <div className="body">
        <aside>
          <div className="asideTop">
            <div className="title">
              <h2>变更文件</h2>
              <button className="add" onClick={() => add()}>
                <FolderPlus size={16} />
                添加仓库
              </button>
            </div>
            <label className="search">
              <Search size={15} />
              <input
                ref={search}
                placeholder="搜索文件或路径"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button className="icon" title="清空" onClick={() => setQuery('')}>
                  <X size={14} />
                </button>
              ) : (
                <kbd>⌘ F</kbd>
              )}
            </label>
            <div className="filters">
              <label className="filter-choice">
                <select aria-label="筛选变更文件" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  {filters.map(([k, label, n]) => (
                    <option key={k} value={k}>
                      {label} {n}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </label>
              <button
                disabled={!projects.length}
                title={allFolded ? '展开所有项目' : '收起所有项目'}
                onClick={() => setFold(new Set(allFolded ? [] : projects.map(({ repo }) => repo.root)))}
              >
                <FoldIcon size={15} />
                {allFolded ? '全部展开' : '全部收起'}
              </button>
            </div>
          </div>
          <nav ref={list}>
            {projects.map((project) => {
              const { repo, source, index, pinned } = project
              const collapsed = fold.has(repo.root),
                group = groups[index]
              const pending = pendingByRepo.get(repo) ?? 0
              const pinLabel = pinned ? '取消置顶' : '置顶项目'
              return (
                <section key={source.root}>
                  <div className="repo">
                    <button
                      className={
                        popup === 'context' && context?.repo.root === repo.root && !context?.item
                          ? 'repoName menu-active'
                          : 'repoName'
                      }
                      {...menuTrigger(repo, menu)}
                      title={repo.root}
                      aria-expanded={!collapsed}
                      onClick={() => {
                        const next = new Set(fold)
                        if (collapsed) next.delete(repo.root)
                        else next.add(repo.root)
                        setFold(next)
                      }}
                    >
                      {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      <FolderGit2 size={16} />
                      <strong>{name(repo.root)}</strong>
                      <span className="grow" />
                      <span>{pending} 待审</span>
                    </button>
                    <button
                      className="icon pin-project"
                      title={pinLabel}
                      aria-label={pinLabel + ' · ' + name(repo.root)}
                      aria-pressed={pinned}
                      onClick={() => pinProject(project)}
                    >
                      <Pin size={14} fill={pinned ? 'currentColor' : 'none'} />
                    </button>
                    {!sample && (
                      <button
                        className="icon remove"
                        title="移出工作台"
                        onClick={() => setPopup('remove:' + source.root)}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  {!repo.error && !sample && <ProjectStatus repo={repo} />}
                  {!collapsed && (
                    <>
                      <div className="base">
                        <button
                          className="current-branch"
                          title={repo.error ? '仓库未连接' : '切换分支 · ' + repo.branch}
                          aria-label={'切换分支 · ' + name(repo.root) + ' · ' + repo.branch}
                          aria-haspopup="dialog"
                          disabled={!!repo.error || !repo.branch}
                          onClick={() => openEntry({ path: repo.root, mode: 'branches' })}
                        >
                          <GitBranch size={12} />
                          <span>{repo.branch || '未连接'}</span>
                          <ChevronDown size={11} />
                        </button>
                        <span>对比</span>
                        {sample ? (
                          <b>{repo.base}</b>
                        ) : (
                          <BasePicker
                            value={source.base}
                            base={repo.base}
                            refs={repo.refs}
                            onChange={(base) => {
                              if (base !== source.base)
                                changeSources(
                                  sources.map((s) => (s.root === source.root ? { ...s, base } : s)),
                                )
                            }}
                          />
                        )}
                      </div>
                      {repo.error ? (
                        <div className="warning">{repo.error}</div>
                      ) : group.files.length === 0 ? (
                        <div className="noItems">{repo.files.length ? '没有匹配的文件' : '没有改动'}</div>
                      ) : (
                        <FileTree
                          key={JSON.stringify([repo.root, filter, query])}
                          tree={group}
                          limit={120}
                          active={cur?.repo === repo ? file.path : undefined}
                          count={(dir) => {
                            const pending = dir.end - dir.start - dir.ready
                            return pending ? pending + ' 待审' : dir.ready + ' 已审'
                          }}
                          renderFile={(x, depth) => {
                            const f = x.file
                            return (
                              <button
                                key={x.key}
                                {...menuTrigger(repo, menu, x)}
                                className={'file tree-leaf ' + (key === x.key ? 'selected' : '')}
                                style={{ paddingLeft: indent(depth) + 4 }}
                                title={f.path + ' · ' + labels[f.kind] + (f.staged ? ' · 已暂存' : '')}
                                onClick={() => jump(x)}
                              >
                                {f.issue ? (
                                  <AlertCircle className="amber" size={16} />
                                ) : x.complete ? (
                                  <CheckCircle2 className="green" size={16} />
                                ) : x.changed ? (
                                  <RotateCcw className="amber" size={16} />
                                ) : (
                                  <Square size={15} className="check" />
                                )}
                                <span className="fileText">
                                  <strong>{name(f.path)}</strong>
                                  <small>
                                    {[f.staged && '暂存', f.committed && '分支'].filter(Boolean).join(' · ')}
                                  </small>
                                </span>
                                {x.changed && <small className="amber">复审</small>}
                                {notes.some((n) => n.key === x.key) && <MessageSquare size={13} />}
                                <span className={'kind ' + f.kind}>{f.kind === 'U' ? '未跟踪' : f.kind}</span>
                              </button>
                            )
                          }}
                        />
                      )}
                    </>
                  )}
                  {popup === 'remove:' + source.root && (
                    <Modal title="移出仓库" close={close}>
                      <article>仅移除 {name(repo.root)} 在本软件里的记录和批注，磁盘文件保持原样。</article>
                      <footer>
                        <button onClick={close}>取消</button>
                        <button
                          className="outline"
                          onClick={() => changeSources(sources.filter((s) => s.root !== source.root))}
                        >
                          移出
                        </button>
                      </footer>
                    </Modal>
                  )}
                </section>
              )
            })}
          </nav>
          <div className="asideBottom">
            {sample ? (
              <>
                <span>试一试复审</span>
                <button
                  title="修改 checkout.ts 的免运费门槛"
                  onClick={() => {
                    setRound(round + 1)
                    setFilter('all')
                    setQuery('')
                    jump(all[0])
                    say('示例中的 checkout.ts 已被改写')
                  }}
                >
                  <FlaskConical size={15} />
                  模拟 AI 再改
                </button>
              </>
            ) : (
              <>
                <Clock3 size={14} />
                {checking ? '正在刷新…' : '上次刷新 ' + stamp}
                <span className="grow" />
                {sources.length} 个仓库
              </>
            )}
          </div>
          <ResizeHandle pane="files" />
        </aside>
        <main>
          {sample && (
            <div className="instruction">
              <FlaskConical size={15} />
              <b>示例仓库</b>审阅后点左下角「模拟 AI 再改」，或拖入自己的项目。
              <span className="grow" />
              <button onClick={() => add()}>
                选择仓库 <ArrowRight size={14} />
              </button>
            </div>
          )}
          {cur ? (
            <>
              {fromCommit === key && (
                <div className="git-return">
                  <GitCommitHorizontal size={16} />
                  补充审阅
                  <span className="grow" />
                  <button onClick={() => openGit(true)}>返回提交</button>
                  {!reviewed && (
                    <button disabled={!detail || !!file.issue || !!err} onClick={() => accept(true)}>
                      {view === 'work' && file.staged && !detail?.identical && !cur.indexOk
                        ? '审阅并核对暂存'
                        : '审阅并返回提交'}{' '}
                      <ArrowRight size={14} />
                    </button>
                  )}
                </div>
              )}
              <Viewer
                key={key}
                focusNote={focusNote?.key === key ? focusNote : undefined}
                item={cur}
                launcher={
                  sample
                    ? undefined
                    : {
                        editor,
                        opening,
                        unavailable,
                        openEditor,
                        select: (next) => update({ ...live.current, editor: next }),
                      }
                }
                mode={view === 'since' && detail?.bytes ? 'work' : view}
                setMode={setMode}
                detail={detail}
                err={err}
                previous={detail?.bytes ? undefined : previous}
                note={annotate}
                split={split}
                setSplit={setSplit}
              />
              {notesHere.length > 0 && (
                <button className="notePreview" onClick={() => setPopup('notes')}>
                  <MessageSquare size={15} />
                  {notesHere.length} 条批注<span>{notesHere.at(-1)?.body}</span>
                  <ChevronUp size={15} />
                </button>
              )}
              <div className="bottom">
                <button className="icon" title="上一个 K" onClick={() => step(-1)}>
                  <ChevronLeft size={18} />
                </button>
                <span>
                  {idx + 1} / {visible.length}
                </span>
                <button className="icon" title="下一个 J" onClick={() => step(1)}>
                  <ChevronRight size={18} />
                </button>
                <span className="divider" />
                <button className="lineHelp" onClick={() => setPopup('help')}>
                  {detail?.bytes ? '可添加文件批注' : '点行号可批注'}
                </button>
                <span className="grow" />
                <button className="outline" onClick={() => annotate('文件')}>
                  <MessageSquarePlus size={16} />
                  添加批注
                </button>
                <button
                  className={reviewed ? 'outline' : 'primary'}
                  disabled={!detail || !!err || !!file.issue}
                  onClick={() => accept()}
                >
                  {reviewed ? (
                    <>
                      <RotateCcw size={15} />
                      撤销已审阅
                    </>
                  ) : (
                    <>
                      <Check size={17} />
                      {view === 'stage' ? '确认暂存内容' : '已审阅并下一个'}
                      <kbd>⌘ ↵</kbd>
                    </>
                  )}
                </button>
              </div>
            </>
          ) : (
            <div className="center">
              <ShieldCheck size={38} />
              <h2>
                {checking
                  ? '正在读取改动…'
                  : gate.errors.length
                    ? '有仓库未能读取'
                    : filter === 'pending' && !gate.pending.length && !query
                      ? '待审列表已清空'
                      : all.length
                        ? '没有匹配的文件'
                        : '当前没有改动'}
              </h2>
              <button
                className="outline"
                onClick={() => {
                  setQuery('')
                  setFilter('all')
                  refresh(sources, true)
                }}
              >
                刷新并显示全部
              </button>
            </div>
          )}
        </main>
      </div>
      {tool && (
        <ProjectDock
          request={tool}
          projects={toolProjects}
          switchProject={setTool}
          sources={sources}
          running={running.current}
          saved={() => saving}
          dismiss={() => setTool(undefined)}
          setNode={(root, node) => {
            const m = live.current
            update(
              {
                ...m,
                sources: m.sources.map((s) => (s.root === root ? { ...s, node: node || undefined } : s)),
              },
              'Node 版本已更新，新会话生效',
            )
          }}
        />
      )}
      {popup === 'help' && (
        <Modal title="怎样审阅 AI 的改动" close={close}>
          <article className="help">
            <b>1　添加仓库</b>
            <p>
              把一个或多个项目根目录拖到窗口里。仓库名下可以切换比较基准，选 HEAD
              只看未提交内容。不会联网拉取分支。
            </p>
            <b>2　逐个看改动</b>
            <p>
              U 是未跟踪，A 新增，M 修改，D 删除。点行号写批注，点「反馈给 AI」复制。⌘ ↵ 标记已审，J / K
              切换文件，⌘ F 搜索。⌘ ⇧ O 用所选编辑器打开工作区文件，暂存视图也会打开磁盘版本。
            </p>
            <b>3　复审和提交</b>
            <p>
              窗口在前台时每 10 秒刷新，也可以按 ⌘
              R。内容变了会回到待审。本次打开期间，已审文件可保留最近的文本供复审，最多约 16
              MiB。重启后看完整差异。
            </p>
            <p>
              请暂停 AI 写入。点击「提交前检查 → 去提交」或按 ⌘
              K，按目录或文件勾选，审阅可选，预览并确认。提交后可以单独推送。合并时请先切换到目标分支，再选来源。
            </p>
          </article>
        </Modal>
      )}
      {popup === 'newNote' && target && (
        <Modal title="添加审阅批注" close={close}>
          <article>
            <p className="hint">
              {target.file.path} · {where}
            </p>
            <textarea
              autoFocus
              placeholder="写下问题，或希望 AI 如何修改…"
              maxLength={4000}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.metaKey && e.key === 'Enter') saveNote()
              }}
            />
          </article>
          <footer>
            <button onClick={close}>取消</button>
            <button onClick={saveNote} disabled={!draft.trim()} className="primary">
              保存批注
            </button>
          </footer>
        </Modal>
      )}
      {popup === 'notes' && (
        <Modal title={'反馈给 AI · ' + notes.length} close={close}>
          <article>
            {!records.length ? (
              <p>点代码行号或「添加批注」，就能把多份文件的问题整理到这里。</p>
            ) : (
              records.map((n) => (
                <div className={'note ' + (n.resolved ? 'resolved' : '')} key={n.id}>
                  <div className="grow">
                    <button className="link" onClick={() => locate(n)}>
                      {name(n.root)} / {n.path}
                    </button>
                    <small>
                      {n.branch} · {n.location}
                      {n.resolved ? ' · 已解决' : ''}
                    </small>
                    <p>{n.body}</p>
                  </div>
                  <button
                    className="resolve"
                    onClick={() =>
                      update({
                        ...memory,
                        notes: records.map((r) => (r.id === n.id ? { ...r, resolved: !r.resolved } : r)),
                      })
                    }
                  >
                    {n.resolved ? '重新打开' : '标为解决'}
                  </button>
                  <button
                    title="移除批注"
                    className="icon"
                    onClick={() => update({ ...memory, notes: records.filter((a) => a.id !== n.id) })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))
            )}
          </article>
          <footer>
            <span className="hint">只复制未解决的批注和位置</span>
            <button className="primary" disabled={!notes.length} onClick={copy}>
              <Copy size={16} />
              复制反馈
            </button>
          </footer>
        </Modal>
      )}
      {popup === 'context' && context && (
        <RepoMenu
          target={context}
          close={close}
          open={openEntry}
          pinned={menuProject?.pinned}
          onPin={menuProject && !context.item ? () => pinProject(menuProject) : undefined}
          onTool={
            menuProject && !sample && !context.item && !context.repo.error
              ? (action) => {
                  setTool({ root: context.repo.root, source: menuProject.source.root, action })
                  close()
                }
              : undefined
          }
        />
      )}
      {popup === 'git' && (
        <GitPanel
          drafts={commitDrafts.current}
          commitAi={memory.commitAi}
          setCommitAi={(commitAi) => update({ ...live.current, commitAi }, '模型设置已保存')}
          reviews={reviews}
          all={all}
          notes={notes}
          sample={sample}
          entry={entry}
          initialPath={entry?.path || cur?.repo.root || reviews[0]?.root || ''}
          saved={() => saving}
          saveError={saveError}
          close={close}
          review={(x, scope) => {
            setEntry({ mode: 'commit', path: x.repo.root, file: scope })
            setFromCommit(x.key)
            jump(x, x.file.staged && x.approved && !x.indexOk, true)
          }}
          refresh={() => refresh(sources, true)}
        />
      )}
      {popup === 'check' && (
        <Modal title={sample ? '提交前检查 · 示例' : '提交前检查'} close={close}>
          <article>
            {checking ? (
              <p>正在重新读取仓库…</p>
            ) : (
              <>
                <h3>
                  {gate.errors.length
                    ? '部分仓库未读取，无法完整检查'
                    : !gate.staged.length
                      ? '没有暂存文件，可直接勾选工作区改动'
                      : gate.clear
                        ? '当前暂存内容已核对'
                        : '仍有项目需要确认'}
                </h3>
                <p className="hint">
                  检查时点 {stamp}　已暂存 {gate.staged.length} 个，暂存待审 {gate.unchecked.length}{' '}
                  个，未跟踪 {all.filter((x) => x.file.kind === 'U').length} 个。
                </p>
                {gate.errors.map((r) => (
                  <p className="warning" key={r.root}>
                    {name(r.root)} · {r.error}
                  </p>
                ))}
                {gate.sensitive.map((r) => (
                  <p className="warning" key={r.root}>
                    {name(r.root)} 位于 {r.branch}，请确认提交分支。
                  </p>
                ))}
                {!!notes.length && <p>剩余 {notes.length} 条批注，请确认是否已处理。</p>}
                {all
                  .filter((x) => !x.complete || x.file.unstaged || x.file.staged)
                  .map((x) => (
                    <button
                      className="audit"
                      key={x.key}
                      onClick={() => jump(x, x.file.staged && !x.indexOk, true)}
                    >
                      <span>
                        {name(x.repo.root)} / {x.file.path}
                      </span>
                      <b>
                        {[
                          x.file.issue
                            ? x.file.kind === '!'
                              ? '冲突'
                              : '无法读取'
                            : !x.approved
                              ? '待审'
                              : '',
                          x.file.staged ? (x.indexOk ? '暂存已审' : '暂存待审') : '',
                          x.file.kind === 'U' ? '未跟踪' : x.file.unstaged ? '有未暂存改动' : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </b>
                    </button>
                  ))}
              </>
            )}
          </article>
          <footer>
            <span className="hint">审阅进度供参考，可以直接勾选提交。</span>
            <button className="primary" onClick={close}>
              返回审阅
            </button>
            <button className="primary" disabled={checking || !reviews.length} onClick={() => openGit()}>
              去提交 <ArrowRight size={15} />
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <>
    <ToastHost />
    <App />
  </>,
)
