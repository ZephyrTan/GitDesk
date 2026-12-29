import { memo, useMemo, useState, type KeyboardEvent } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { changedSpan, makeRows, type Row, type Side } from './diff'
import { PlainPair } from './ByteViewer'
import type { Detail } from './model'
import './diffLines.css'

function highlight(s: string) {
  if (s.length > 600) return s
  const tokens = s.split(
    /(\/\/.*$|#[^#]*$|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\b(?:async|await|import|from|type|const|return|function|export|class|public|private|let|var|if|else|true|false|new|throw|def|for|fn|pub|use|int|boolean|string|number|null|void)\b|\b\d+\b|\b\w+(?=\())/g,
  )
  return tokens.map((v, i) =>
    i % 2 === 0 ? (
      v
    ) : (
      <span
        key={i}
        className={
          /^(\/\/|#)/.test(v)
            ? 'comment'
            : /^['"]/.test(v)
              ? 'string'
              : /^\d/.test(v)
                ? 'digit'
                : tokens[i + 1]?.startsWith('(')
                  ? 'call'
                  : 'keyword'
        }
      >
        {v}
      </span>
    ),
  )
}
type NoteAction = (where: string) => void
type Match = { text: string; exact: boolean }

function display(text: string, other?: Side, match?: Match) {
  if (match?.text) {
    const escaped = match.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const fragments = text.split(new RegExp('(' + escaped + ')', match.exact ? 'gu' : 'giu'))
    if (fragments.length > 1) {
      // Avoid creating thousands of spans on long lines full of the same character.
      if (fragments.length > 201) return <mark>{text}</mark>
      return fragments.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
    }
  }
  const delta = other && changedSpan(text, other.v.replace(/\r?\n$/, ''))
  return delta?.[1] ? (
    <>
      {highlight(delta[0])}
      <strong className="changed-text">{delta[1]}</strong>
      {highlight(delta[2])}
    </>
  ) : (
    highlight(text)
  )
}
function Code({ s, other, match }: { s?: Side; other?: Side; match?: Match }) {
  if (!s) return null
  const text = s.v.replace(/\n$/, '')
  return (
    <code>
      {display(text.replace(/\r$/, ''), other, match)}
      {text.endsWith('\r') && <i> CR</i>}
      {!s.v.endsWith('\n') && <i> 无行尾换行</i>}
    </code>
  )
}
function N({ s, side, note }: { s?: Side; side: string; note?: NoteAction }) {
  if (!s || !note) return <span className="num">{s?.n}</span>
  return (
    <button
      className="num"
      tabIndex={-1}
      data-line={(side === '左侧' || side === '原文件' ? 'L' : 'R') + s.n}
      title={'批注' + side + '第 ' + s.n + ' 行'}
      aria-label={'批注' + side + '第 ' + s.n + ' 行'}
      onClick={() => note(side + ' L' + s.n)}
    >
      <span>{s.n}</span>
      <MessageSquarePlus size={13} />
    </button>
  )
}
function cell(s: Side | undefined, left: boolean, row: Row, note?: NoteAction, match?: Match) {
  return (
    <div className={'cell ' + (!s ? 'blank' : row.changed ? (left ? 'minus' : 'plus') : '')}>
      <N s={s} side={left ? '左侧' : '右侧'} note={note} />
      <span className="sign">{s && row.changed ? (left ? '−' : '+') : ''}</span>
      <Code s={s} other={row.changed ? (left ? row.right : row.left) : undefined} match={match} />
    </div>
  )
}
type Props = {
  rows: Row[]
  split: boolean
  expand: (start: number) => void
  note?: NoteAction
  match?: Match
}

// One tab stop for the review area, regardless of how many thousands of
// line numbers are shown. Arrow keys keep the reader on the same side.
export function navigateLines(e: KeyboardEvent<HTMLDivElement>) {
  if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
    return
  const target = e.target as HTMLElement
  const area = e.currentTarget
  if (target !== area && !target.matches('[data-line],.gap')) return
  if (target === area && !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
  if (target !== area && !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
  const left = target.dataset.line?.startsWith('L')
  const current = target.closest('.row') ?? target.closest('.cell,.gap')
  const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
  let row: Element | null
  if (!current) row = area.querySelector('.found-row,.active-change') ?? area.querySelector('.row,.cell,.gap')
  else
    row = horizontal
      ? current
      : e.key === 'ArrowDown'
        ? current.nextElementSibling
        : current.previousElementSibling
  const side = (horizontal ? e.key === 'ArrowLeft' : left) ? 'L' : 'R'
  const line = row?.matches('.gap')
    ? row
    : (row?.querySelector('[data-line^=' + side + ']') ?? row?.querySelector('[data-line]'))
  if (line instanceof HTMLButtonElement) {
    e.preventDefault()
    line.focus({ preventScroll: true })
    line.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

export const DiffLines = memo(function DiffLines({ rows, split, expand, note, match }: Props) {
  return rows.map((r, i) =>
    r.gap ? (
      <button
        className="gap"
        key={i}
        tabIndex={note ? -1 : 0}
        onClick={(e) => {
          const area = e.currentTarget.parentElement
          expand(r.start!)
          if (note && e.detail === 0)
            requestAnimationFrame(() =>
              area?.querySelector<HTMLButtonElement>('[data-line=L' + r.start + ']')?.focus(),
            )
        }}
      >
        展开 {r.gap} 行未改动代码
      </button>
    ) : split ? (
      <div key={i} className="row">
        {cell(r.left, true, r, note, match)}
        {cell(r.right, false, r, note, match)}
      </div>
    ) : (
      <div key={i} className={'cell ' + (r.changed ? (r.left ? 'minus' : 'plus') : '')}>
        <N s={r.left} side="原文件" note={note} />
        <N s={r.right} side="新文件" note={note} />
        <span className="sign">{r.changed ? (r.left ? '−' : '+') : ''}</span>
        <Code s={r.right || r.left} other={r.peer} match={match} />
      </div>
    ),
  )
})

export function MiniDiff({
  detail,
  canSplit,
}: {
  detail: Pick<Detail, 'before' | 'after' | 'bytes' | 'localOnly'>
  canSplit?: boolean
}) {
  const [full, setFull] = useState(false)
  const [split, setSplit] = useState(false)
  const [opened, open] = useState(new Set<number>())
  const result = useMemo(() => {
    if (detail.bytes) return null
    try {
      return makeRows(detail.before, detail.after, split, full, opened)
    } catch {
      return null
    }
  }, [detail, full, opened, split])
  if (detail.bytes) return <div className="git-empty">二进制或大文件，请回到审阅区逐页核对。</div>
  return (
    <div className="mini-review">
      <div className="mini-head">
        {result && (
          <span className="counts">
            <b>+{result.added}</b>
            <em>−{result.removed}</em>
          </span>
        )}
        {detail.localOnly && <small>仅本机查看</small>}
        <span className="grow" />
        {(full || opened.size > 0 || result?.rows.some((r) => r.gap)) && (
          <button
            onClick={() => {
              setFull(!full && !opened.size)
              open(new Set())
            }}
          >
            {full || opened.size ? '折叠上下文' : '展开完整文件'}
          </button>
        )}
        {canSplit && (
          <button aria-pressed={split} onClick={() => setSplit(!split)}>
            {split ? '切换单栏' : '并排比较'}
          </button>
        )}
      </div>
      <div className="diff mini-diff" tabIndex={0} aria-label="只读差异">
        {!result ? (
          <PlainPair texts={[detail.before, detail.after]} split={split} />
        ) : !result.added && !result.removed ? (
          <div className="notice">文本内容相同，请核对文件模式或存在状态。</div>
        ) : (
          <DiffLines
            rows={result.rows}
            split={split}
            expand={(start) => open((old) => new Set(old).add(start))}
          />
        )}
      </div>
    </div>
  )
}
