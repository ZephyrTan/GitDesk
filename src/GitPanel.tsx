import { notify, gitResult } from './toast'
import { present } from './ToastHost'
import { failureOf, type Failure } from './gitError'
import { GitFailure } from './GitFailure'
import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowRight,
  ScanSearch,
  TextSelect,
  Sparkles,
  CheckCircle2,
  ChevronRight,
  CloudDownload,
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
import { BranchPicker, BranchSelect } from './BranchPicker'
import { ResizeHandle } from './ResizeHandle'
import { ModelSettings } from './ModelSettings'
import { name, type Item, type Note, type Review, type CommitAi } from './model'
import {
  candidates,
  bulkEligible,
  folderSelection,
  selectedFiles,
  names,
  shortRef,
  switchChoices,
  mockInfo,
  mockPlan,
  mrDraft,
  confirmationFor,
  type MrDraft,
  type Receipt,
  type Action,
  type Info,
  type GitEntry,
  type Plan,
  type Revision,
} from './git'
import { MergeRequest, MrMessage } from './MergeRequest'
import './git.css'
import { ConflictFeedback } from './ConflictFeedback'
import { ConflictEditor } from './ConflictEditor'
import { fileTree } from './tree'
import { FileTree, indent } from './FileTree'
import { BlockPicker } from './BlockPicker'
import type { BlockSelection, Candidate } from './git'
import { AiWriter } from './AiWriter'

const sections = [
  ['commit', '提交', GitCommitHorizontal],
  ['push', '推送', Upload],
  ['mr', 'GitLab MR', GitPullRequest],
  ['branches', '分支', GitBranch],
  ['merge', '合并', GitMerge],
  ['history', '历史', History],
  ['fetch', '获取远端', CloudDownload],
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
  commitAi?: CommitAi
  setCommitAi: (value: CommitAi | undefined) => void
  reviews: Review[]
  all: Item[]
  notes: Note[]
  sample: boolean
  entry?: GitEntry
  initialPath: string
  close: () => void
  review: (x: Item, scope?: string) => void
  refresh: () => Promise<void>
  saved: () => Promise<void>
  saveError: string
}
function Changes({ commits, select }: { commits: Revision[]; select?: (sha: string) => void }) {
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
          <small>{c.date}</small>
          {select && (
            <button onClick={() => select(c.id)}>
              挑选 <ChevronRight size={13} />
            </button>
          )}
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
  return (
    <div className="git-content">
      {action.kind === 'mergeRequest' ? (
        <>
          <div className="git-caption">创建 MR 预览{plan.protect && ' · 目标是重要分支'}</div>
          <h3>{action.title}</h3>
          <div className="mr-destination">
            <Flow from={plan.branch} to={plan.target} />
            <small>{sample ? '示例项目' : plan.summary}</small>
          </div>
          {action.description && <div className="git-message">{action.description}</div>}
          <p>创建后可能触发 GitLab 通知和 CI。请在 GitLab 中完成审批与合并。</p>
        </>
      ) : (
        <>
          <div className="git-caption">{names[action.kind]}预览</div>
          <h3>{plan.summary || plan.target}</h3>
        </>
      )}
      {action.kind === 'resolve' && (
        <>
          <Flow from={shortRef(action.source)} to={plan.branch} />
          <div className="git-label">已处理的冲突 · 展开核对最终内容</div>
          {action.files.map((f) => (
            <details key={f.path} className="rc-summary">
              <summary>
                {f.path} · {f.content === null ? '删除' : f.content === '' ? '保留为空文件' : '保留'}
              </summary>
              <pre className="ai-diff">{f.content ?? '删除此文件'}</pre>
            </details>
          ))}
        </>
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
            {action.kind === 'commitAndPush' ? '已有待推提交' : '相关提交'} · 最多显示最近 40 条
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
        <label className="git-field git-guard">
          当前是重要分支，输入 {plan.branch} 确认
          <input
            autoComplete="off"
            value={confirmation}
            placeholder={plan.branch}
            onChange={(e) => setConfirmation(e.target.value)}
          />
        </label>
      )}
    </div>
  )
}
export function GitPanel({
  drafts,
  commitAi,
  setCommitAi,
  reviews,
  all,
  notes,
  sample,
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
    [create, setCreate] = useState(false)
  const [scope, setScope] = useState(entry?.file)
  const [editTarget, setEditTarget] = useState(false)
  const [mrEdits, setMrEdits] = useState<Partial<MrDraft>>({})
  const mr = useMemo(() => mrDraft(info, mrEdits), [info, mrEdits])
  const [pushed, setPushed] = useState(false)
  const draftKey = JSON.stringify([root, repo?.branch, repo?.base, scope])
  const [, redraw] = useState(0)
  const [ai, showAi] = useState<'commit' | 'review'>()
  const [picker, pickBlocks] = useState<Candidate>()
  const [editor, setEditor] = useState<{ plan: Plan; action: Action }>()
  const { message, selected, generatedFor, parts } = drafts.get(draftKey) ?? {
    parts: undefined,
    message: '',
    selected: new Set<string>(scope ? [scope] : []),
  }
  function setMessage(value: string, origin?: string) {
    drafts.set(draftKey, { selected, parts, message: value, generatedFor: origin })
    redraw((x) => x + 1)
  }
  function choose(value: Set<string>, nextParts = new Map(parts)) {
    for (const key of nextParts.keys()) if (!value.has(key)) nextParts.delete(key)
    drafts.set(draftKey, { message, selected: value, generatedFor, parts: nextParts })
    redraw((x) => x + 1)
  }
  const [pending, setPending] = useState<{ plan: Plan; action: Action }>(),
    [confirmation, confirm] = useState('')
  const [busy, setBusy] = useState(''),
    [error, setError] = useState<Failure | null>(null),
    [receipt, setReceipt] = useState('')
  const [reload, bump] = useState(0)
  const [historyRef, historyFrom] = useState('')
  const files = useMemo(() => {
    const list = candidates(all, root, notes)
    return scope ? list.filter((f) => f.id === scope) : list
  }, [all, root, notes, scope])
  useEffect(() => {
    setMrEdits({})
  }, [repo?.branch])
  const tree = useMemo(() => fileTree(files, (f) => f.item.file.path, bulkEligible), [files])
  const folder = useMemo(() => folderSelection(tree.files, selected), [tree, selected])
  const ready = useMemo(() => files.filter(bulkEligible), [files])
  const picks = useMemo(() => selectedFiles(files, selected, parts), [files, selected, parts])
  const partialCount = picks.reduce((sum, f) => sum + (f.blocks?.ids.length ?? 0), 0)
  const allPicked = !!picks.length && ready.every((f) => selected.has(f.id))
  const fingerprint = JSON.stringify([info?.head, picks])
  const stale = !!generatedFor && generatedFor !== fingerprint
  const branch = info?.branch || repo?.branch || ''
  const valid = !!info && !!repo && !repo.error && !saveError && !info.busy && info.branch === repo.branch
  const working = !!busy || !repo
  const other = useMemo(() => info?.refs.filter((r) => r !== 'refs/heads/' + branch) ?? [], [info, branch])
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
  const activeRemote = info?.remotes.includes(remote)
    ? remote
    : info?.remotes.includes('origin')
      ? 'origin'
      : info?.remotes[0] || ''
  useEffect(() => {
    const modal = box.current!
    const dismissDialog = present(modal)
    return dismissDialog
  }, [])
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
        const data = sample
          ? mockInfo(repo)
          : await invoke<Info>('git_info', { path: root, source: historyRef })
        if (!canceled) setInfo(data)
      } catch (e) {
        if (!canceled) {
          setError(failureOf(e))
          notify('仓库状态读取失败，请查看 Git 操作提示', 'error')
          setInfo(undefined)
        }
      } finally {
        if (!canceled) setBusy('')
      }
    })()
    return () => {
      canceled = true
    }
  }, [root, historyRef, reload, repo?.error])
  function changeRemote(next: string) {
    setRemote(next)
    setReceipt('')
    setPushed(false)
    setMrEdits({})
  }
  function go(view: View) {
    setEditTarget(false)
    setMode(view)
    setSource('')
    setTarget('')
    historyFrom('')
    setCreate(false)
    setPending(undefined)
    confirm('')
    setError(null)
    setReceipt('')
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
    lock.current = true
    setBusy(
      action.kind === 'mergeRequest'
        ? '正在核对 GitLab 分支和已有 MR…'
        : action.kind === 'push' || action.kind === 'commitAndPush'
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
      setPending({ plan, action })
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
  const approved = pending ? confirmationFor(pending.action, pending.plan, confirmation) : null
  async function execute() {
    if (sample || working || lock.current || !pending || approved === null || !valid) return
    lock.current = true
    setBusy('正在' + names[pending.action.kind] + '…')
    setError(null)
    try {
      const { message: receiptText, pushError } = await invoke<Receipt>('git_execute', {
        token: pending.plan.token,
        confirmation: approved,
      })
      const combined = pending.action.kind === 'commitAndPush'
      setPushed((pending.action.kind === 'push' || combined) && !pushError)
      if (pushError) setError(failureOf(pushError))
      if (pending.action.kind === 'commit' || combined) {
        drafts.delete(draftKey)
        setScope(undefined)
      }
      setSource('')
      setTarget('')
      historyFrom('')
      if (pending.action.kind === 'mergeRequest') setMrEdits({})
      setReceipt(receiptText)
      const result = gitResult(names[pending.action.kind], receiptText, pushError)
      notify(result.text, result.tone, 'git')
      if (['commit', 'commitAndPush', 'merge', 'resolve', 'cherryPick'].includes(pending.action.kind))
        setMode('push')
      else if (pending.action.kind === 'fetch') setMode('merge')
      else if (['create', 'switch'].includes(pending.action.kind)) setMode('branches')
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
      setPending(undefined)
      setEditor(undefined)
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
        : mode === 'push' || mode === 'fetch'
          ? { kind: mode, remote: activeRemote }
          : mode === 'merge'
            ? { kind: 'merge', source }
            : mode === 'branches' && create
              ? { kind: 'create', name: target.trim() }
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
            : !!activeRemote)
  let content: ReactNode
  if (pending)
    content = <Preview {...pending} sample={sample} confirmation={confirmation} setConfirmation={confirm} />
  else if (mode === 'commit')
    content = (
      <div className="git-content commit-body">
        <div className="git-heading">
          <h3>{scope ? '仅提交此文件' : '选择提交文件'}</h3>
          <span className="grow" />
          <button
            className="review-trigger"
            title="核对脱敏差异后，交给当前模型审阅"
            disabled={!picks.length || working || !valid || sample}
            onClick={() => showAi('review')}
          >
            <ScanSearch size={14} />
            AI 审阅
          </button>
          {scope ? (
            <button onClick={() => setScope(undefined)}>查看全部改动</button>
          ) : (
            <button
              disabled={!ready.length && !picks.length}
              onClick={() =>
                choose(allPicked ? new Set() : new Set([...selected, ...ready.map((c) => c.id)]))
              }
            >
              {allPicked ? '清空选择' : '全选可提交项'} · {ready.length}
            </button>
          )}
        </div>
        {files.length > 0 && (
          <small>
            {files.some((f) => f.hasNote)
              ? '有未解决批注的文件需逐个勾选。'
              : '勾选整份文件，或选择要提交的代码块。'}
            {!scope && (repo?.files.length ?? 0) > files.length ? '已提交的分支改动不重复列入。' : ''}
          </small>
        )}
        <div className="git-files">
          {!files.length && (
            <div className="git-empty">
              {scope
                ? '文件已变化或已提交，请返回刷新。'
                : '没有未提交的文件。已有本地提交可在「推送」中核对。'}
            </div>
          )}
          <FileTree
            key={draftKey}
            tree={tree}
            limit={150}
            count={(dir) => folder(dir).total + ' / ' + (dir.end - dir.start) + ' 已选'}
            checkbox={(dir) => {
              const state = folder(dir)
              return (
                <input
                  type="checkbox"
                  aria-label={'选择目录 ' + dir.path}
                  title={'选择目录 ' + dir.path + ' 下的 ' + dir.ready + ' 个文件'}
                  ref={(el) => {
                    if (el) el.indeterminate = state.mixed
                  }}
                  checked={state.checked && !state.mixed}
                  disabled={!dir.ready}
                  onChange={() => choose(state.toggle())}
                />
              )
            }}
            renderFile={(candidate, depth) => {
              const { item, id, reason, label, hasNote } = candidate
              const f = item.file
              const part = parts?.get(id)
              const canSplit =
                !reason &&
                !sample &&
                f.head &&
                (f.staged ? f.indexMode : f.mode) === f.headMode &&
                ['100644', '100755'].includes(f.headMode)
              return (
                <div
                  style={{ paddingLeft: indent(depth) }}
                  className={'git-file ' + (selected.has(id) && !reason ? 'chosen' : '')}
                  key={id}
                >
                  <label title={f.path}>
                    <input
                      type="checkbox"
                      aria-label={f.path}
                      disabled={!!reason}
                      ref={(el) => {
                        if (el) el.indeterminate = !!part
                      }}
                      checked={!reason && selected.has(id)}
                      onChange={() => {
                        const next = new Set(selected)
                        if (next.has(id)) next.delete(id)
                        else next.add(id)
                        choose(next)
                      }}
                    />
                    <b className={f.kind}>{f.kind}</b>
                    <span>{name(f.path)}</span>
                  </label>
                  <small>{label}</small>
                  {canSplit ? (
                    <button
                      className={'pick-blocks' + (part ? ' partial' : '')}
                      title={'选择代码块 · ' + f.path}
                      disabled={working || !valid}
                      onClick={() => pickBlocks(candidate)}
                    >
                      <TextSelect size={13} />
                      {part ? part.ids.length + ' / ' + part.total + ' 块' : '选代码块'}
                    </button>
                  ) : (
                    !sample && (
                      <span className="whole-file" title="按整份文件提交">
                        整份文件
                      </span>
                    )
                  )}
                  <button
                    className={reason || hasNote ? 'needs' : ''}
                    onClick={() => review(item, scope)}
                    title={reason || '返回查看差异'}
                  >
                    {f.issue
                      ? f.kind === '!'
                        ? '存在冲突'
                        : '查看原因'
                      : hasNote
                        ? '有批注'
                        : item.complete
                          ? '已审阅'
                          : item.changed
                            ? '待复审'
                            : item.approved
                              ? '暂存待审'
                              : '未审阅'}
                    <ChevronRight size={13} />
                  </button>
                </div>
              )
            }}
          />
        </div>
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
            placeholder="简要说明这次修改了什么、为什么修改"
            maxLength={4000}
          />
        </div>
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
        <small>有暂存时从暂存区选取，否则从工作区选取。未选改动保留在原处。</small>
      </div>
    )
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
  else if (mode === 'push' || mode === 'fetch')
    content = (
      <div className="git-content">
        <h3>{mode === 'push' ? '推送当前分支' : '获取远端分支'}</h3>
        {info?.remotes.length ? (
          <>
            <label className="git-field">
              远端仓库
              <select value={activeRemote} onChange={(e) => changeRemote(e.target.value)}>
                {info.remotes.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <Flow
              from={mode === 'push' ? branch : activeRemote}
              to={activeRemote + '/' + (mode === 'push' ? branch : '*')}
            />
            <p>
              {mode === 'push'
                ? '确认推送时，远端没有同名分支就自动创建。已有分支只做快进更新。'
                : '更新本地远端分支引用，不切换分支、不合并、不删除旧引用。'}
            </p>
            {mode === 'push' && !!info.history.length && (
              <>
                <div className="git-label">当前分支最近提交</div>
                <Changes commits={info.history.slice(0, 4)} />
              </>
            )}
          </>
        ) : (
          <div className="git-empty">仓库没有可用的远端。请先为它配置 Git remote。</div>
        )}
      </div>
    )
  else if (mode === 'branches')
    content = (
      <div className="git-content">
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
            <Flow from={branch} to={target || '选择目标'} />
            <p>将从当前 HEAD 创建并切换，现有改动随工作区保留。</p>
          </>
        ) : (
          <BranchPicker
            key={root}
            info={info}
            disabled={working || !valid}
            onPreview={(source) => preview({ kind: 'switch', source })}
          />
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
  else
    content = (
      <div className="git-content">
        <RefPicker
          label="查看提交历史"
          refs={other}
          value={historyRef}
          onChange={(s) => {
            historyFrom(s)
            setError(null)
          }}
          placeholder={'当前分支 · ' + branch}
        />
        <p>最近 40 条提交。可将单个普通提交挑选到当前分支 {branch}。</p>
        {info?.history.length ? (
          <Changes
            commits={info.history}
            select={valid ? (sha) => preview({ kind: 'cherryPick', sha }) : undefined}
          />
        ) : (
          <div className="git-empty">没有提交可显示</div>
        )}
      </div>
    )
  return (
    <dialog
      className={editor ? 'git-panel resolving' : 'git-panel'}
      ref={box}
      onCancel={(e) => {
        e.preventDefault()
        if (!lock.current && !editor && !ai && !picker) close()
      }}
    >
      {editor && editor.action.kind === 'merge' && editor.plan.conflicts ? (
        <ConflictEditor
          files={editor.plan.conflicts}
          context={{
            path: root,
            branch: editor.plan.branch,
            head: editor.plan.head,
            original: editor.plan.token,
            source: editor.action.source,
          }}
          saved={saved}
          source={shortRef(editor.action.source)}
          busy={busy}
          error={error?.message ?? ''}
          sample={sample}
          exit={() => {
            setEditor(undefined)
            setError(null)
          }}
          preview={(files) => {
            if (editor.action.kind === 'merge')
              void preview({
                kind: 'resolve',
                files,
                source: editor.action.source,
                original: editor.plan.token,
              })
          }}
          confirmation={
            pending?.action.kind === 'resolve' ? (
              <>
                <header>
                  <GitMerge size={17} />
                  <h2>确认合并范围</h2>
                  <span className="grow" />
                  <span className="hint">仅在本地合并</span>
                </header>
                {content}
                {error && <GitFailure key={error.message} error={error} />}
                <footer>
                  <span className="hint">{busy || '请暂停 AI 写入，确认后将创建合并提交。'}</span>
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
                      确认合并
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
              {branch || '读取中'}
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
                <button key={key} disabled={working} aria-pressed={mode === key} onClick={() => go(key)}>
                  <Icon size={17} />
                  {label}
                </button>
              ))}
              <ResizeHandle pane="operations" />
              <span className="grow" />
              <small>
                {sample ? '示例模式' : info?.head ? 'HEAD  ' + info.head.slice(0, 8) : '本地仓库'}
              </small>
            </div>
            <div className="git-right">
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
              {content}
            </div>
          </div>
          <footer>
            <span className="hint" role="status">
              {busy ||
                (sample
                  ? '示例只供预览，添加本地仓库后即可操作'
                  : mode === 'mr'
                    ? pending
                      ? '仅发起审批，不会自动合并'
                      : '核对目标和提交后再创建'
                    : pending
                      ? '确认前请暂停 AI 写入'
                      : mode === 'commit'
                        ? '已勾选 ' +
                          picks.length +
                          ' / ' +
                          files.length +
                          ' 个文件' +
                          (partialCount ? ' · 部分选取 ' + partialCount + ' 块' : '')
                        : mode === 'history'
                          ? '挑选前会检查冲突'
                          : mode === 'branches' && !create
                            ? '切换前请先处理未提交和未跟踪的文件'
                            : '预览后再确认执行')}
            </span>
            <span className="grow" />
            {pending ? (
              <>
                <button
                  className="outline"
                  disabled={working}
                  onClick={() => {
                    setEditTarget(pending.action.kind === 'mergeRequest')
                    setPending(undefined)
                    confirm('')
                  }}
                >
                  {pending.action.kind === 'mergeRequest' ? '修改目标分支' : '返回修改'}
                </button>
                {pending.action.kind === 'merge' && pending.plan.blocked && pending.plan.files.length > 0 && (
                  <ConflictFeedback
                    context={{
                      path: root,
                      head: pending.plan.head,
                      branch: pending.plan.branch,
                      source: pending.action.source,
                      original: pending.plan.token,
                    }}
                    sample={sample}
                    disabled={working || !valid}
                  />
                )}
                {pending.action.kind === 'merge' && !!pending.plan.conflicts?.length && (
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
                    确认{names[pending.action.kind]}
                  </button>
                )}
              </>
            ) : (
              <>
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
                        activeRemote
                          ? '预览提交并推送到 ' + activeRemote + '/' + branch + '，远端无同名分支时自动创建'
                          : '请先配置远端'
                      }
                      disabled={!activeRemote || !enabled || !valid || working}
                      onClick={() => preview({ ...action, kind: 'commitAndPush', remote: activeRemote })}
                    >
                      <Upload size={15} />
                      提交并推送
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
function Flow({ from, to }: { from: string; to: string }) {
  return (
    <div className="git-flow">
      <span>
        <GitBranch size={16} />
        {from}
      </span>
      <ArrowRight size={17} />
      <span>{to}</span>
    </div>
  )
}
