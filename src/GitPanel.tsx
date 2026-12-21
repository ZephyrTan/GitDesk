import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowRight,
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
import { BranchPicker } from './BranchPicker'
import { SidebarHandle } from './SidebarHandle'
import { ModelSettings } from './ModelSettings'
import { name, type Item, type Note, type Review, type CommitAi } from './model'
import {
  candidates,
  bulkEligible,
  folderSelection,
  selectedFiles,
  names,
  shortRef,
  mockInfo,
  mockPlan,
  mrDraft,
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
export type CommitDraft = { message: string; selected: Set<string>; generatedFor?: string }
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
  return (
    <label className="git-field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {refs.map((r) => (
          <option value={r} key={r}>
            {r.startsWith('refs/remotes/') ? '远端' : '本地'} · {shortRef(r)}
          </option>
        ))}
      </select>
    </label>
  )
}
function guardBranch(action: Action, plan: Plan) {
  return action.kind === 'mergeRequest' ? plan.target : plan.branch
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
  const guard = guardBranch(action, plan)
  const [limit, more] = useState(150)
  return (
    <div className="git-content">
      <div className="git-caption">{names[action.kind]}预览</div>
      <h3>{plan.summary || plan.target}</h3>
      {action.kind === 'mergeRequest' && (
        <>
          <div className="git-message">
            <strong>{action.title}</strong>
            {action.description && '\n\n' + action.description}
          </div>
          <p>确认后在 GitLab.com 创建同项目合并请求，可能触发通知和 CI。审批与合并在 GitLab 进行。</p>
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
      {plan.protect && !plan.blocked && (
        <label className="git-field git-guard">
          {action.kind === 'mergeRequest' ? '目标是重要分支' : '当前是重要分支'}，输入 {guard} 确认
          <input
            autoComplete="off"
            value={confirmation}
            placeholder={guard}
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
  const [mrEdits, setMrEdits] = useState<Partial<MrDraft>>({})
  const mr = useMemo(() => mrDraft(info, mrEdits), [info, mrEdits])
  const [pushed, setPushed] = useState(false)
  const draftKey = JSON.stringify([root, repo?.branch, repo?.base, scope])
  const [, redraw] = useState(0)
  const [ai, showAi] = useState(false)
  const [editor, setEditor] = useState<{ plan: Plan; action: Action }>()
  const { message, selected, generatedFor } = drafts.get(draftKey) ?? {
    message: '',
    selected: new Set<string>(scope ? [scope] : []),
  }
  function setMessage(value: string, origin?: string) {
    drafts.set(draftKey, { selected, message: value, generatedFor: origin })
    redraw((x) => x + 1)
  }
  function choose(value: Set<string>) {
    drafts.set(draftKey, { message, selected: value, generatedFor })
    redraw((x) => x + 1)
  }
  const [pending, setPending] = useState<{ plan: Plan; action: Action }>(),
    [confirmation, confirm] = useState('')
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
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
  const picks = useMemo(() => selectedFiles(files, selected), [files, selected])
  const allPicked = !!picks.length && ready.every((f) => selected.has(f.id))
  const fingerprint = JSON.stringify([info?.head, picks])
  const stale = !!generatedFor && generatedFor !== fingerprint
  const branch = info?.branch || repo?.branch || ''
  const valid = !!info && !!repo && !repo.error && !saveError && !info.busy && info.branch === repo.branch
  const working = !!busy || !repo
  const other = info?.refs.filter((r) => r !== 'refs/heads/' + branch) ?? []
  const activeRemote = info?.remotes.includes(remote)
    ? remote
    : info?.remotes.includes('origin')
      ? 'origin'
      : info?.remotes[0] || ''
  useEffect(() => {
    const modal = box.current!
    modal.showModal()
    return () => modal.close()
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
          setError(String(e))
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
    setMode(view)
    setSource('')
    setTarget('')
    historyFrom('')
    setCreate(false)
    setPending(undefined)
    confirm('')
    setError('')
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
    setError('')
    setReceipt('')
    confirm('')
    try {
      await saved()
      const request = { path: root, branch, head: info.head, action }
      const plan = sample ? mockPlan(info, action) : await invoke<Plan>('git_preview', { request })
      setPending({ plan, action })
    } catch (e) {
      setError(String(e))
      await sync()
    } finally {
      setBusy('')
      lock.current = false
    }
  }
  async function execute() {
    if (sample || working || lock.current || !pending || pending.plan.blocked || !valid) return
    lock.current = true
    setBusy('正在' + names[pending.action.kind] + '…')
    setError('')
    try {
      const { message: receiptText, pushError } = await invoke<Receipt>('git_execute', {
        token: pending.plan.token,
        confirmation,
      })
      const combined = pending.action.kind === 'commitAndPush'
      setPushed((pending.action.kind === 'push' || combined) && !pushError)
      if (pushError) setError(pushError)
      if (pending.action.kind === 'commit' || combined) {
        drafts.delete(draftKey)
        setScope(undefined)
      }
      setSource('')
      setTarget('')
      historyFrom('')
      if (pending.action.kind === 'mergeRequest') setMrEdits({})
      setReceipt(receiptText)
      if (['commit', 'commitAndPush', 'merge', 'resolve', 'cherryPick'].includes(pending.action.kind))
        setMode('push')
      else if (pending.action.kind === 'fetch') setMode('merge')
      else if (['create', 'switch'].includes(pending.action.kind)) setMode('branches')
    } catch (e) {
      setError(String(e))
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
              : '可直接勾选，点右侧状态查看差异。'}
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
            renderFile={({ item, id, reason, label, hasNote }, depth) => {
              const f = item.file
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
              onClick={() => showAi(true)}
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
        {ai && info && (
          <AiWriter
            key={JSON.stringify([draftKey, fingerprint, commitAi])}
            model={commitAi?.enabled ? commitAi : undefined}
            request={{
              path: root,
              branch,
              head: info.head,
              action: { kind: 'commit', files: picks, message: '' },
            }}
            saved={saved}
            existing={message}
            close={() => showAi(false)}
            apply={(v) => {
              setMessage(v, fingerprint)
              showAi(false)
            }}
          />
        )}
        <small>每个勾选文件优先提交暂存版本，否则提交工作区版本。未勾选的文件保持原样。</small>
      </div>
    )
  else if (mode === 'mr')
    content = info?.remotes.length ? (
      <MergeRequest
        info={info}
        remote={activeRemote}
        setRemote={changeRemote}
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
                ? '预览时连接远端，核对同名分支和提交。不会强制推送。'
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
            <label className="git-field">
              新分支名
              <input
                placeholder="feature/order-check"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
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
            setError('')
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
        if (!lock.current && !editor && !ai) close()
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
          error={error}
          sample={sample}
          exit={() => {
            setEditor(undefined)
            setError('')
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
                {error && (
                  <div role="alert" className="git-error">
                    {error}
                  </div>
                )}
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
                      disabled={
                        !valid ||
                        working ||
                        (pending.plan.protect && confirmation !== guardBranch(pending.action, pending.plan))
                      }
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
                setError('')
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
                  className={key === 'mr' ? 'git-mr-tab' : undefined}
                  disabled={working}
                  aria-pressed={mode === key}
                  onClick={() => go(key)}
                >
                  <Icon size={17} />
                  {label}
                </button>
              ))}
              <SidebarHandle pane="operations" />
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
              {(error ||
                repo?.error ||
                saveError ||
                info?.busy ||
                (info && info.branch !== repo?.branch)) && (
                <div className="git-error" role="alert">
                  <AlertTriangle size={16} />
                  {error ||
                    repo?.error ||
                    saveError ||
                    (info?.busy ? '有未完成的 Git 操作或锁，请先处理再刷新。' : '当前分支已改变，请刷新。')}
                </div>
              )}
              {content}
            </div>
          </div>
          <footer>
            <span className="hint" role="status">
              {busy ||
                (sample
                  ? '示例只供预览，添加本地仓库后即可操作'
                  : pending
                    ? '确认前请暂停 AI 写入'
                    : mode === 'commit'
                      ? '已勾选 ' + picks.length + ' / ' + files.length + ' 个文件'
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
                    setPending(undefined)
                    confirm('')
                  }}
                >
                  返回修改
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
                    disabled={
                      !valid ||
                      working ||
                      (pending.plan.protect && confirmation !== guardBranch(pending.action, pending.plan))
                    }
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
                        activeRemote ? '预览提交并推送到 ' + activeRemote + '/' + branch : '请先配置远端'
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
                    预览{action.kind === 'mergeRequest' ? 'MR' : names[action.kind]} <ArrowRight size={15} />
                  </button>
                )}
              </>
            )}
          </footer>
        </>
      )}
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
