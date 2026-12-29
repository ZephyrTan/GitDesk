import { useMemo, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  Sparkles,
  RotateCcw,
  X,
} from 'lucide-react'
import {
  splitConflict,
  finished,
  hasMarkers,
  joinSides,
  type Conflict,
  type Edits,
  type Resolution,
} from './conflicts'
import { ConflictFeedback } from './ConflictFeedback'
import type { MergeContext } from './feedbackText'
import { ResizeHandle } from './ResizeHandle'
import { pushSides } from './git'
import { AiWriter } from './AiWriter'
import './resolve.css'

type Props = {
  context: MergeContext
  saved: () => Promise<void>
  files: Conflict[]
  source: string
  busy: string
  error: string
  sample: boolean
  exit: () => void
  preview: (files: Resolution[]) => void
  confirmation?: ReactNode
}
function Code({ value }: { value: string | null }) {
  return <pre>{value === null ? <em>此侧删除了文件</em> : value === '' ? <em>此侧内容为空</em> : value}</pre>
}
export function ConflictEditor({
  files,
  context,
  saved,
  source,
  busy,
  error,
  exit,
  preview,
  confirmation,
  sample,
}: Props) {
  const { branch } = context
  const layouts = useMemo(() => files.map(splitConflict), [files])
  const steps = useMemo(
    () => layouts.flatMap((l, i) => l.blocks.map((_, j) => ({ i, j, id: i + '-' + j }))),
    [layouts],
  )
  const [current, move] = useState(0)
  const [edits, setEdits] = useState<Edits>({})
  const [suggest, setSuggest] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [full, showFull] = useState(false)
  const [base, showBase] = useState(false)
  const { i, j, id } = steps[current]
  const layout = layouts[i],
    block = layout.blocks[j],
    edit = edits[id]
  const pending = steps.filter((s) => !edits[s.id]?.done)
  const complete = pending.length === 0
  const result = finished(layout, edits, i)
  const before = block.before.split('\n').slice(-5).join('\n')
  const after = (layout.blocks[j + 1]?.before ?? layout.tail).split('\n').slice(0, 4).join('\n')
  const value = edit ? edit.value : (block.base ?? '')
  const write = (text: string | null, done = true, reason?: string) =>
    setEdits((prev) => ({ ...prev, [id]: { value: text, done, reason } }))
  const go = (n: number) => {
    move(n)
    showFull(false)
    showBase(false)
    setDiscard(false)
  }
  const reset = () =>
    setEdits((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  const apply = () => {
    const answers = layouts.map((l, n) => finished(l, edits, n))
    if (answers.every((x): x is Resolution => !!x)) preview(answers)
  }
  const nextPending = steps.slice(current + 1).find((s) => !edits[s.id]?.done) ?? pending[0]
  const canJoin = block.ours !== null && block.theirs !== null && !!block.ours && !!block.theirs
  const rowCount = (text: string | null) => (text ?? '').replace(/\r?\n$/, '').split('\n').length
  const lines = Math.min(18, Math.max(1, rowCount(block.ours), rowCount(block.theirs), rowCount(value)))
  const change = (text: string, reason?: string) => {
    const newline = [block.ours, block.theirs, block.before].find((s) => s?.includes('\n'))?.includes('\r\n')
    write(newline ? text.replace(/\r?\n/g, '\r\n') : text, false, reason)
  }
  function side(which: 'ours' | 'theirs') {
    const left = which === 'ours'
    const raw = block[which]
    const title = left ? (context.push ? pushSides(context.push).left : branch) : source
    const label = raw === null ? '接受删除' : left ? '采用左侧' : '采用右侧'
    return (
      <div className={'rc-side ' + which}>
        <div className="rc-head">
          <b>{left ? (context.push ? '合入目标' : '当前分支') : '来源分支'}</b>
          <code title={title}>{title}</code>
        </div>
        <div className="rc-line">
          <button className="rc-accept" onClick={() => write(raw)}>
            {!left && <ArrowLeft size={14} />}
            {label}
            {left && <ArrowRight size={14} />}
          </button>
        </div>
        <div className="rc-body">
          <pre className="rc-context">{before}</pre>
          <div className="rc-change">
            <Code value={raw} />
          </div>
          <pre className="rc-context">{after}</pre>
        </div>
      </div>
    )
  }
  if (confirmation) return <>{confirmation}</>
  return (
    <>
      <header className="rc-top">
        <GitMerge size={18} />
        <h2>解决冲突</h2>
        <select
          aria-label="冲突文件"
          disabled={!!busy}
          value={i}
          onChange={(e) => go(steps.findIndex((s) => s.i === Number(e.target.value)))}
        >
          {layouts.map((file, k) => (
            <option key={file.path} value={k}>
              {pending.some((s) => s.i === k) ? '待处理' : '已解决'} · {file.path}
            </option>
          ))}
        </select>
        <span className="grow" />
        <span className="rc-count" role="status">
          {sample ? '示例 · ' : ''}已解决 {steps.length - pending.length} / {steps.length}
        </span>
        <button
          className="icon"
          title="退出冲突编辑器"
          disabled={!!busy}
          onClick={() => (Object.keys(edits).length ? setDiscard(true) : exit())}
        >
          <X size={17} />
        </button>
      </header>
      <div className="rc-tools" inert={!!busy}>
        <button title="上一处冲突" disabled={!current} onClick={() => go(current - 1)}>
          <ChevronLeft size={16} />
        </button>
        <b>
          冲突 {current + 1} / {steps.length}
        </b>
        <button title="下一处冲突" disabled={current === steps.length - 1} onClick={() => go(current + 1)}>
          <ChevronRight size={16} />
        </button>
        <span className="rc-rule" />
        <button aria-pressed={base} disabled={full || block.base === null} onClick={() => showBase(!base)}>
          {base ? '收起共同版本' : '共同版本'}
        </button>
        <button disabled={!result} aria-pressed={full} onClick={() => showFull(!full)}>
          {full ? '返回三栏' : '查看完整结果'}
        </button>
        <span className="grow" />
        <ConflictFeedback
          context={context}
          sample={sample}
          disabled={!!busy}
          selection={() => ({
            current,
            total: steps.length,
            resolved: steps.flatMap((s, n) => (edits[s.id]?.done ? [n] : [])),
          })}
        />
        <button
          className="ai-trigger"
          disabled={full || block.ours === null || block.theirs === null}
          title={
            block.ours === null || block.theirs === null
              ? '涉及文件删除，请手动选择'
              : '先预览当前冲突，再交给 Codex 分析'
          }
          onClick={() => setSuggest(true)}
        >
          <Sparkles size={15} />
          AI 解决
        </button>
        <button disabled={!edit || full} onClick={reset}>
          <RotateCcw size={14} />
          重置本处
        </button>
      </div>
      {suggest && (
        <AiWriter
          request={{
            path: context.path,
            head: context.head,
            branch,
            action: {
              kind: 'suggest',
              push: context.push,
              source: context.source,
              original: context.original,
              file: layout.path,
              index: j,
            },
          }}
          saved={saved}
          existing={value ?? '删除文件'}
          hasEdit={!!edit}
          sample={
            sample
              ? {
                  payload: [
                    '文件  ' + layout.path,
                    '【前文】',
                    before,
                    '【共同版本】',
                    block.base,
                    '【当前分支】',
                    block.ours,
                    '【来源分支】',
                    block.theirs,
                    '【后文】',
                    after,
                  ].join('\n'),
                  code: block.ours ?? '',
                  reason:
                    '双方把门槛从 189 分别调整为 199 和 209。示例暂留当前分支的 199，请核实业务规则后确认。',
                }
              : undefined
          }
          close={() => setSuggest(false)}
          apply={(code, reason) => {
            const multiline = [block.ours, block.theirs].some((s) => s?.endsWith('\n'))
            const result = multiline && !code.endsWith('\n') ? code + '\n' : code
            change(result, reason)
            setSuggest(false)
          }}
        />
      )}
      {edit?.reason && !full && (
        <div role="status" className="rc-reason">
          <b>{sample ? '示例建议' : 'AI 建议'}</b>
          <span>{edit.reason}</span>
        </div>
      )}
      {base && !full && (
        <div className="rc-base">
          <strong>共同版本</strong>
          <Code value={block.base} />
        </div>
      )}
      {full && result ? (
        <div className="rc-whole">
          <Code value={result.content} />
        </div>
      ) : (
        <div
          className="rc-grid"
          inert={!!busy}
          key={id}
          style={{ '--rc-lines': lines } as React.CSSProperties}
        >
          {side('ours')}
          <div className="rc-side result">
            <div className="rc-head">
              <b>合并结果</b>
              <span className={edit?.done ? 'rc-ok' : edit?.reason ? 'rc-ai-status' : ''}>
                {edit?.done
                  ? '已解决'
                  : edit?.reason
                    ? 'AI 建议，待确认'
                    : edit
                      ? '已编辑，待确认'
                      : '待选择或编辑'}
              </span>
            </div>
            <div className="rc-line">
              {canJoin && (
                <button onClick={() => write(joinSides(block.ours!, block.theirs!))}>保留两侧</button>
              )}
              <button
                className={edit?.reason ? 'rc-ai-confirm' : undefined}
                disabled={value === null || !!edit?.done || hasMarkers(value)}
                onClick={() => write(value)}
              >
                <Check size={14} />
                {edit ? '标为已解决' : block.base === null ? '保留为空' : '采用共同版本'}
              </button>
            </div>
            <div className="rc-body">
              <pre className="rc-context">{before}</pre>
              {value === null ? (
                <div className="rc-deleted">合并时删除此文件</div>
              ) : (
                <textarea
                  aria-label="本处合并结果"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  rows={lines}
                  value={value}
                  onChange={(e) => change(e.target.value)}
                />
              )}
              <pre className="rc-context">{after}</pre>
              {value !== null && hasMarkers(value) && <strong>请移除冲突标记</strong>}
            </div>
          </div>
          {side('theirs')}
          <ResizeHandle pane="ours" />
          <ResizeHandle pane="theirs" />
        </div>
      )}
      {error && (
        <div className="git-error" role="alert">
          {error}
        </div>
      )}
      <footer>
        {discard ? (
          <>
            <b>退出会丢弃本次解决结果</b>
            <span className="grow" />
            <button className="outline" onClick={exit}>
              丢弃并退出
            </button>
            <button className="primary" onClick={() => setDiscard(false)}>
              继续编辑
            </button>
          </>
        ) : (
          <>
            <span className="hint">
              {busy ||
                (complete
                  ? '冲突已全部解决，下一步核对合并范围。'
                  : edit?.done
                    ? '本处已解决，可继续编辑或跳到下一处。'
                    : edit?.reason
                      ? '请核对中栏建议，可修改后再标为已解决。'
                      : '中间可直接编辑，初始内容为共同版本。非冲突改动自动保留。')}
            </span>
            <span className="grow" />
            {!complete && (
              <button
                className="outline"
                disabled={!!busy || nextPending?.id === id}
                onClick={() => go(steps.indexOf(nextPending))}
              >
                下一处待处理
              </button>
            )}
            <button className="primary" onClick={apply} disabled={!complete || !!busy}>
              预览合并结果
              <ArrowRight size={15} />
            </button>
          </>
        )}
      </footer>
    </>
  )
}
