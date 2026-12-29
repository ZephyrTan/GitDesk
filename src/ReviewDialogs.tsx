import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  ClipboardCheck,
  Copy,
  MessageSquare,
  PenLine,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { Modal } from './Modal'
import { FileGlyph } from './FileGlyph'
import { name, type Item, type Note, type assess } from './model'
import './reviewDialogs.css'

type Edit = { kind: 'edit'; id: string; body: string } | { kind: 'remove'; id: string }
type NotesProps = {
  records: Note[]
  current?: string
  open: number
  close: () => void
  save: (note: Note, remove?: boolean) => void
  locate: (n: Note) => void
  copy: () => void
}
export function ReviewNotes({ records, open, current, save, locate, copy, close }: NotesProps) {
  const [edit, setEdit] = useState<Edit>()
  const origin = useRef<HTMLButtonElement | null>(null)
  const list = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (edit || !origin.current) return
    const target = origin.current.isConnected
      ? origin.current
      : (list.current?.querySelector<HTMLButtonElement>('.note .link') ?? list.current)
    origin.current = null
    target?.focus()
  }, [edit])
  function begin(button: HTMLButtonElement, next: Edit) {
    origin.current = button
    setEdit(next)
  }
  const [scope, filter] = useState('all')
  const [limit, more] = useState(50)
  const rows = records.filter((n) => scope === 'all' || (scope === 'here' ? n.key === current : !n.resolved))
  const here = records.reduce((i, n) => i + Number(n.key === current), 0)
  function finish() {
    if (edit) setEdit(undefined)
    else close()
  }
  return (
    <Modal title={'反馈给 AI · ' + open + ' 条待处理'} className="review-dialog" close={finish}>
      {!!records.length && (
        <div className="review-tabs">
          {(
            [
              ['all', '全部', records.length],
              ['open', '待处理', open],
              ['here', '当前文件', here],
            ] as const
          ).map(([key, title, count]) => (
            <button
              key={key}
              disabled={!!edit}
              aria-pressed={scope === key}
              onClick={() => {
                filter(key)
                more(50)
              }}
            >
              {title} {count}
            </button>
          ))}
        </div>
      )}
      <article tabIndex={-1} ref={list}>
        {!rows.length && (
          <div className="review-empty">
            <MessageSquare size={28} />
            {!records.length ? '点击代码行号添加批注，之后可以在这里一起复制。' : '这里没有批注。'}
          </div>
        )}
        {rows.slice(0, limit).map((n) => {
          const editing = edit?.id === n.id ? edit : undefined
          const disabled = !!edit && !editing
          function apply() {
            if (editing?.kind === 'edit' && editing.body.trim()) save({ ...n, body: editing.body.trim() })
            else if (editing?.kind === 'remove') save(n, true)
            else return
            setEdit(undefined)
          }
          return (
            <div className={'note' + (n.resolved ? ' resolved' : '')} key={n.id}>
              <div className="grow">
                <button
                  disabled={!!edit}
                  className="link"
                  onClick={() => locate(n)}
                  title={'定位到 ' + n.path}
                >
                  {name(n.root)} / {n.path}
                </button>
                <small>
                  {n.branch} · {n.location}
                  {n.resolved ? ' · 已解决' : ''}
                </small>
                {editing?.kind === 'edit' ? (
                  <textarea
                    autoFocus
                    aria-label="修改批注"
                    maxLength={4000}
                    value={editing.body}
                    onChange={(e) => setEdit({ ...editing, body: e.target.value })}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        apply()
                      }
                    }}
                  />
                ) : (
                  <p>{n.body}</p>
                )}
                {editing && (
                  <div className="note-confirm">
                    {editing.kind === 'remove' && <span>确定移除这条批注？</span>}
                    <span className="grow" />
                    <button className="outline" autoFocus={editing.kind === 'remove'} onClick={finish}>
                      取消
                    </button>
                    <button
                      className={editing.kind === 'edit' ? 'primary' : 'remove-note'}
                      disabled={editing.kind === 'edit' && !editing.body.trim()}
                      onClick={apply}
                    >
                      {editing.kind === 'edit' ? '保存修改' : '确认移除'}
                    </button>
                  </div>
                )}
              </div>
              <div className="note-controls" hidden={!!editing}>
                <button
                  className="resolve"
                  disabled={disabled}
                  onClick={() => save({ ...n, resolved: !n.resolved })}
                >
                  {n.resolved ? '重新打开' : '标为解决'}
                </button>
                <button
                  className="icon"
                  title="编辑批注"
                  disabled={disabled}
                  onClick={(event) => begin(event.currentTarget, { kind: 'edit', id: n.id, body: n.body })}
                >
                  <PenLine size={15} />
                </button>
                <button
                  className="icon"
                  title="移除批注"
                  disabled={disabled}
                  onClick={(event) => begin(event.currentTarget, { kind: 'remove', id: n.id })}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          )
        })}
        {rows.length > limit && (
          <button className="more" onClick={() => more((n) => n + 50)}>
            显示更多批注
          </button>
        )}
      </article>
      <footer>
        <span className="hint">复制全部 {open} 条待处理批注及位置，不含代码</span>
        <button className="primary" disabled={!open || !!edit} onClick={copy}>
          <Copy size={16} />
          复制反馈
        </button>
      </footer>
    </Modal>
  )
}

type CheckProps = {
  gate: ReturnType<typeof assess>
  all: Item[]
  stamp: string
  paused: number
  notes: number
  sample: boolean
  checking: boolean
  available: boolean
  close: () => void
  jump: (x: Item, stage: boolean, clear: boolean) => void
  commit: () => void
  showNotes: () => void
}
export function Precheck({
  gate,
  all,
  stamp,
  paused,
  notes,
  sample,
  checking,
  available,
  close,
  jump,
  commit,
  showNotes,
}: CheckProps) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [limit, more] = useState(75)
  const pending = useMemo(() => all.filter((x) => !x.complete || x.file.unstaged || x.file.staged), [all])
  const untracked = useMemo(() => all.filter((x) => x.file.kind === 'U'), [all])
  const rows =
    filter === 'staged'
      ? gate.staged
      : filter === 'unchecked'
        ? gate.unchecked
        : filter === 'new'
          ? untracked
          : filter === 'review'
            ? gate.pending
            : pending
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? rows.filter((x) => (name(x.repo.root) + '/' + x.file.path).toLowerCase().includes(q)) : rows
  }, [rows, query])
  const title = gate.errors.length
    ? '有仓库未读取，检查结果不完整'
    : !all.length
      ? '工作区干净'
      : gate.clear
        ? '当前暂存内容已核对'
        : gate.unchecked.length
          ? '有暂存内容待核对'
          : !gate.staged.length
            ? '没有暂存文件，可直接勾选工作区改动'
            : '请核对提交范围'
  return (
    <Modal
      title={sample ? '提交前检查 · 示例' : '提交前检查'}
      className="review-dialog precheck"
      close={close}
    >
      {checking ? (
        <div className="git-empty" role="status">
          重新读取工作中的仓库…
        </div>
      ) : (
        <>
          <div className="check-summary">
            <ClipboardCheck size={21} />
            <div>
              <h3>{title}</h3>
              <small>
                {sample ? '示例数据' : '检查于 ' + (stamp || '本次打开')} · 不含暂放项目
                {paused ? '（' + paused + ' 个）' : ''}
              </small>
            </div>
            <span className="grow" />
            {!!notes && (
              <button className="outline" onClick={showNotes}>
                <MessageSquare size={14} />
                {notes} 条待处理
              </button>
            )}
          </div>
          <div className="review-tabs" role="group" aria-label="检查范围">
            {(
              [
                ['all', '全部', pending.length],
                ['review', '待审', gate.pending.length],
                ['staged', '已暂存', gate.staged.length],
                ['unchecked', '暂存待审', gate.unchecked.length],
                ['new', '未跟踪', untracked.length],
              ] as const
            ).map(([key, title, count]) => (
              <button
                key={key}
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key)
                  more(75)
                }}
              >
                {title} {count}
              </button>
            ))}
            <label className="search">
              <Search size={13} />
              <input
                aria-label="搜索检查结果"
                placeholder="搜索文件"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  more(75)
                }}
              />
              {query && (
                <button aria-label="清空搜索" onClick={() => setQuery('')}>
                  <X size={12} />
                </button>
              )}
            </label>
          </div>
          <article key={filter + query}>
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
            {!visible.length && <div className="git-empty">{query ? '没有匹配项' : '该范围没有文件'}</div>}
            {visible.slice(0, limit).map((x) => (
              <button
                className="audit"
                key={x.key}
                onClick={() => jump(x, x.file.staged && !x.indexOk, true)}
              >
                <FileGlyph path={x.file.path} />
                <span>
                  <small>{name(x.repo.root)} / </small>
                  {x.file.path}
                </span>
                <b>
                  {[
                    x.file.issue ? (x.file.kind === '!' ? '冲突' : '无法读取') : !x.approved ? '待审' : '',
                    x.file.staged ? (x.indexOk ? '暂存已审' : '暂存待审') : '',
                    x.file.kind === 'U' ? '未跟踪' : x.file.unstaged ? '有未暂存改动' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </b>
                <ChevronRight size={13} />
              </button>
            ))}
            {visible.length > limit && (
              <button className="more" onClick={() => more((n) => n + 75)}>
                显示更多 · {limit} / {visible.length}
              </button>
            )}
          </article>
        </>
      )}
      <footer>
        <span className="hint">审阅进度供参考，可以直接勾选提交。</span>
        <button className="outline" onClick={close}>
          返回审阅
        </button>
        <button className="primary" disabled={checking || !available} onClick={commit}>
          去提交
          <ArrowRight size={15} />
        </button>
      </footer>
    </Modal>
  )
}
