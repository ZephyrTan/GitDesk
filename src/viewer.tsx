import { ChangeRail } from './ChangeRail'
import { Authors, LineAuthors } from './Authors'
import { useRef, useMemo, useState, useEffect } from 'react'
import {
  ExternalLink,
  ChevronDown,
  Columns2,
  Rows3,
  ChevronsUpDown,
  MessageSquarePlus,
  AlertCircle,
  FileCode2,
} from 'lucide-react'
import { ResizeHandle } from './ResizeHandle'
import { ByteViewer, PlainPair } from './ByteViewer'
import { makeRows, type Row, type Side } from './diff'
import { name, labels, type Detail, type Item, type Editor, type Note } from './model'
type Props = {
  focusNote?: Note
  item: Item
  launcher?: {
    editor: Editor
    opening: boolean
    unavailable: string
    openEditor: () => void
    select: (editor: Editor) => void
  }
  mode: string
  setMode: (m: string) => void
  detail?: Detail
  err: string
  previous?: string
  note: (where: string) => void
  split: boolean
  setSplit: (v: boolean) => void
}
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
function Code({ s }: { s?: Side }) {
  if (!s) return null
  const text = s.v.replace(/\n$/, '')
  return (
    <code>
      {highlight(text.replace(/\r$/, ''))}
      {text.endsWith('\r') && <i> CR</i>}
      {!s.v.endsWith('\n') && <i> 无行尾换行</i>}
    </code>
  )
}
function N({ s, side, note }: { s?: Side; side: string; note: Props['note'] }) {
  if (!s) return <span className="num" />
  return (
    <button
      className="num"
      data-line={(side === '左侧' || side === '原文件' ? 'L' : 'R') + s.n}
      title={'批注' + side + '第 ' + s.n + ' 行'}
      onClick={() => note(side + ' L' + s.n)}
    >
      <span>{s.n}</span>
      <MessageSquarePlus size={13} />
    </button>
  )
}
function cell(s: Side | undefined, left: boolean, row: Row, note: Props['note']) {
  return (
    <div className={'cell ' + (!s ? 'blank' : row.changed ? (left ? 'minus' : 'plus') : '')}>
      <N s={s} side={left ? '左侧' : '右侧'} note={note} />
      <span className="sign">{s && row.changed ? (left ? '−' : '+') : ''}</span>
      <Code s={s} />
    </div>
  )
}
export function Viewer({
  focusNote,
  launcher,
  item,
  mode,
  setMode,
  detail,
  err,
  previous,
  note,
  split,
  setSplit,
}: Props) {
  const area = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (focusNote?.location.match(/L[0-9]+$/)) setFull(true)
  }, [focusNote])
  useEffect(() => {
    if (!focusNote || !full || !detail) return
    const line = focusNote.location.match(/L([0-9]+)$/)?.[1]
    if (!line) return
    const id = (/左侧|原文件/.test(focusNote.location) ? 'L' : 'R') + line
    const el = document.querySelector('[data-line="' + id + '"]')?.parentElement
    el?.classList.add('located')
    el?.scrollIntoView({ block: 'center' })
    return () => el?.classList.remove('located')
  }, [focusNote, detail, full, split, mode])
  const f = item.file,
    stage = mode === 'stage',
    since = mode === 'since'
  const old = stage ? f.headMode : f.oldMode,
    newMode = stage ? f.indexMode : f.mode
  const before = since ? previous : detail?.before
  const result = useMemo(() => {
    if (before === undefined || !detail || detail.bytes) return null
    try {
      return makeRows(before, detail.after, split, full)
    } catch (e) {
      return String(e).replace('Error: ', '')
    }
  }, [before, detail, split, full])
  const data = typeof result === 'object' ? result : null
  const problem = err || f.issue
  const plain = typeof result === 'string'
  const size = (value?: number) => (value === undefined ? '' : ' · ' + value.toLocaleString() + ' B')
  const editorName = launcher?.editor === 'webstorm' ? 'WebStorm' : 'VS Code'
  const path = f.path.slice(0, f.path.length - name(f.path).length)
  const sides = [
    since ? '上次审阅' : stage ? 'HEAD' : item.repo.base === 'HEAD' ? 'HEAD' : item.repo.base + ' · 分支起点',
    stage ? '暂存区' : '当前文件',
  ]
  return (
    <>
      <div className="fileTop">
        <FileCode2 size={18} className="muted" />
        <div className="path" title={f.path}>
          <span>{path}</span>
          <strong>{name(f.path)}</strong>
        </div>
        <span className={'badge ' + f.kind}>{labels[f.kind]}</span>
        {data && (
          <span className="counts">
            <b>+{data.added}</b>
            <em>−{data.removed}</em>
          </span>
        )}
        <span className="grow" />
        {detail?.localOnly && (
          <span className="local-review" title="此文件不会发给 AI，勾选并确认后仍可提交和推送">
            {[f.mode, f.oldMode, f.headMode, f.indexMode].includes('120000') ? '符号链接' : '敏感文件'} · AI
            已排除
          </span>
        )}
        {launcher && (
          <div className="editor-launch" role="group" aria-label="外部编辑器">
            <button
              aria-label={'用 ' + editorName + ' 打开工作区文件'}
              aria-keyshortcuts="Meta+Shift+O"
              disabled={!!launcher.unavailable || launcher.opening}
              title={launcher.unavailable || '用 ' + editorName + ' 打开磁盘上的工作区文件  ⌘⇧O'}
              onClick={launcher.openEditor}
            >
              <ExternalLink size={14} />
              <span>
                {launcher.opening ? (
                  '正在打开…'
                ) : (
                  <>
                    <span className="editor-verb">用 </span>
                    {editorName}
                    <span className="editor-verb"> 打开</span>
                  </>
                )}
              </span>
            </button>
            <label title="选择默认编辑器">
              <ChevronDown size={13} />
              <select
                aria-label="选择默认编辑器"
                value={launcher.editor}
                disabled={launcher.opening}
                onChange={(e) => {
                  launcher.select(e.target.value === 'webstorm' ? 'webstorm' : 'vscode')
                  e.currentTarget.blur()
                }}
              >
                <option value="vscode">VS Code</option>
                <option value="webstorm">WebStorm</option>
              </select>
            </label>
          </div>
        )}
        {!detail?.bytes && (
          <button
            title={full ? '收起未改动的代码' : '显示完整上下文'}
            className={'icon ' + (full ? 'active' : '')}
            onClick={() => setFull(!full)}
          >
            <ChevronsUpDown size={17} />
          </button>
        )}
        <div className="segments compact">
          {[
            [true, Columns2, '并排'],
            [false, Rows3, '单栏'],
          ].map(([v, I, title]) => {
            const Icon = I as typeof Columns2
            return (
              <button key={String(v)} aria-pressed={v === split} onClick={() => setSplit(!!v)}>
                <Icon size={15} />
                {String(title)}
              </button>
            )
          })}
        </div>
      </div>
      {(f.staged || previous !== undefined) && (
        <div className="sourceTabs">
          <button aria-pressed={mode === 'work'} onClick={() => setMode('work')}>
            全部差异 {item.approved ? '✓' : ''}
          </button>
          {previous !== undefined && (
            <button aria-pressed={since} onClick={() => setMode('since')}>
              自上次审阅
            </button>
          )}
          {f.staged && (
            <button aria-pressed={stage} onClick={() => setMode('stage')}>
              本次暂存 {item.indexOk ? '✓' : '· 待核对'}
            </button>
          )}
        </div>
      )}
      <div className="review-columns">
        <Authors
          key={JSON.stringify([mode, item.repo.originCommit, item.repo.headCommit])}
          item={item}
          stage={stage}
          since={since}
          split={split}
          labels={[
            sides[0] + (!since && old !== newMode ? ' ' + old : '') + size(detail?.bytes?.beforeSize),
            sides[1] + (!since && old !== newMode ? ' ' + newMode : '') + size(detail?.bytes?.afterSize),
          ]}
        />
        {!problem && detail?.bytes ? (
          <ByteViewer
            key={JSON.stringify([item.key, mode, f.version, f.stageVersion])}
            initial={detail}
            item={item}
            staged={stage}
            split={split}
          />
        ) : (
          <div className="diff-area">
            <div
              ref={area}
              className="diff"
              key={item.key + mode + f.version}
              data-ready={!problem && (!!data || plain)}
            >
              {problem ? (
                <div className="center">
                  <AlertCircle />
                  <b>{problem}</b>
                </div>
              ) : plain && detail && before !== undefined ? (
                <>
                  <div className="notice">差异较长，已展开两侧原文</div>
                  <PlainPair texts={[before, detail.after]} split={split} />
                </>
              ) : !data ? (
                <div className="center">读取差异中…</div>
              ) : (
                <>
                  {!data.added && !data.removed && (
                    <div className="notice">
                      {old !== newMode
                        ? '仅有文件模式或存在状态变化'
                        : '两侧文本相同，请留意暂存区或文件状态'}
                    </div>
                  )}
                  {data.rows.map((r, i) =>
                    r.gap ? (
                      <button className="gap" key={i} onClick={() => setFull(true)}>
                        展开 {r.gap} 行未改动代码
                      </button>
                    ) : split ? (
                      <div key={i} className="row">
                        {cell(r.left, true, r, note)}
                        {cell(r.right, false, r, note)}
                      </div>
                    ) : (
                      <div key={i} className={'cell ' + (r.changed ? (r.left ? 'minus' : 'plus') : '')}>
                        <N s={r.left} side="原文件" note={note} />
                        <N s={r.right} side="新文件" note={note} />
                        <span className="sign">{r.changed ? (r.left ? '−' : '+') : ''}</span>
                        <Code s={r.right || r.left} />
                      </div>
                    ),
                  )}
                </>
              )}
            </div>
            {!problem && data && detail && before !== undefined && (
              <>
                <ChangeRail area={area} rows={data.rows} />
                <LineAuthors
                  key={JSON.stringify([
                    mode,
                    full,
                    split,
                    f.version,
                    f.stageVersion,
                    item.repo.originCommit,
                    item.repo.headCommit,
                  ])}
                  area={area}
                  item={item}
                  stage={stage}
                  since={since}
                  after={detail.after}
                  before={before}
                  split={split}
                />
              </>
            )}
          </div>
        )}
        {split && <ResizeHandle pane="diff" />}
      </div>
    </>
  )
}
