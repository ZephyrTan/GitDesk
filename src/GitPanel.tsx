import { notify, gitResult } from './toast'
import { present } from './ToastHost'
import { failureOf, type Failure } from './gitError'
import { GitFailure } from './GitFailure'
import { useState, useRef, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ArrowRight,
  Sparkles,
  CheckCircle2,
  CloudDownload,
  Download,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  History,
  Upload,
  RefreshCw,
  X,
  AlertTriangle,
  FolderGit2,
} from 'lucide-react'
import { BranchCopy, BranchSelect, BranchGuard } from './BranchPicker'
import { BranchBrowser } from './BranchBrowser'
import { ResizeHandle } from './ResizeHandle'
import { ModelSettings } from './ModelSettings'
import { name, type Item, type Note, type Review, type Detail, type CommitAi } from './model'
import {
  candidates,
  selectedFiles,
  names,
  shortRef,
  switchChoices,
  mockInfo,
  mockPlan,
  mrDraft,
  confirmationFor,
  matchesCommitDraft,
  type DraftStamp,
  type MrDraft,
  type Receipt,
  type Action,
  type Info,
  pullFrom,
  pushChoices,
  pushSides,
  pushLabel,
  type GitEntry,
  type Plan,
  type Revision,
} from './git'
import { MergeRequest, MrMessage } from './MergeRequest'
import { ConflictFeedback } from './ConflictFeedback'
import { ConflictEditor } from './ConflictEditor'
import { CommitWorkspace } from './CommitWorkspace'
import { BlockPicker } from './BlockPicker'
import { type MenuPosition } from './ContextMenu'
import { RollbackMenu } from './RepoMenu'
import { Rollback } from './RollbackDialog'
import type { RollbackScope } from './rollback'
import type { BlockSelection, Candidate } from './git'
import { localTime, timeHint } from './commitTime'
import { AiWriter } from './AiWriter'
import { HistoryView } from './HistoryView'
import { referenceOptions, type HistoryFilter } from './history'

const sections = [
  ['commit', '提交', GitCommitHorizontal],
  ['history', '历史', History],
  ['branches', '分支', GitBranch],
  ['merge', '合并', GitMerge],
  ['fetch', '获取远端', CloudDownload],
  ['pull', '拉取', Download],
  ['push', '推送', Upload],
  ['mr', 'GitLab MR', GitPullRequest],
] as const
type View = (typeof sections)[number][0]
export type CommitDraft = {
  parts?: Map<string, BlockSelection>
  message: string
  selected: Set<string>
  generatedFor?: string
}
type Props = {
  drafts: Map<string, CommitDraft>
  favorites?: Record<string, string[]>
  saveFavorites: (root: string, refs: string[]) => void
  commitAi?: CommitAi
  setCommitAi: (value: CommitAi | undefined) => void
  reviews: Review[]
  all: Item[]
  notes: Note[]
  sample: boolean
  sampleContent?: Map<string, Detail>
  entry?: GitEntry
  initialPath: string
  close: () => void
  review: (x: Item, scope?: string) => void
  refresh: () => Promise<void>
  saved: () => Promise<void>
  saveError: string
}
function Changes({ commits }: { commits: Revision[] }) {
  return (
    <div className="git-revisions">
      {commits.map((c) => (
        <div className="git-revision" key={c.id}>
          <code title={c.id}>{c.id.slice(0, 9)}</code>
          <span title={c.subject}>
            {c.subject.length > 200 ? Array.from(c.subject).slice(0, 200).join('') : c.subject}
          </span>
          {c.author && (
            <small className="commit-author" title={c.author}>
              {c.author}
            </small>
          )}
          <small title={timeHint(c.date)}>{localTime(c.date)}</small>
        </div>
      ))}
    </div>
  )
}
function RefPicker({
  refs,
  value,
  onChange,
  label,
  placeholder,
}: {
  refs: string[]
  value: string
  onChange: (s: string) => void
  label: string
  placeholder: string
}) {
  const options = useMemo(
    () => [
      { label: placeholder, value: '' },
      ...refs.map((value) => {
        const remote = value.startsWith('refs/remotes/')
        return { value, label: shortRef(value), remote, hint: remote ? '远端' : '本地' }
      }),
    ],
    [refs, placeholder],
  )
  return (
    <div className="git-field">
      {label}
      <BranchSelect label={label} options={options} value={value} onChange={onChange} />
    </div>
  )
}
function conflictContext(path: string, state?: { plan: Plan; action: Action }) {
  if (!state) return
  const { plan, action } = state
  if (action.kind === 'merge')
    return { path, head: plan.head, branch: plan.branch, original: plan.token, source: action.source }
  if (action.kind === 'pushMerge' && !action.resolution) {
    const push = action.route
    return {
      path,
      head: push.head,
      branch: push.branch,
      original: plan.token,
      source: pushSides(push).right,
      push,
    }
  }
}
function Preview({
  plan,
  action,
  sample,
  confirmation,
  setConfirmation,
}: {
  plan: Plan
  action: Action
  sample: boolean
  confirmation: string
  setConfirmation: (v: string) => void
}) {
  const [limit, more] = useState(150)
  const resolved =
    action.kind === 'resolve'
      ? action.files
      : action.kind === 'pushMerge'
        ? action.resolution?.files
        : undefined
  return (
    <div className="git-content git-preview" tabIndex={-1} aria-label="操作预览">
      {action.kind === 'mergeRequest' ? (
        <>
          <div className="git-caption">创建 MR 预览{plan.protect && ' · 目标是重要分支'}</div>
          <h3>{action.title}</h3>
          <div className="mr-destination">
            <Flow from={plan.branch} to={plan.target} copyBranches />
            <small>{sample ? '示例项目' : plan.summary}</small>
          </div>
          {action.description && <div className="git-message">{action.description}</div>}
          <p>创建后可能触发 GitLab 通知和 CI。请在 GitLab 中完成审批与合并。</p>
        </>
      ) : (
        <>
          <div className="git-caption">{pushLabel(action, plan)}预览</div>
          <h3>{plan.summary || plan.target}</h3>
        </>
      )}
      {action.kind === 'pull' && (
        <>
          <Flow from={plan.target} to={plan.branch} />
          <p>确认后仅更新这个分支。能快进时直接更新工作区，分叉时先预览合并并再次确认。</p>
        </>
      )}
      {resolved && (
        <>
          {action.kind === 'resolve' && <Flow from={shortRef(action.source)} to={plan.branch} />}
          <div className="git-label">已处理的冲突 · 展开核对最终内容</div>
          {resolved.map((f) => (
            <details key={f.path} className="rc-summary">
              <summary>
                {f.path} · {f.content === null ? '删除' : f.content === '' ? '保留为空文件' : '保留'}
              </summary>
              <pre className="ai-diff">{f.content ?? '删除此文件'}</pre>
            </details>
          ))}
        </>
      )}
      {action.kind === 'pushMerge' && <Flow from={action.route.source} to={plan.target} />}
      {plan.sync && (
        <div className="git-tip">
          若有冲突，推送会暂停，待你在三栏中解决并再次确认。
          {(action.kind === 'push' || action.kind === 'commitAndPush') &&
            action.target === plan.branch &&
            '同步已检出的源分支需要干净的工作区，其他改动不会自动暂存。'}
        </div>
      )}
      {(action.kind === 'push' || action.kind === 'commitAndPush') && (
        <Flow from={plan.branch} to={plan.target} />
      )}
      {(action.kind === 'commit' || action.kind === 'commitAndPush') && (
        <div className="git-message">{action.message}</div>
      )}
      {action.kind === 'commitAndPush' && (
        <p>
          本次提交只包含下方文件。会一起推送当前分支已有的待推提交，可能触发 CI。推送失败时本地提交仍保留。
        </p>
      )}
      {action.kind === 'push' && (
        <p>只推送已提交的历史。工作区和暂存区的改动不会上传，远端 CI 可能随之运行。</p>
      )}
      {plan.blocked && (
        <div className={sample ? 'git-tip' : 'warning'}>
          <MrMessage text={plan.blocked} />
        </div>
      )}
      {plan.commits.length > 0 && (
        <>
          <div className="git-label">
            {plan.sync
              ? '源分支近期提交（含可能已同步的提交）'
              : action.kind === 'commitAndPush'
                ? '已有待推提交'
                : '相关提交'}{' '}
            · 最多显示最近 40 条
          </div>
          <Changes commits={plan.commits} />
        </>
      )}
      {plan.files.length > 0 && (
        <>
          <div className="git-label">
            {plan.blocked && !sample ? '冲突文件' : '涉及文件'} · {plan.files.length}
          </div>
          <div className="git-paths">
            {plan.files.slice(0, limit).map((f) => (
              <div key={f}>{f}</div>
            ))}
            {limit < plan.files.length && <button onClick={() => more(limit + 150)}>加载更多</button>}
          </div>
        </>
      )}
      {action.kind !== 'mergeRequest' && plan.protect && !plan.blocked && (
        <BranchGuard
          plan={plan}
          subject={
            action.kind === 'pushMerge' &&
            plan.guard === action.route.source &&
            plan.guard !== action.route.target
              ? '推送来源'
              : plan.guard
                ? '推送目标'
                : action.kind === 'push'
                  ? '推送来源'
                  : undefined
          }
          confirmation={confirmation}
          setConfirmation={setConfirmation}
        />
      )}
    </div>
  )
}
export function GitPanel({
  drafts,
  favorites,
  saveFavorites,
  commitAi,
  setCommitAi,
  reviews,
  all,
  notes,
  sample,
  sampleContent,
  entry,
  initialPath,
  close,
  review,
  refresh,
  saved,
  saveError,
}: Props) {
  const box = useRef<HTMLDialogElement>(null),
    lock = useRef(false)
  const [path, setPath] = useState(initialPath)
  const repo = reviews.find((r) => r.root === path)
  const root = repo?.root || ''
  const [mode, setMode] = useState<View>(entry?.mode ?? 'commit'),
    [info, setInfo] = useState<Info>()
  const [source, setSource] = useState(''),
    [remote, setRemote] = useState(''),
    [target, setTarget] = useState(''),
    [create, setCreate] = useState(!!entry?.create)
  const [startRef, setStartRef] = useState('')
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>({
    source: '',
    side: 'all',
    file: entry?.historyPath,
  })
  const [historyEntry, setHistoryEntry] = useState<'files' | 'trace'>()
  const [fromBranches, rememberBranches] = useState(false)
  const [scope, setScope] = useState(entry?.file)
  const [activeFile, inspectFile] = useState(entry?.focus ?? entry?.file ?? '')
  const [editTarget, setEditTarget] = useState(false)
  const [mrEdits, setMrEdits] = useState<Partial<MrDraft>>({})
  const mr = useMemo(() => mrDraft(info, mrEdits), [info, mrEdits])
  const [pushed, setPushed] = useState(false)
  const draftKey = JSON.stringify([root, repo?.branch, repo?.base, scope])
  const [, redraw] = useState(0)
  const [ai, showAi] = useState<'commit' | 'review'>()
  const [picker, pickBlocks] = useState<Candidate>()
  const [rollbackMenu, setRollbackMenu] = useState<{
    position: MenuPosition
    path: string
    folder: boolean
  }>()
  const [rollback, setRollback] = useState<{ repo: Review; scope: RollbackScope }>()
  const [editor, setEditor] = useState<{ plan: Plan; action: Action }>()
  const { message, selected, generatedFor, parts } = drafts.get(draftKey) ?? {
    parts: undefined,
    message: '',
    selected: new Set<string>(scope ? [scope] : []),
  }
  function setMessage(value: string, origin?: string) {
    if (lock.current) return
    drafts.set(draftKey, { selected, parts, message: value, generatedFor: origin })
    redraw((x) => x + 1)
  }
  function choose(value: Set<string>, nextParts = new Map(parts)) {
    if (lock.current) return
    for (const key of nextParts.keys()) if (!value.has(key)) nextParts.delete(key)
    drafts.set(draftKey, { message, selected: value, generatedFor, parts: nextParts })
    redraw((x) => x + 1)
  }
  const [pending, setPending] = useState<{ plan: Plan; action: Action; draft?: DraftStamp }>(),
    [confirmation, confirm] = useState('')
  const [busy, setBusy] = useState(''),
    [error, setError] = useState<Failure | null>(null),
    [receipt, setReceipt] = useState('')
  const [reload, bump] = useState(0)
  const [pushRef, setPushRef] = useState('')
  const files = useMemo(() => {
    const list = candidates(all, root, notes)
    return scope ? list.filter((f) => f.id === scope) : list
  }, [all, root, notes, scope])
  useEffect(() => {
    setMrEdits({})
  }, [repo?.branch])
  const picks = useMemo(() => selectedFiles(files, selected, parts), [files, selected, parts])
  const partialCount = picks.reduce((sum, f) => sum + (f.blocks?.ids.length ?? 0), 0)
  const fingerprint = useMemo(() => JSON.stringify([info?.head, picks]), [info?.head, picks])
  const stale = !!generatedFor && generatedFor !== fingerprint
  const branch = info?.branch || repo?.branch || ''
  const valid = !!info && !!repo && !repo.error && !saveError && !info.busy && info.branch === repo.branch
  const working = !!busy || !repo
  const frozen = working && lock.current
  const canRollback = !sample && valid && !working
  function folderRollback(path: string, position: MenuPosition) {
    // Do not expand a single-file commit to its hidden siblings.
    const file = scope && files[0]?.item.file.path
    if (!scope || file) setRollbackMenu({ position, path: file || path, folder: !scope })
  }
  function previewRollback(target: RollbackScope) {
    if (!canRollback || !repo || lock.current) return
    setRollbackMenu(undefined)
    const partial = new Set(picks.filter((p) => p.blocks).map((p) => p.path))
    setRollback({ repo, scope: { ...target, partial } })
  }
  function afterRollback(paths: ReadonlySet<string>) {
    const next = new Set(selected)
    for (const f of files) if (paths.has(f.item.file.path)) next.delete(f.id)
    choose(next)
    setError(null)
    setReceipt('')
  }
  const other = useMemo(() => info?.refs.filter((r) => r !== 'refs/heads/' + branch) ?? [], [info, branch])
  const startingPoints = useMemo(() => {
    if (!info) return []
    const result = referenceOptions(info)
    if (startRef && !startRef.startsWith('refs/'))
      result.splice(1, 0, { label: '提交 · ' + startRef.slice(0, 10), value: startRef, hint: '历史' })
    return result
  }, [info, startRef])
  const suggestions = useMemo(() => {
    if (!create) return []
    const names = new Set(
      info
        ? switchChoices(info)
            .filter((c) => c.remote && c.source === c.ref)
            .map((c) => c.label.slice(c.label.indexOf('/') + 1))
        : [],
    )
    return Array.from(names).map((n) => ({ label: n, value: n, hint: '仅填入名称' }))
  }, [create, info])
  const [pushTarget, setPushTarget] = useState<string>()
  const pushSource = mode === 'push' && pushRef ? shortRef(pushRef) : branch
  const destination = pushTarget ?? pushSource
  const [pullRemote, setPullRemote] = useState('')
  const pull = pullFrom(info, pullRemote)
  const activeRemote =
    mode === 'pull'
      ? pull.remote
      : info?.remotes.includes(remote)
        ? remote
        : info?.remotes.includes('origin')
          ? 'origin'
          : info?.remotes[0] || ''
  const options = useMemo(
    () =>
      info && (mode === 'push' || mode === 'commit')
        ? pushChoices(info, activeRemote)
        : { local: [], targets: [] },
    [info, activeRemote, mode],
  )
  function editDestination(next: string | undefined) {
    setPushTarget(next)
    setReceipt('')
    setPushed(false)
  }
  const targetField = (
    <div className="git-field push-target">
      <span title={activeRemote}>
        {mode === 'commit' ? '推送目标' : '目标分支'} · {activeRemote}
      </span>
      <BranchSelect
        label="推送目标分支"
        editable
        options={options.targets}
        value={destination}
        disabled={working}
        placeholder="选择或输入新分支"
        onChange={editDestination}
      />
    </div>
  )
  useLayoutEffect(() => {
    return present(
      box.current!,
      () =>
        document.querySelector<HTMLButtonElement>('.git-entry:not(:disabled)') ??
        document.querySelector('.scope-picker'),
    )
  }, [])
  const beforePreview = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const panel = box.current
    if (working || !panel?.open || (!error && !info && !repo?.error)) return
    if (pending) {
      if (!panel.querySelector('.git-preview:focus-within'))
        panel.querySelector<HTMLElement>('.git-preview')?.focus({ preventScroll: true })
      return
    }
    const previous = beforePreview.current
    beforePreview.current = null
    // Disabling the initial repository selector and removing a retry button
    // can both leave keyboard focus on the document instead of the dialog.
    if (document.activeElement !== document.body && document.activeElement !== panel) return
    if (
      previous?.isConnected &&
      panel.contains(previous) &&
      previous.offsetWidth &&
      !previous.matches(':disabled')
    ) {
      previous.focus({ preventScroll: true })
      return
    }
    const preferred =
      error || repo?.error
        ? 'header .icon:enabled'
        : mode === 'commit'
          ? '.commit-filter input, #commit-message'
          : '.git-tabs [aria-pressed=true]'
    const target = panel.querySelector<HTMLElement>(preferred)
    if (target?.offsetWidth && !target.matches(':disabled')) target.focus({ preventScroll: true })
    else panel.querySelector<HTMLElement>('.git-tabs [aria-pressed=true]')?.focus()
  }, [working, pending, mode, info, error, repo?.error])
  useEffect(() => {
    if (!repo || repo.error) {
      setInfo(undefined)
      setBusy('')
      return
    }
    let canceled = false
    setBusy('读取仓库…')
    ;(async () => {
      try {
        await saved()
        const data = sample ? mockInfo(repo) : await invoke<Info>('git_info', { path: root, source: pushRef })
        if (!canceled) setInfo(data)
      } catch (e) {
        if (!canceled) {
          setError(failureOf(e))
          notify('仓库状态读取失败，请查看 Git 操作提示', 'error')
          setInfo(undefined)
          if (mode === 'push' && pushRef) {
            setPushRef('')
            setPushTarget(undefined)
          }
        }
      } finally {
        if (!canceled) setBusy('')
      }
    })()
    return () => {
      canceled = true
    }
  }, [root, pushRef, reload, repo?.error])
  function changeRemote(next: string) {
    setPushTarget(undefined)
    if (mode === 'pull') setPullRemote(next)
    else setRemote(next)
    setReceipt('')
    setPushed(false)
    setMrEdits({})
  }
  function go(view: View) {
    rememberBranches(false)
    if (pushRef) setInfo(undefined)
    setEditTarget(false)
    setPushTarget(undefined)
    setMode(view)
    setSource('')
    setTarget('')
    setPushRef('')
    setCreate(false)
    setStartRef('')
    setHistoryFilter({ source: '', side: 'all' })
    setHistoryEntry(undefined)
    setPending(undefined)
    confirm('')
    setError(null)
    setReceipt('')
  }
  function branchAction(view: 'history' | 'merge' | 'fetch') {
    go(view)
    rememberBranches(true)
  }
  function returnToBranches() {
    go('branches')
    requestAnimationFrame(() =>
      box.current?.querySelector<HTMLInputElement>('.branch-navigator input')?.focus({ preventScroll: true }),
    )
  }
  function newBranch(ref: string) {
    go('branches')
    setCreate(true)
    setStartRef(ref)
  }
  function backToForm() {
    setEditTarget(pending?.action.kind === 'mergeRequest')
    setPending(undefined)
    confirm('')
  }
  async function sync() {
    setBusy('刷新状态…')
    try {
      await refresh()
    } finally {
      bump((n) => n + 1)
      setBusy('')
    }
  }
  async function preview(action: Action) {
    if (!valid || !info || working || lock.current) return
    beforePreview.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    lock.current = true
    setBusy(
      action.kind === 'mergeRequest'
        ? '正在核对 GitLab 分支和已有 MR…'
        : action.kind === 'pull' || action.kind === 'push' || action.kind === 'commitAndPush'
          ? '核对远端…'
          : '检查改动…',
    )
    setError(null)
    setReceipt('')
    confirm('')
    try {
      await saved()
      const request = { path: root, branch, head: info.head, action }
      const plan = sample ? mockPlan(info, action) : await invoke<Plan>('git_preview', { request })
      setEditTarget(false)
      const draft =
        action.kind === 'commit' || action.kind === 'commitAndPush'
          ? { key: draftKey, fingerprint }
          : undefined
      setPending({ plan, action, draft })
      if (plan.blocked)
        notify(
          action.kind === 'mergeRequest' && plan.blocked.startsWith('已有同方向 MR')
            ? '已有同方向 MR，可直接在浏览器打开'
            : plan.conflicts?.length
              ? '合并存在冲突，请先解决冲突'
              : names[action.kind] + '暂时无法执行，请查看预览',
          'warning',
          'git',
        )
    } catch (e) {
      setError(failureOf(e))
      notify(names[action.kind] + '预览失败，请查看报错信息', 'error', 'git')
      await sync()
    } finally {
      setBusy('')
      lock.current = false
    }
  }
  const altered =
    pending &&
    !matchesCommitDraft(pending, {
      key: draftKey,
      fingerprint,
      message,
      remote: activeRemote,
      target: destination,
    })
  const approved = pending && !altered ? confirmationFor(pending.action, pending.plan, confirmation) : null
  async function execute() {
    if (sample || working || lock.current || !pending || approved === null || !valid) return
    beforePreview.current = null
    lock.current = true
    let next: typeof pending | undefined
    setBusy(pending.plan.sync ? '正在拉取并核对合并结果…' : '正在' + names[pending.action.kind] + '…')
    setError(null)
    try {
      const {
        message: receiptText,
        pushError,
        pushConflict,
        merge,
      } = await invoke<Receipt>('git_execute', {
        token: pending.plan.token,
        confirmation: approved,
      })
      const combined = pending.action.kind === 'commitAndPush'
      // The MR form uses the checked-out branch. Never offer it for another source/target.
      const submitted = pending.action
      setPushed(
        (submitted.kind === 'push' || submitted.kind === 'commitAndPush') &&
          submitted.target === branch &&
          pending.plan.branch === branch &&
          !pushError,
      )
      if (pushError) setError(failureOf(pushError))
      if (pending.draft) {
        drafts.delete(pending.draft.key)
        setScope(undefined)
      }
      setSource('')
      setTarget('')
      if (submitted.kind !== 'push' && submitted.kind !== 'pushMerge') setPushRef('')
      if (submitted.kind !== 'push' && submitted.kind !== 'pushMerge' && !combined) setPushTarget(undefined)
      if (pending.action.kind === 'mergeRequest') setMrEdits({})
      setReceipt(pushConflict ? '' : receiptText)
      rememberBranches(false)
      if (pushConflict) {
        setMode('push')
        setPushed(false)
        next = { action: { kind: 'pushMerge', route: pushConflict.route }, plan: pushConflict.plan }
        notify(
          pushConflict.plan.conflicts?.length ? '已拉取，解决冲突后再推送' : '存在无法自动合并的冲突，未推送',
          'warning',
          'git',
        )
        return
      }
      if (merge && pending.action.kind === 'pull') {
        next = { action: { kind: 'merge', source: merge.source }, plan: merge.plan }
        setMode('merge')
        setSource(merge.source)
        notify(
          merge.plan.conflicts?.length ? '分支有冲突，请先解决冲突' : '分支已分叉，请核对合并预览',
          'warning',
          'git',
        )
        return
      }
      const result =
        !pushError && pending.plan.sync && receiptText.includes('无需')
          ? { text: receiptText, tone: 'info' as const }
          : gitResult(names[pending.action.kind], receiptText, pushError)
      notify(result.text, result.tone, 'git')
      if (['commit', 'commitAndPush', 'merge', 'resolve', 'cherryPick'].includes(pending.action.kind))
        setMode('push')
      else if (pending.action.kind === 'fetch') setMode('merge')
      else if (['create', 'switch'].includes(pending.action.kind)) {
        setMode('branches')
        setCreate(false)
        setStartRef('')
        setTarget('')
      }
    } catch (e) {
      const failed = failureOf(e)
      setError(failed)
      if (/请先核实|未能核实|勿重复|不要重复|可能已|已变为|已启动|已切换/.test(failed.message)) {
        notify('操作结果待核实，请先检查状态，勿重复执行', 'warning', 'git')
      } else {
        const cause = failed.issues.length ? '，请查看报错详情' : '，请查看具体原因'
        notify(names[pending.action.kind] + '失败' + cause, 'error', 'git')
      }
    } finally {
      setPending(next)
      setEditor(next?.action.kind === 'pushMerge' && next.plan.conflicts?.length ? next : undefined)
      confirm('')
      await sync()
      lock.current = false
    }
  }
  const action: Action | undefined =
    mode === 'mr'
      ? {
          kind: 'mergeRequest',
          remote: activeRemote,
          target: mr.target.trim(),
          title: mr.title.trim(),
          description: mr.description.trim(),
        }
      : mode === 'commit'
        ? { kind: 'commit', message: message.trim(), files: picks }
        : mode === 'pull'
          ? { kind: 'pull', remote: pull.remote, source: pull.branch }
          : mode === 'push'
            ? { kind: 'push', remote: activeRemote, source: pushSource, target: destination }
            : mode === 'fetch'
              ? { kind: 'fetch', remote: activeRemote }
              : mode === 'merge'
                ? { kind: 'merge', source }
                : mode === 'branches' && create
                  ? { kind: 'create', name: target.trim(), source: startRef || undefined }
                  : undefined
  const enabled =
    action &&
    (action.kind === 'mergeRequest'
      ? !!activeRemote && !!action.title && !!action.target && branch !== action.target
      : action.kind === 'commit'
        ? !!picks.length && !!message.trim() && !stale
        : action.kind === 'create'
          ? !!target.trim()
          : action.kind === 'merge'
            ? !!source
            : action.kind === 'push'
              ? !!activeRemote && !!destination.trim() && !!pushSource && !!info?.head
              : !!activeRemote)
  const commitForm = mode === 'commit' && (
    <div className="commit-container" hidden={!!pending}>
      <CommitWorkspace
        key={draftKey}
        {...{ root, info, scope, files, parts, selected, choose, review, reload, pickBlocks, sampleContent }}
        count={picks.length}
        disabled={working || !valid}
        active={activeFile}
        select={inspectFile}
        showAll={() => setScope(undefined)}
        ai={() => showAi('review')}
        folderMenu={canRollback ? folderRollback : undefined}
        fileMenu={
          canRollback ? (path, position) => setRollbackMenu({ path, position, folder: false }) : undefined
        }
        rollback={() => previewRollback({ paths: new Set(picks.map((p) => p.path)) })}
      >
        <div className="git-field">
          <div className="ai-heading">
            <label htmlFor="commit-message">提交说明</label>
            {!generatedFor && (
              <small className="ai-scope">
                {sample
                  ? '添加仓库后可配置模型'
                  : picks.length
                    ? '基于勾选的 ' + picks.length + ' 个文件生成'
                    : '请先勾选文件'}
              </small>
            )}
            {generatedFor && (
              <span role="status" className={'ai-notice' + (stale ? ' stale' : '')}>
                {stale ? '勾选或版本已变，请重新生成或编辑说明' : '已填入 AI 草稿，可继续编辑'}
              </span>
            )}
            <ModelSettings value={commitAi} onSave={setCommitAi} disabled={working || sample} />
            <button
              className="ai-trigger"
              title={
                sample
                  ? '请先添加本地仓库，再配置模型和生成提交说明'
                  : !picks.length
                    ? '请先勾选文件'
                    : '先查看脱敏差异，确认后发送给所选模型'
              }
              disabled={!picks.length || working || !valid || sample}
              onClick={() => showAi('commit')}
            >
              <Sparkles size={14} />
              AI 生成
            </button>
          </div>
          <textarea
            id="commit-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (e.repeat) return
                if (working || !valid) notify(busy || '请先检查仓库状态，再预览提交。', 'warning', 'git')
                else if (!picks.length) notify('先勾选本次要提交的文件。', 'info', 'git')
                else if (!message.trim()) notify('先填写提交说明。', 'info', 'git')
                else if (stale) notify('选择或文件版本已变化，请更新提交说明。', 'warning', 'git')
                else if (enabled && action) void preview(action)
              }
            }}
            placeholder="写下这次改动的目的，空行后可补充细节"
            maxLength={4000}
          />
          <div className="commit-message-meta">
            <span>{message ? '本次会话保留草稿 · ' : ''}⌘ ↵ 预览提交</span>
            <span className="grow" />
            <span>{message.length} / 4000</span>
          </div>
        </div>
        {activeRemote && <div className="commit-target">{targetField}</div>}
      </CommitWorkspace>
      {rollbackMenu && (
        <RollbackMenu
          target={rollbackMenu.position}
          path={rollbackMenu.path}
          close={() => setRollbackMenu(undefined)}
          open={() => {
            if (rollbackMenu.folder) previewRollback({ folder: rollbackMenu.path })
            else previewRollback({ file: rollbackMenu.path })
          }}
        />
      )}
      {rollback && (
        <Rollback
          {...rollback}
          saved={saved}
          close={() => setRollback(undefined)}
          refresh={() => void sync()}
          onApplied={afterRollback}
        />
      )}
      {picker && info && (
        <BlockPicker
          key={picker.id}
          head={info.head}
          candidate={picker}
          selected={selected.has(picker.id)}
          part={parts?.get(picker.id)}
          saved={saved}
          close={() => pickBlocks(undefined)}
          apply={(on, part) => {
            const next = new Set(selected),
              nextParts = new Map(parts)
            if (on) next.add(picker.id)
            else next.delete(picker.id)
            if (part) nextParts.set(picker.id, part)
            else nextParts.delete(picker.id)
            choose(next, nextParts)
            pickBlocks(undefined)
            notify(
              !on ? '已移出本次提交' : part ? '已选择 ' + part.ids.length + ' 个代码块' : '已选择整个文件',
              'success',
            )
          }}
        />
      )}
      {ai && info && (
        <AiWriter
          key={JSON.stringify([draftKey, fingerprint, commitAi])}
          model={commitAi?.enabled ? commitAi : undefined}
          request={{
            path: root,
            branch,
            head: info.head,
            action:
              ai === 'review'
                ? { kind: 'review', files: picks }
                : { kind: 'commit', files: picks, message: '' },
          }}
          saved={saved}
          existing={message}
          close={() => showAi(undefined)}
          apply={(v) => {
            setMessage(v, fingerprint)
            showAi(undefined)
          }}
        />
      )}
    </div>
  )
  let content: ReactNode
  if (pending)
    content = <Preview {...pending} sample={sample} confirmation={confirmation} setConfirmation={confirm} />
  else if (mode === 'commit') content = null
  else if (mode === 'mr')
    content = info?.remotes.length ? (
      <MergeRequest
        info={info}
        remote={activeRemote}
        setRemote={changeRemote}
        editTarget={editTarget}
        value={mr}
        update={(patch) => setMrEdits((old) => ({ ...old, ...patch }))}
        sample={sample}
      />
    ) : (
      <div className="git-empty">{busy || '请先配置 GitLab.com 远端。'}</div>
    )
  else if (mode === 'push' || mode === 'fetch' || mode === 'pull')
    content = (
      <div className="git-content">
        <h3>{mode === 'pull' ? '拉取当前分支' : mode === 'push' ? '推送分支' : '获取远端分支'}</h3>
        {info?.remotes.length ? (
          <>
            <label className="git-field">
              远端仓库
              <select disabled={working} value={activeRemote} onChange={(e) => changeRemote(e.target.value)}>
                {info.remotes.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            {mode === 'push' ? (
              <div className="push-route">
                <div className="git-field">
                  源分支 · 本地
                  <BranchSelect
                    label="推送源分支"
                    options={options.local}
                    value={pushSource}
                    disabled={working}
                    onChange={(value) => {
                      if (value === pushSource) return
                      editDestination(undefined)
                      setError(null)
                      setPushRef(value === branch ? '' : 'refs/heads/' + value)
                    }}
                  />
                </div>
                <ArrowRight size={16} aria-hidden="true" />
                {targetField}
              </div>
            ) : (
              <Flow
                from={mode === 'pull' ? activeRemote + '/' + pull.branch : activeRemote}
                to={mode === 'pull' ? branch : activeRemote + '/*'}
              />
            )}
            <p>
              {mode === 'pull'
                ? '优先拉取已配置的上游，其他远端使用同名分支。请先处理未提交和未跟踪的文件。分叉时会再次确认合并。'
                : mode === 'push'
                  ? '远端有新提交时先拉取再推送。异名分支在临时工作区合并，同名分支同步到本地。新目标确认后创建。'
                  : '更新本地远端分支引用，不切换分支、不合并、不删除旧引用。'}
            </p>
            {mode === 'push' && !working && !!info.history.length && (
              <>
                <div className="git-label">源分支最近提交 · {pushSource}</div>
                <Changes commits={info.history.slice(0, 4)} />
              </>
            )}
          </>
        ) : (
          <div className="git-empty">仓库没有可用的远端。请先为它配置 Git remote。</div>
        )}
      </div>
    )
  else if (mode === 'merge')
    content = (
      <div className="git-content">
        <h3>合并到当前分支</h3>
        <RefPicker
          refs={other}
          value={source}
          onChange={setSource}
          label="选择来源分支"
          placeholder="选择要合进来的分支"
        />
        <Flow from={shortRef(source) || '来源分支'} to={branch} />
        <p>只有当前分支会更新。预览会列出涉及的文件、提交和冲突，确认后仅在本地合并。</p>
        <div className="git-tip">
          合并远端代码前，先点「获取远端」更新引用。如果要合到其他分支，请先切换到目标分支。
        </div>
      </div>
    )
  else content = null
  const branchForm = (mode === 'branches' || fromBranches) && (
    <div
      hidden={!!pending || mode !== 'branches'}
      className={'git-content branch-workspace' + (create ? ' creating' : '')}
    >
      <div className="segments compact branch-options">
        <button aria-pressed={!create} onClick={() => setCreate(false)}>
          切换分支
        </button>
        <button aria-pressed={create} onClick={() => setCreate(true)}>
          新建分支
        </button>
      </div>
      {create ? (
        <>
          <div className="git-field">
            基于哪个版本创建
            <BranchSelect
              label="选择新分支起点"
              value={startRef}
              options={startingPoints}
              disabled={working}
              onChange={setStartRef}
            />
          </div>
          <div className="git-field">
            新分支名
            <BranchSelect
              label="新分支名"
              placeholder="feature/order-check"
              editable
              value={target}
              onChange={setTarget}
              options={suggestions}
            />
          </div>
          <Flow
            from={
              startRef ? (startRef.startsWith('refs/') ? shortRef(startRef) : startRef.slice(0, 10)) : branch
            }
            to={target || '新分支'}
          />
          <p>
            {startRef
              ? '从所选版本创建本地分支并切换，不自动关联远端。请先处理工作区和暂存区的改动。'
              : '从当前 HEAD 创建并切换，现有改动随工作区保留。'}
          </p>
        </>
      ) : (
        info && (
          <BranchBrowser
            key={root}
            root={root}
            sample={sample}
            info={info}
            favorites={favorites?.[root] ?? []}
            saveFavorites={(refs) => saveFavorites(root, refs)}
            create={newBranch}
            merge={(ref) => {
              branchAction('merge')
              setSource(ref)
            }}
            history={(ref, side, entry) => {
              branchAction('history')
              setHistoryEntry(entry)
              setHistoryFilter({ source: ref, side })
            }}
            fetch={() => branchAction('fetch')}
            disabled={working || !valid}
            onPreview={(source) => preview({ kind: 'switch', source })}
          />
        )
      )}
    </div>
  )
  const history = mode === 'history' && info && (
    <div className="log-container" hidden={!!pending}>
      <HistoryView
        key={JSON.stringify([root, reload])}
        info={info}
        root={root}
        sample={sample}
        disabled={working || !valid}
        filter={historyFilter}
        change={(next) => {
          setHistoryEntry(undefined)
          setHistoryFilter(next)
        }}
        create={newBranch}
        entry={historyEntry}
        pick={(sha) => void preview({ kind: 'cherryPick', sha })}
      />
    </div>
  )
  const editing = conflictContext(root, editor)
  const conflict = conflictContext(root, pending)
  const pushResolution = pending?.action.kind === 'pushMerge' && !!pending.action.resolution
  return (
    <dialog
      className={editor ? 'git-panel resolving' : 'git-panel'}
      ref={box}
      aria-label="Git 操作"
      onKeyDownCapture={(e) => {
        // A retry can hand focus to another command while Enter is held.
        // Keep arrow repeats, composition and multiline editing native.
        if (
          e.key === 'Enter' &&
          e.repeat &&
          !e.nativeEvent.isComposing &&
          e.nativeEvent.keyCode !== 229 &&
          (e.target as HTMLElement).matches('button, input[role=combobox], .search input')
        ) {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
      onClose={(e) => {
        const panel = e.currentTarget
        if (e.target !== panel || panel.open || !panel.isConnected) return
        // A platform close can bypass keydown. Don't leave an invisible
        // mounted panel, or discard the progress of a pending Git write.
        if (lock.current) panel.showModal()
        else close()
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (!lock.current && !editor && !ai && !picker && !rollback && !rollbackMenu) {
          if (pending) backToForm()
          else {
            // Native cancel also fires with focus on the dialog or body
            // after a retry. Follow the visible back action in that case.
            const visible = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-panel-back]:enabled'),
            ).filter((button) => button.getClientRects().length > 0)
            const back = visible.find((button) => button.dataset.panelBack !== 'baseline') ?? visible[0]
            if (back) back.click()
            else if (fromBranches) returnToBranches()
            else close()
          }
        }
      }}
    >
      {editor && editing && editor.plan.conflicts ? (
        <ConflictEditor
          files={editor.plan.conflicts}
          context={editing}
          saved={saved}
          source={shortRef(editing.source)}
          busy={busy}
          error={error?.message ?? ''}
          sample={sample}
          exit={() => {
            setEditor(undefined)
            setError(null)
          }}
          preview={(files) => {
            if (editor.action.kind === 'pushMerge')
              void preview({
                kind: 'pushMerge',
                route: editor.action.route,
                resolution: { files, original: editor.plan.token },
              })
            else if (editor.action.kind === 'merge')
              void preview({
                kind: 'resolve',
                files,
                source: editor.action.source,
                original: editor.plan.token,
              })
          }}
          confirmation={
            pending && (pending.action.kind === 'resolve' || pushResolution) ? (
              <>
                <header>
                  <GitMerge size={17} />
                  <h2>确认合并范围</h2>
                  <span className="grow" />
                  <span className="hint">{pushResolution ? '确认后会推送到远端' : '仅在本地合并'}</span>
                </header>
                {content}
                {error && <GitFailure key={error.message} error={error} />}
                <footer>
                  <span className="hint">
                    {busy ||
                      (pushResolution
                        ? '请核对合并结果和推送目标。'
                        : '请暂停 AI 写入，确认后将创建合并提交。')}
                  </span>
                  <span className="grow" />
                  <button
                    className="outline"
                    disabled={working}
                    onClick={() => {
                      setPending(editor)
                      confirm('')
                    }}
                  >
                    返回编辑
                  </button>
                  {!pending.plan.blocked && (
                    <button
                      className="primary"
                      disabled={!valid || working || approved === null}
                      onClick={execute}
                    >
                      {pushResolution ? '确认合并并推送' : '确认合并'}
                    </button>
                  )}
                </footer>
              </>
            ) : undefined
          }
        />
      ) : (
        <>
          <header>
            <FolderGit2 size={18} />
            <h2>Git 操作</h2>
            <select
              aria-label="选择仓库"
              title={root}
              disabled={working || !!pending}
              value={root}
              onChange={(e) => {
                setScope(undefined)
                setMrEdits({})
                setPath(e.target.value)
                setRemote('')
                setPullRemote('')
                setInfo(undefined)
                go(mode)
              }}
            >
              {reviews.map((r) => (
                <option key={r.root} value={r.root}>
                  {name(r.root)}
                  {reviews.filter((a) => name(a.root) === name(r.root)).length > 1 ? ' · ' + r.root : ''}
                </option>
              ))}
            </select>
            <span className="git-branch" title={branch}>
              <GitBranch size={14} />
              <span>{branch || '读取中'}</span>
            </span>
            <span className="grow" />
            <button
              className="icon"
              title="刷新仓库"
              disabled={working || !!pending}
              onClick={() => {
                setError(null)
                sync()
              }}
            >
              <RefreshCw size={16} />
            </button>
            <button className="icon" title="关闭 Git 操作" disabled={!!busy && lock.current} onClick={close}>
              <X size={18} />
            </button>
          </header>
          <div className="git-layout">
            <div className="git-tabs">
              {sections.map(([key, label, Icon]) => (
                <button
                  key={key}
                  data-view={key}
                  disabled={working}
                  aria-pressed={mode === key}
                  onClick={() => {
                    if (mode !== key) go(key)
                    else if (pending) backToForm()
                  }}
                >
                  <Icon size={17} />
                  {label}
                </button>
              ))}
              <ResizeHandle pane="operations" />
              <span className="grow" />
              {!sample && <small>{info?.head ? 'HEAD  ' + info.head.slice(0, 8) : '本地仓库'}</small>}
            </div>
            <fieldset className="git-right" disabled={frozen} inert={frozen} aria-busy={frozen}>
              {receipt && (
                <div className={receipt.includes('未核实') ? 'git-error' : 'git-success'} role="status">
                  {receipt.includes('未核实') ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
                  <MrMessage text={receipt} />
                </div>
              )}
              {!repo && (
                <div role="alert" className="git-error">
                  仓库已移出，请关闭后重新选择。
                </div>
              )}
              {error ? (
                <GitFailure key={error.message} error={error} />
              ) : (
                (repo?.error || saveError || info?.busy || (info && info.branch !== repo?.branch)) && (
                  <div className="git-error" role="alert">
                    <AlertTriangle size={16} />
                    {repo?.error ||
                      saveError ||
                      (info?.busy ? '有未完成的 Git 操作或锁，请先处理再刷新。' : '当前分支已改变，请刷新。')}
                  </div>
                )
              )}
              {altered && (
                <div className="git-error" role="alert">
                  改动、提交说明或推送目标已变化。请返回修改，重新预览后再提交。
                </div>
              )}
              {content}
              {commitForm}
              {branchForm}
              {history}
            </fieldset>
          </div>
          <footer>
            <span className="hint" role="status">
              {busy ||
                (sample ? (
                  '示例只供预览，添加本地仓库后即可操作'
                ) : mode === 'mr' ? (
                  pending ? (
                    '仅发起审批，不会自动合并'
                  ) : (
                    '核对目标和提交后再创建'
                  )
                ) : pending ? (
                  '确认前请暂停 AI 写入'
                ) : mode === 'commit' ? (
                  '已勾选 ' +
                  picks.length +
                  ' / ' +
                  files.length +
                  ' 个文件' +
                  (partialCount ? ' · 部分选取 ' + partialCount + ' 块' : '')
                ) : mode === 'history' ? (
                  <>
                    <span className="log-hint">↑ ↓ 切换提交 · ⌘ F 搜索已加载记录 · 时间按本机显示</span>
                    <span className="comparison-hint">
                      ↑ ↓ 切换差异文件 · ⌘ F 筛选差异文件 · Esc 返回历史
                    </span>
                  </>
                ) : mode === 'branches' && !create ? (
                  '切换前请先处理未提交和未跟踪的文件'
                ) : (
                  '预览后再确认执行'
                ))}
            </span>
            <span className="grow" />
            {pending ? (
              <>
                <button className="outline" disabled={working} onClick={backToForm}>
                  {pending.action.kind === 'mergeRequest' ? '修改目标分支' : '返回修改'}
                </button>
                {conflict && pending.plan.blocked && pending.plan.files.length > 0 && (
                  <ConflictFeedback context={conflict} sample={sample} disabled={working || !valid} />
                )}
                {conflict && !!pending.plan.conflicts?.length && (
                  <button className="primary" disabled={working || !valid} onClick={() => setEditor(pending)}>
                    解决冲突
                    <ArrowRight size={15} />
                  </button>
                )}
                {!pending.plan.blocked && (
                  <button
                    className="primary"
                    onClick={execute}
                    disabled={!valid || working || approved === null}
                  >
                    确认{pushLabel(pending.action, pending.plan)}
                  </button>
                )}
              </>
            ) : (
              <>
                {fromBranches && (
                  <button className="outline" disabled={working} onClick={returnToBranches}>
                    <ArrowLeft size={15} />
                    返回分支
                  </button>
                )}
                {(mode === 'commit' || (mode === 'branches' && !create)) && (
                  <button className="outline" disabled={working} onClick={close}>
                    返回审阅
                  </button>
                )}
                {mode === 'push' && pushed && !!receipt && (
                  <button className="outline" disabled={working} onClick={() => go('mr')}>
                    创建 GitLab MR
                  </button>
                )}
                {action?.kind === 'commit' && (
                  <>
                    {info && info.remotes.length > 1 && (
                      <select
                        className="combined-remote"
                        aria-label="提交并推送的远端"
                        value={activeRemote}
                        disabled={working}
                        onChange={(e) => changeRemote(e.target.value)}
                      >
                        {info.remotes.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      className="outline"
                      title={
                        activeRemote ? '预览提交并推送到 ' + activeRemote + '/' + destination : '请先配置远端'
                      }
                      disabled={!activeRemote || !destination.trim() || !enabled || !valid || working}
                      onClick={() =>
                        preview({
                          ...action,
                          kind: 'commitAndPush',
                          remote: activeRemote,
                          target: destination,
                        })
                      }
                    >
                      <Upload size={15} />
                      预览提交并推送
                    </button>
                  </>
                )}
                {action && (
                  <button
                    className="primary"
                    disabled={!enabled || !valid || working}
                    onClick={() => preview(action)}
                  >
                    预览{action.kind === 'mergeRequest' ? ' MR' : names[action.kind]} <ArrowRight size={15} />
                  </button>
                )}
              </>
            )}
          </footer>
        </>
      )}
      <ResizeHandle pane={editor ? 'mergeWidth' : 'gitWidth'} />
      <ResizeHandle pane={editor ? 'mergeHeight' : 'gitHeight'} />
    </dialog>
  )
}
function Flow({ from, to, copyBranches }: { from: string; to: string; copyBranches?: boolean }) {
  return (
    <div className="git-flow">
      <span>
        <GitBranch size={16} />
        {from}
        {copyBranches && <BranchCopy name={from} label="复制源分支名" />}
      </span>
      <ArrowRight size={17} />
      <span>
        {to}
        {copyBranches && <BranchCopy name={to} label="复制目标分支名" />}
      </span>
    </div>
  )
}
