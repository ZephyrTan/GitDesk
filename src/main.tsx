import { notify as say } from './toast'
import { Modal } from './Modal'
import { Precheck, ReviewNotes } from './ReviewDialogs'
import { Rollback } from './RollbackDialog'
import { ToastHost } from './ToastHost'
import { ParkedImport } from './ParkedImport'
import { CloneProject } from './CloneProject'
import { ParkedProjects } from './ParkedProjects'
import {
  appendParked,
  appendClone,
  splitProjects,
  type Discovery,
  moveProject,
  projectMatch,
  workingNotes,
  scanProjects,
  type ParkedProject,
} from './projects'
import { ProjectStatus } from './ProjectStatus'
import { BasePicker } from './BranchPicker'
import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useMemo } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open } from '@tauri-apps/plugin-dialog'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardCheck,
  Download,
  FolderGit2,
  FolderPlus,
  Ellipsis,
  Pin,
  List,
  ListTree,
  GitBranch,
  GitCommitHorizontal,
  MessageSquare,
  MessageSquarePlus,
  RotateCcw,
  Search,
  X,
  AlertCircle,
  ShieldCheck,
  FlaskConical,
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
import './git.css'
import { copyFeedback } from './clipboard'
import { ProjectDock } from './ProjectDock'
import type { ToolRequest } from './projectTools'
import { RepoMenu, menuTrigger, type MenuTarget } from './RepoMenu'
import { candidateId, type GitEntry } from './git'
import { loadPaneSizes, ResizeHandle, savePaneSizes } from './ResizeHandle'
import type { CommitDraft } from './GitPanel'
import { QuickOpen } from './QuickOpen'
import { WorkspaceBar } from './WorkspaceBar'
import { usePanePreference } from './ThemePicker'
import { FileGlyph } from './FileGlyph'
import { entryFor, type Command, type PaletteMode, type Selection } from './workbench'
import './workspace.css'

const GitPanel = lazy(() => import('./GitPanel').then((module) => ({ default: module.GitPanel })))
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
function App() {
  const [hidden, hide] = useState(false)
  const [scopeRoot, scopeTo] = useState('')
  const [flat, setFlat] = usePanePreference('flat', false)
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('files')
  const [tool, setTool] = useState<ToolRequest>()
  const running = useRef(new Map<number, string>())
  const [entry, setEntry] = useState<GitEntry>()
  const [context, setContext] = useState<MenuTarget>()
  const rollbackScope = useMemo(
    () =>
      context?.folder
        ? { folder: context.folder }
        : context?.item
          ? { file: context.item.file.path }
          : undefined,
    [context],
  )
  const commitDrafts = useRef(new Map<string, CommitDraft>())
  const [fromCommit, setFromCommit] = useState('')
  const [memory, setMemory] = useState<Memory>(initial)
  const [loaded, setLoaded] = useState(false),
    [failure, setFailure] = useState(''),
    [saveError, setSaveError] = useState('')
  const [real, setReal] = useState(() => new Map<string, Review>()),
    [round, setRound] = useState(0)
  const [selection, setSelection] = useState(''),
    [mode, setMode] = useState('auto')
  const [focusNote, setFocusNote] = useState<Note>()
  const [refreshDetail, retry] = useState(0)
  const [split, setSplit] = usePanePreference('split', true),
    [checking, setChecking] = useState(false)
  const [filter, setFilter] = useState('all'),
    [query, setQuery] = useState('')
  const [fold, setFold] = useState(() => new Set<string>())
  const [revealFile, requestReveal] = useState(0)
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
  const { sources, marks, notes: storedNotes } = memory
  const sample = !sources.length
  const example = useMemo(() => demo(round), [round])
  const configured = useMemo(
    () => (sample ? example.reviews.map(({ root }) => ({ root, base: '' })) : sources),
    [sample, example, sources],
  )
  const { working, paused } = useMemo(
    () => splitProjects(configured, memory.parked),
    [configured, memory.parked],
  )
  const reports = useMemo(
    () => (sample ? new Map(example.reviews.map((r) => [r.root, r])) : real),
    [sample, example, real],
  )
  const active = useMemo(() => working.filter((s) => reports.has(s.root)), [working, reports])
  const reviews = useMemo(() => active.map((s) => reports.get(s.root)!), [active, reports])
  const records = useMemo(() => workingNotes(storedNotes, paused, reviews), [storedNotes, paused, reviews])
  const notes = useMemo(() => records.filter((n) => !n.resolved), [records])
  const needle = query.trim().toLowerCase()
  const hits = useMemo(
    () => new Set(needle ? reviews.filter((repo, i) => projectMatch(active[i], repo.root, needle)) : []),
    [needle, reviews, active],
  )
  const all = useMemo(() => items(reviews, marks), [reviews, marks])
  const groups = useMemo(() => {
    const byRepo = new Map<Review, Item[]>()
    for (const entry of all) {
      if (!matches(entry, filter, hits.has(entry.repo) ? '' : needle)) continue
      const list = byRepo.get(entry.repo)
      if (list) list.push(entry)
      else byRepo.set(entry.repo, [entry])
    }
    return reviews.map((repo) =>
      fileTree(
        byRepo.get(repo) || [],
        (x) => x.file.path,
        (x) => x.complete,
        flat,
      ),
    )
  }, [all, reviews, filter, hits, needle, flat])
  const projects = useMemo(
    () => projectRows(reviews, active, memory.pinned),
    [reviews, active, memory.pinned],
  )
  const toolProjects = useMemo(
    () => [
      ...projects.map(({ repo, source }) => ({
        root: repo.root,
        source: source.root,
        unavailable: !!repo.error,
      })),
      ...paused.map(({ source, root }) => ({ source: source.root, root })),
    ],
    [projects, paused],
  )
  const scope = projects.find((p) => p.repo.root === scopeRoot)?.repo
  const shown = useMemo(
    () =>
      projects.filter(
        ({ repo, index }) =>
          (!scope || repo === scope) && (!needle || hits.has(repo) || groups[index].files.length),
      ),
    [projects, groups, hits, needle, scope],
  )
  const visible = useMemo(() => shown.flatMap(({ index }) => groups[index].files), [groups, shown])
  const cur = visible.find((x) => x.key === selection) || visible[0]
  const current = cur?.repo ?? scope ?? shown[0]?.repo
  const currentProject = projects.find((p) => p.repo === current)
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
  const annotatedKeys = useMemo(() => new Set(notes.map((n) => n.key)), [notes])
  const filtered = useMemo(() => (scope ? all.filter((i) => i.repo === scope) : all), [scope, all])
  const hasFilter = !!needle || filter !== 'all'
  const scopeErrors = scope ? (scope.error ? 1 : 0) : gate.errors.length
  const pendingInScope = useMemo(
    () => (scope ? gate.pending.filter((x) => x.repo === scope) : gate.pending),
    [gate.pending, scope],
  )
  const noPending = filter === 'pending' && !needle && !pendingInScope.length
  const noRecheck = filter === 'changed' && !needle && !visible.length
  const emptyQueue = !scopeErrors && (noPending || noRecheck)
  const nextPending = pendingInScope.find((x) => !x.file.issue) ?? pendingInScope[0]
  const allFolded = shown.length > 0 && shown.every(({ repo }) => fold.has(repo.root))
  const FoldIcon = allFolded ? ChevronsUpDown : ChevronsDownUp
  const filters = [
    ['all', '全部', filtered.length],
    ['pending', '待审', pendingInScope.length],
    ['changed', '复审', filtered.filter((x) => x.changed).length],
    ['new', '未跟踪', filtered.filter((x) => x.file.kind === 'U').length],
  ] as const
  function update(next: Memory, confirmation?: string, revertOnFailure?: Memory) {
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
          if (revertOnFailure && live.current === next) {
            live.current = revertOnFailure
            setMemory(revertOnFailure)
          }
          setSaveError(String(e))
          say('设置或审阅记录未保存，请检查本机存储空间', 'error')
        })
    }
  }
  async function refresh(src = live.current.sources, manual = false, announce = false, restored?: Source) {
    if (busy.current && !manual) return
    const request = ++seq.current
    busy.current = true
    setChecking(true)
    const partial =
      restored && !src.some((s) => s !== restored && !live.current.parked?.[s.root] && !real.has(s.root))
    const results = await scanProjects(
      partial ? [restored] : src,
      () => request === seq.current,
      () => live.current.parked,
      async (s) => {
        try {
          return await invoke<Review>('scan', { path: s.root, base: s.base })
        } catch (e) {
          return { ...s, error: String(e), refs: [], branch: '', files: [] } as Review
        }
      },
    )
    if (!results || request !== seq.current) return
    const now = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    setStamp(now)
    setReal((prev) => (partial ? new Map([...prev, ...results]) : results))
    if (announce) {
      const errors = [...results.values()].filter((r) => r.error).length
      if (errors) say(errors + ' 个仓库刷新失败，请检查项目状态', 'error')
      else
        say(
          results.size ? '已刷新 ' + results.size + ' 个仓库' : '暂无本地仓库可刷新',
          results.size ? 'success' : 'info',
        )
    }
    setChecking(false)
    busy.current = false
    if (manual && request === seq.current && (announce || !!err)) retry((r) => r + 1)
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
    if (!loaded || sample || popup || !working.length) return
    const tick = () => {
      if (!document.hidden && document.hasFocus()) refresh()
    }
    const timer = setInterval(tick, 10000)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [loaded, sample, popup, sources, working.length])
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
  const reveal = useRef('')
  const [restoredRoot, setRestoredRoot] = useState('')
  useEffect(() => {
    if (!restoredRoot) return
    const timer = window.setTimeout(() => setRestoredRoot(''), 1600)
    return () => window.clearTimeout(timer)
  }, [restoredRoot])
  useEffect(() => {
    if (!reveal.current) return
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-source]') ?? []).find(
      (el) => el.dataset.source === reveal.current,
    )
    if (row) {
      setRestoredRoot(reveal.current)
      reveal.current = ''
      row.querySelector<HTMLButtonElement>('.repoName')?.focus({ preventScroll: true })
      row.querySelector('.repoName')?.scrollIntoView({ block: 'start' })
    }
  }, [shown])
  function changeSources(next: Source[]) {
    const roots = next.map((s) => s.root)
    if (Array.from(running.current.values()).some((root) => !roots.includes(root))) {
      close()
      say('请先关闭该项目正在运行的终端和脚本', 'warning')
      return
    }
    if (tool && !roots.includes(tool.source) && !running.current.size) setTool(undefined)
    const retained = new Set(roots)
    for (const root of roots) retained.add(real.get(root)?.root ?? memory.parked?.[root] ?? root)
    const nextMemory =
      sample || !next.length
        ? initial()
        : {
            ...memory,
            pinned: memory.pinned?.filter((root) => roots.includes(root)),
            branchFavorites: Object.fromEntries(
              Object.entries(memory.branchFavorites ?? {}).filter(([root]) => retained.has(root)),
            ),
            parked: Object.fromEntries(
              Object.entries(memory.parked ?? {}).filter(([root]) => roots.includes(root)),
            ),
            notes: storedNotes.filter((n) => retained.has(n.root)),
            marks: Object.fromEntries(
              Object.entries(marks).filter(([k]) =>
                [...retained].some((root) => k.startsWith('[' + JSON.stringify(root) + ',')),
              ),
            ),
          }
    const delta = next.length - memory.sources.length
    update(
      { ...nextMemory, sources: next, commitAi: memory.commitAi, editor: memory.editor },
      delta > 0 ? '已添加 ' + delta + ' 个仓库' : delta < 0 ? '已从列表移出仓库' : '对比基准已更新',
    )
    scopeTo('')
    setFold(new Set())
    setFilter('all')
    setQuery('')
    setSelection('')
    setMode('auto')
    setPopup('')
    snapshots.clear()
    setFromCommit('')
    for (const key of commitDrafts.current.keys()) {
      const [root] = JSON.parse(key)
      if (!retained.has(root)) commitDrafts.current.delete(key)
    }
    setReal(new Map())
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
      if (x.repo !== scope) scopeTo('')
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
  useLayoutEffect(() => {
    if (!revealFile) return
    function focusRow() {
      if (document.querySelector('dialog[open]')) return false
      const row = list.current?.querySelector<HTMLButtonElement>('.file.selected')
      if (row && !row.closest('[inert]')) {
        row.focus({ preventScroll: true })
        return true
      }
      document.querySelector('main')?.focus({ preventScroll: true })
      return false
    }
    // A palette choice may unfold a folder or move the virtual window.
    if (focusRow()) return
    const frame = requestAnimationFrame(focusRow)
    return () => cancelAnimationFrame(frame)
  }, [revealFile])
  function focusSelection() {
    requestReveal((id) => id + 1)
  }
  function step(delta: number) {
    if (visible.length) jump(visible[(idx + visible.length + delta) % visible.length])
  }
  function accept() {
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
    if (fromCommit === key) {
      openGit(true)
      return
    }
    const next = [...visible.slice(idx + 1), ...visible.slice(0, idx)].find(
      (x) => !x.complete && !x.file.issue,
    )
    if (next) {
      jump(next)
      if (document.activeElement?.matches('.tree-leaf')) focusSelection()
    } else if (needle || !['pending', 'changed'].includes(filter))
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
    update({ ...memory, notes: [...storedNotes, note] })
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
      /* The copy helper shows the reason. Leave the notes available for a retry. */
    }
  }
  function palette(mode: PaletteMode) {
    setPaletteMode(mode)
    setPopup('quick')
  }
  function available(command: Command) {
    if (['help', 'add', 'clone', 'refresh', 'notes', 'sidebar'].includes(command)) return true
    if (command === 'check') return !!working.length
    if (command === 'fileHistory') return !!cur
    if (['terminal', 'scripts', 'node'].includes(command) && sample) return false
    return !!current && !current.error
  }
  function choose(result: Selection) {
    close()
    if ('item' in result) {
      jump(result.item, false, true)
      focusSelection()
    } else if ('command' in result) run(result.command)
    else {
      scopeTo(result.root)
      setFilter('all')
      setQuery('')
      hide(false)
      const first = all.find((x) => x.repo.root === result.root)
      if (first) {
        jump(first)
        focusSelection()
      } else if (result.root) setSelection('')
      if (result.root)
        setFold((old) => {
          const next = new Set(old)
          next.delete(result.root)
          return next
        })
    }
  }
  function run(command: Command) {
    if (!available(command)) return say('请先选择可用的仓库或文件', 'warning')
    switch (command) {
      case 'help':
      case 'notes':
        setPopup(command)
        return
      case 'sidebar':
        hide((v) => !v)
        return
      case 'check':
        setPopup('check')
        void refresh(sources, true)
        return
      case 'add':
        void add()
        return
      case 'clone':
        if (desktop) setPopup('clone')
        else say('请在 Mac 上打开 GitDesk.app 克隆仓库')
        return
      case 'refresh':
        if (!busy.current) void refresh(sources, true, true)
        return
      case 'scripts':
      case 'node':
      case 'terminal':
        if (currentProject)
          setTool({ root: currentProject.repo.root, source: currentProject.source.root, action: command })
        return
      default:
        if (current) openEntry(entryFor(current.root, command, cur?.file.path))
    }
  }
  const keys = useEffectEvent((e: KeyboardEvent) => {
    if (popup || !loaded || document.querySelector('dialog[open]') || e.defaultPrevented || e.isComposing)
      return
    const el = e.target as HTMLElement
    if (el?.closest('[contenteditable],.xterm,.dock-work,.dock-header')) return
    const mod = e.metaKey || e.ctrlKey
    const key = e.key.toLowerCase()
    if (mod && !e.altKey && !e.shiftKey && key === 'f') {
      e.preventDefault()
      hide(false)
      requestAnimationFrame(() => {
        search.current?.focus()
        search.current?.select()
      })
      return
    }
    if (e.altKey) return
    if (mod && key === 'p') {
      e.preventDefault()
      if (!e.repeat) palette(e.shiftKey ? 'commands' : 'files')
      return
    }
    if (el?.matches('input,textarea,select') && !(e.metaKey && ['l', 'k', 'b', 'r', 'o'].includes(key)))
      return
    if (!mod && el?.matches('.tree-leaf') && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      step(e.key === 'ArrowUp' ? -1 : 1)
      focusSelection()
      return
    }
    if (mod) {
      const command = e.shiftKey
        ? key === 'k'
          ? 'push'
          : undefined
        : ({ k: 'commit', o: 'add', r: 'refresh', l: 'history', b: 'sidebar' } as Record<string, Command>)[
            key
          ]
      if (!command && !['o', 'enter'].includes(key)) return
      e.preventDefault()
      if (e.repeat) return
      if (key === 'o' && e.shiftKey) void openEditor()
      else if (key === 'enter') accept()
      else if (command) run(command)
    } else if (key === 'j' || key === 'k') {
      e.preventDefault()
      step(key === 'j' ? 1 : -1)
      if (el?.matches('.tree-leaf')) focusSelection()
    } else if (key === 'c' && !e.repeat) {
      e.preventDefault()
      annotate('文件')
    } else if (e.key === '?') setPopup('help')
  })
  useEffect(() => {
    const dispatch = (e: KeyboardEvent) => keys(e)
    window.addEventListener('keydown', dispatch)
    return () => window.removeEventListener('keydown', dispatch)
  }, [])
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
  function importParked(report: Discovery) {
    const current = live.current
    const { next, message } = appendParked(current, report)
    close()
    if (next === current) {
      say(message, report.invalid ? 'warning' : 'info')
      return
    }
    update(next, message, current)
  }
  function parkProject({ source, repo }: (typeof projects)[number]) {
    close()
    if (restoredRoot === source.root) setRestoredRoot('')
    update(moveProject(live.current, source, repo.root), '已移至暂放 · ' + name(repo.root))
    setReal((prev) => {
      const next = new Map(prev)
      next.delete(source.root)
      return next
    })
    if (scopeRoot === repo.root) scopeTo('')
    if (entry?.path === repo.root) {
      setFromCommit('')
      setEntry(undefined)
    }
  }
  function restoreProject({ source, root }: ParkedProject) {
    const next = moveProject(live.current, source)
    update(next, '已移回工作中 · ' + name(root))
    revealProject(next, source, root)
  }
  function cloned(root: string) {
    const { next, source } = appendClone(live.current, root)
    close()
    update(next, '已克隆并加入工作中 · ' + name(root))
    revealProject(next, source, root)
  }
  function revealProject(next: Memory, source: Source, root: string) {
    scopeTo('')
    hide(false)
    reveal.current = source.root
    setQuery('')
    setFold((prev) => {
      const next = new Set(prev)
      next.delete(root)
      return next
    })
    void refresh(next.sources, true, false, source)
  }
  function openEntry(initial: GitEntry) {
    setEntry(initial)
    setContext(undefined)
    setFromCommit('')
    setPopup('git')
    // The branch picker reads only the selected repository. After switching,
    // GitPanel syncs the reviews and comparison base through the normal flow.
    if (initial.mode === 'commit' && !sample)
      refresh(sources, true, false, projects.find((p) => p.repo.root === initial.path)?.source)
  }
  function openGit(resume = false) {
    if (!reviews.length) return
    if (!resume) setEntry(undefined)
    setFromCommit('')
    setPopup('git')
    if (!sample)
      refresh(
        sources,
        true,
        false,
        projects.find((p) => p.repo.root === (resume ? entry?.path : current?.root))?.source,
      )
  }
  function close() {
    setContext(undefined)
    setPopup('')
  }
  const menuProject =
    context &&
    (projects.find((p) => p.repo === context.repo) ?? projects.find((p) => p.repo.root === context.repo.root))
  if (failure || !loaded) return <div className="center">{failure || '正在打开 GitDesk…'}</div>
  return (
    <div className={'shell' + (hidden ? ' sidebar-hidden' : '')}>
      <WorkspaceBar
        sample={sample}
        current={current}
        checking={checking}
        hidden={hidden}
        open={run}
        palette={palette}
      />
      {popup === 'quick' && (
        <QuickOpen
          mode={paletteMode}
          all={all}
          current={current}
          active={cur}
          reviews={reviews}
          scope={scope?.root || ''}
          enabled={available}
          choose={choose}
          close={close}
        />
      )}
      {saveError && (
        <div role="alert" className="warning">
          {saveError}
        </div>
      )}
      <div className="body">
        <aside aria-label="仓库和变更" inert={hidden}>
          <div className="asideTop">
            <div className="title">
              <h2 className="working-title">
                {scope ? '当前仓库' : '工作中'}{' '}
                <span className="project-count">
                  {needle ? shown.length + ' / ' : ''}
                  {scope ? 1 : working.length}
                </span>
              </h2>
              <button
                className="add clone-entry"
                title="从 HTTPS 或 SSH 地址克隆仓库"
                onClick={() => (desktop ? setPopup('clone') : say('请在 Mac 上打开 GitDesk.app 克隆仓库'))}
              >
                <Download size={15} />
                克隆
              </button>
              <button className="add" onClick={() => add()}>
                <FolderPlus size={16} />
                添加仓库
              </button>
            </div>
            {scope && (
              <button className="scope-back" onClick={() => scopeTo('')}>
                <ChevronLeft size={13} />
                显示全部仓库
              </button>
            )}
            <label className="search">
              <Search size={15} />
              <input
                ref={search}
                placeholder="搜索项目、文件或路径"
                aria-label="搜索项目、文件或路径"
                value={query}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape') {
                    setQuery('')
                    e.currentTarget.blur()
                  }
                  if (e.key === 'Enter' && cur) {
                    e.preventDefault()
                    jump(cur)
                    focusSelection()
                  }
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    step(e.key === 'ArrowDown' ? 1 : -1)
                  }
                }}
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
              <div
                className={'filter-tabs' + (filtered.length >= 100 ? ' long-counts' : '')}
                role="group"
                aria-label="筛选变更文件"
              >
                {filters.map(([k, label, n]) => (
                  <button
                    key={k}
                    aria-pressed={k === filter}
                    onClick={() => setFilter(k)}
                    title={label + ' · ' + n}
                  >
                    {label}
                    <b>{n}</b>
                  </button>
                ))}
              </div>
              <span className="grow" />
              <button
                className="icon"
                title={flat ? '按目录显示' : '平铺文件列表'}
                aria-pressed={flat}
                onClick={() => setFlat(!flat)}
              >
                {flat ? <ListTree size={15} /> : <List size={15} />}
              </button>
              <button
                disabled={!shown.length}
                title={allFolded ? '展开所有项目' : '收起所有项目'}
                onClick={() =>
                  setFold((prev) => {
                    const next = new Set(prev)
                    for (const { repo } of shown) {
                      if (allFolded) next.delete(repo.root)
                      else next.add(repo.root)
                    }
                    return next
                  })
                }
              >
                <FoldIcon size={15} />
              </button>
            </div>
          </div>
          <div className="project-lists">
            <nav ref={list} aria-label="工作中项目">
              {!shown.length && (
                <div className="project-empty">
                  {!working.length ? '暂无工作中项目' : checking ? '正在读取项目…' : '没有匹配的工作中项目'}
                </div>
              )}
              {shown.map((project) => {
                const { repo, source, index, pinned } = project
                const collapsed = fold.has(repo.root),
                  group = groups[index]
                const pending = pendingByRepo.get(repo) ?? 0
                const pinLabel = pinned ? '取消置顶' : '置顶项目'
                return (
                  <section key={source.root} data-source={source.root} data-current={repo === current}>
                    <div className={restoredRoot === source.root ? 'repo just-restored' : 'repo'}>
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
                      <button
                        className="icon project-more"
                        aria-haspopup="menu"
                        title={'更多操作 · ' + name(repo.root)}
                        onClick={(e) => {
                          const anchor = e.currentTarget,
                            rect = anchor.getBoundingClientRect()
                          menu({ repo, anchor, x: rect.left, y: rect.bottom + 3 })
                        }}
                      >
                        <Ellipsis size={16} />
                      </button>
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
                            key={JSON.stringify([repo.root, filter, query, flat])}
                            tree={group}
                            folderMenu={
                              !sample ? (folder, position) => menu({ ...position, repo, folder }) : undefined
                            }
                            limit={120}
                            revealId={cur?.repo === repo ? revealFile : 0}
                            active={!hidden && cur?.repo === repo ? file.path : undefined}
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
                                  aria-current={key === x.key ? 'true' : undefined}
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
                                    <FileGlyph path={f.path} />
                                  )}
                                  <span className="fileText">
                                    <strong>{name(f.path)}</strong>
                                    <small>
                                      {[
                                        flat ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '',
                                        f.staged && '暂存',
                                        f.committed && '分支',
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </small>
                                  </span>
                                  {x.changed && <small className="amber">复审</small>}
                                  {annotatedKeys.has(x.key) && <MessageSquare size={13} />}
                                  <span className={'kind ' + f.kind}>
                                    {f.kind === 'U' ? '未跟踪' : f.kind}
                                  </span>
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
            <ParkedProjects
              key={needle}
              projects={paused}
              needle={needle}
              expanded={!!memory.parkedOpen}
              onExpand={(parkedOpen) => update({ ...live.current, parkedOpen })}
              onRestore={restoreProject}
              onImport={() =>
                desktop ? setPopup('park-import') : say('请在 Mac 上打开 GitDesk.app 选择本地仓库')
              }
            />
          </div>
          <div className="progress" title="全部工作中仓库的审阅进度">
            <span>已审阅</span>
            <progress aria-label="审阅进度" value={done} max={all.length || 1} />
            <b>
              {done} / {all.length}
            </b>
          </div>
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
                {!working.length ? '已暂停扫描' : checking ? '正在刷新…' : '上次刷新 ' + stamp}
                <span className="grow" />
                {sources.length} 个仓库
              </>
            )}
          </div>
          <ResizeHandle pane="files" />
        </aside>
        <main tabIndex={-1} aria-label="文件差异">
          {cur ? (
            <>
              {fromCommit === key && (
                <div className="git-return">
                  <GitCommitHorizontal size={16} />
                  补充审阅
                  <span className="grow" />
                  <button onClick={() => openGit(true)}>返回提交</button>
                </div>
              )}
              <Viewer
                key={JSON.stringify([key, view, file.version, file.stageVersion])}
                history={() => run('fileHistory')}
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
                <button className="lower-action" onClick={() => run('notes')} title="反馈给 AI">
                  <MessageSquare size={15} /> <span>反馈给 AI</span>
                  {notes.length > 0 && <b>{notes.length}</b>}
                </button>
                <button className="lower-action" onClick={() => run('check')} title="提交前检查">
                  <ClipboardCheck size={15} />
                  <span>提交前检查</span>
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
                      {view !== 'stage' && file.staged && !detail?.identical && !cur.indexOk
                        ? '审阅并核对暂存'
                        : view === 'stage' && !cur.approved
                          ? '确认暂存内容'
                          : fromCommit === key
                            ? '审阅并返回提交'
                            : view === 'stage'
                              ? '确认暂存内容'
                              : '已审阅并下一个'}
                      <kbd>⌘ ↵</kbd>
                    </>
                  )}
                </button>
              </div>
            </>
          ) : !working.length ? (
            <div className="center">
              <FolderGit2 size={36} />
              <h2>项目已全部暂放</h2>
              <p>从左下方移回项目，即可继续审阅。</p>
              <button
                className="outline"
                onClick={() => {
                  setQuery('')
                  hide(false)
                  update({ ...live.current, parkedOpen: true })
                  requestAnimationFrame(() =>
                    document.querySelector<HTMLButtonElement>('.park-toggle')?.focus(),
                  )
                }}
              >
                查看暂放项目
              </button>
            </div>
          ) : (
            <div className="center">
              {scopeErrors ? (
                <AlertCircle size={36} />
              ) : hasFilter && !emptyQueue ? (
                <Search size={36} />
              ) : (
                <ShieldCheck size={38} />
              )}
              <h2 role="status">
                {checking
                  ? '正在读取改动…'
                  : scopeErrors
                    ? '有仓库未能读取'
                    : noPending
                      ? '待审文件已全部核对'
                      : noRecheck
                        ? filtered.some((x) => x.complete)
                          ? '复审已完成'
                          : '当前没有需要复审的文件'
                        : filter === 'new' && !needle
                          ? '没有未跟踪的文件'
                          : hasFilter
                            ? '没有匹配的文件'
                            : '当前没有改动'}
              </h2>
              <p>
                {scopeErrors
                  ? '查看文件栏中的错误信息，处理后可重新读取。'
                  : emptyQueue
                    ? nextPending
                      ? '还有 ' + pendingInScope.length + ' 个文件待审。'
                      : filtered.length
                        ? '可以查看提交前检查，核对批注和提交范围。'
                        : '当前范围没有文件需要审阅。'
                    : hasFilter
                      ? '试试其他文件名，或清除搜索词和筛选条件。'
                      : scope
                        ? name(scope.root) + ' · ' + scope.branch
                        : '查看提交记录，或检查工作中仓库的审阅状态。'}
              </p>
              <div className="empty-actions">
                {emptyQueue && nextPending && (
                  <button
                    className="primary"
                    onClick={() => {
                      setFilter('pending')
                      jump(nextPending)
                    }}
                  >
                    继续待审 <ChevronRight size={15} />
                  </button>
                )}
                {emptyQueue && !nextPending && (
                  <button className="primary" onClick={() => run('check')}>
                    <ClipboardCheck size={15} />
                    提交前检查
                  </button>
                )}
                {hasFilter && (
                  <button
                    className="outline"
                    onClick={() => {
                      setQuery('')
                      setFilter('all')
                    }}
                  >
                    清除筛选
                  </button>
                )}
                {scope && (
                  <button
                    className="outline"
                    onClick={() => {
                      scopeTo('')
                      setQuery('')
                      setFilter('all')
                    }}
                  >
                    显示全部仓库
                  </button>
                )}
                {!hasFilter && !scopeErrors && current && (
                  <button className="outline" onClick={() => run('history')}>
                    查看历史
                  </button>
                )}
                {scopeErrors > 0 && (
                  <button
                    className="outline"
                    onClick={() => {
                      hide(false)
                      setQuery('')
                      setFilter('all')
                    }}
                  >
                    查看文件栏
                  </button>
                )}
                <button className="outline" disabled={checking} onClick={() => run('refresh')}>
                  重新读取
                </button>
              </div>
              <div className="empty-actions">
                <button className="lower-action" onClick={() => run('notes')}>
                  <MessageSquare size={15} />
                  反馈给 AI {notes.length || ''}
                </button>
                {(!emptyQueue || nextPending) && (
                  <button className="lower-action" onClick={() => run('check')}>
                    <ClipboardCheck size={15} />
                    提交前检查
                  </button>
                )}
              </div>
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
      {popup === 'clone' && <CloneProject added={cloned} close={close} />}
      {popup === 'park-import' && <ParkedImport memory={memory} close={close} apply={importParked} />}
      {popup === 'help' && (
        <Modal title="快捷键与帮助" close={close}>
          <article className="help">
            <div className="key-guide">
              {[
                ['⌘ P', '快速打开文件'],
                ['⌘ ⇧ P', '查找操作'],
                ['⌘ B', '显示或隐藏文件栏'],
                ['⌘ L', '提交历史'],
                ['⌘ K', '提交改动'],
                ['⌘ ⇧ K', '推送分支'],
                ['⌘ F', '筛选文件'],
                ['⌘ ⇧ F', '查找代码'],
                ['J / K', '下一个 / 上一个文件'],
                ['[ / ]', '上一处 / 下一处改动'],
                ['C', '添加批注'],
                ['⌘ ↵', '审阅并继续'],
              ].map(([key, label]) => (
                <span key={key}>
                  <kbd>{key}</kbd>
                  {label}
                </span>
              ))}
            </div>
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
            <b>4　查历史和合并来源</b>
            <p>
              按 ⌘ L 打开历史。按日期查整个范围，⌘ F 搜索已加载的标题、人员、时间或提交号。
              「合并」可分别查看每个来源带入的提交，点「所在分支」里的分支名可追溯合入点。
              连续为两条提交点「比较」即可对照文件，Esc 逐层返回。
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
                if (
                  (e.metaKey || e.ctrlKey) &&
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  !e.repeat
                ) {
                  e.preventDefault()
                  saveNote()
                }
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
        <ReviewNotes
          records={records}
          open={notes.length}
          current={key}
          {...{ copy, locate, close }}
          save={(note, remove) => {
            const state = live.current
            const notes = remove
              ? state.notes.filter((n) => n.id !== note.id)
              : state.notes.map((n) => (n.id === note.id ? note : n))
            update({ ...state, notes }, undefined, state)
          }}
        />
      )}
      {popup === 'context' && context && (
        <RepoMenu
          target={context}
          onRollback={!sample ? () => setPopup('rollback') : undefined}
          onRemove={
            !sample && menuProject && !context.item
              ? () => {
                  setContext(undefined)
                  setPopup('remove:' + menuProject.source.root)
                }
              : undefined
          }
          close={close}
          open={openEntry}
          pinned={menuProject?.pinned}
          onPark={menuProject && !context.item ? () => parkProject(menuProject) : undefined}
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
      {popup === 'rollback' && context && rollbackScope && (
        <Rollback
          repo={context.repo}
          scope={rollbackScope}
          saved={() => saving}
          close={close}
          refresh={() => void refresh(sources, true)}
        />
      )}
      {popup === 'git' && (
        <Suspense
          fallback={
            <div className="opening-git" role="status">
              正在打开 Git 操作…
            </div>
          }
        >
          <GitPanel
            drafts={commitDrafts.current}
            sampleContent={sample ? example.content : undefined}
            favorites={memory.branchFavorites}
            saveFavorites={(root, refs) => {
              const data = live.current
              update({ ...data, branchFavorites: { ...data.branchFavorites, [root]: refs } })
            }}
            commitAi={memory.commitAi}
            setCommitAi={(commitAi) => update({ ...live.current, commitAi }, '模型设置已保存')}
            reviews={reviews}
            all={all}
            notes={notes}
            sample={sample}
            entry={entry}
            initialPath={entry?.path || current?.root || reviews[0]?.root || ''}
            saved={() => saving}
            saveError={saveError}
            close={close}
            review={(x, scope) => {
              setEntry({ mode: 'commit', path: x.repo.root, file: scope, focus: candidateId(x) })
              setFromCommit(x.key)
              jump(x, x.file.staged && x.approved && !x.indexOk, true)
            }}
            refresh={() => refresh(sources, true)}
          />
        </Suspense>
      )}
      {popup === 'check' && (
        <Precheck
          {...{ gate, all, stamp, sample, checking, close, jump }}
          available={!!reviews.length}
          paused={paused.length}
          notes={notes.length}
          commit={() => openGit()}
          showNotes={() => setPopup('notes')}
        />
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
