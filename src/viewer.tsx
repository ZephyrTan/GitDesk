import { ChangeRail } from './ChangeRail'
import { Authors, LineAuthors } from './Authors'
import { useRef, useMemo, useState, useEffect } from 'react'
import {
  ExternalLink,
  ChevronDown,
  Columns2,
  Rows3,
  ChevronsUpDown,
  ArrowUp,
  ArrowDown,
  Search,
  X,
  CaseSensitive,
  FileClock,
  Copy,
  AlertCircle,
  FileCode2,
} from 'lucide-react'
import { ResizeHandle } from './ResizeHandle'
import { ByteViewer, PlainPair } from './ByteViewer'
import { makeRows } from './diff'
import { useDiffNavigation } from './useDiffNavigation'
import { DiffLines, navigateLines } from './DiffLines'
import { copyFeedback } from './clipboard'
import { name, labels, type Detail, type Item, type Editor, type Note } from './model'
type Props = {
  history: () => void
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
export function Viewer({
  history,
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
  const [opened, open] = useState(new Set<number>())
  const [searching, showSearch] = useState(false)
  useEffect(() => {
    if (focusNote?.location.match(/L[0-9]+$/)) setFull(true)
  }, [focusNote])
  useEffect(() => {
    if (!focusNote || !full || !detail) return
    const line = focusNote.location.match(/L([0-9]+)$/)?.[1]
    if (!line) return
    const id = (/左侧|原文件/.test(focusNote.location) ? 'L' : 'R') + line
    const el = area.current?.querySelector('[data-line="' + id + '"]')?.parentElement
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
      return makeRows(before, detail.after, split, full || searching, opened)
    } catch (e) {
      return String(e).replace('Error: ', '')
    }
  }, [before, detail, split, full, opened, searching])
  const data = typeof result === 'object' ? result : null
  const problem = err || f.issue
  const plain = typeof result === 'string'
  const nav = useDiffNavigation(area, data?.rows, !!data || searching, searching, showSearch)
  const changes = nav.rail.marks.length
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
        <button
          className="icon file-copy"
          title="复制相对路径"
          aria-label="复制相对路径"
          onClick={() => void copyFeedback(f.path, '已复制相对路径').catch(() => {})}
        >
          <Copy size={14} />
        </button>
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
        <button className="file-history" onClick={history} title="查看这个文件的提交历史">
          <FileClock size={15} />
          文件历史
        </button>
      </div>
      <div className="diff-toolbar">
        {!detail?.bytes && (
          <>
            <div className="diff-jump" role="group" aria-label="改动块导航">
              <button
                className="icon"
                title="上一处改动  ["
                aria-label="上一处改动"
                disabled={!changes}
                onClick={() => nav.move(-1)}
              >
                <ArrowUp size={15} />
              </button>
              <button
                className="icon"
                title="下一处改动  ]"
                aria-label="下一处改动"
                disabled={!changes}
                onClick={() => nav.move(1)}
              >
                <ArrowDown size={15} />
              </button>
              <span aria-live="polite">
                {nav.position === undefined
                  ? changes + ' 处改动'
                  : nav.position + 1 + ' / ' + changes + ' 处'}
              </span>
            </div>
            <span className="tool-rule" />
            <button
              className="icon"
              aria-label="查找代码"
              aria-pressed={searching}
              disabled={!data && !searching}
              title="在代码中查找  ⌘⇧F"
              onClick={() => nav.search(!searching)}
            >
              <Search size={16} />
            </button>
            <button
              title={full || opened.size ? '收起未改动的代码' : '显示完整上下文'}
              className={'context-toggle ' + (full || opened.size ? 'active' : '')}
              disabled={!!problem || searching}
              onClick={() => {
                setFull(!full && !opened.size)
                open(new Set())
              }}
            >
              <ChevronsUpDown size={16} />
              <span>{full || opened.size ? '折叠上下文' : '完整上下文'}</span>
            </button>
          </>
        )}
        <span className="grow" />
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
      {searching && (
        <div className="code-search" role="search" aria-label="查找代码">
          <Search size={15} />
          <input
            ref={nav.input}
            value={nav.text}
            onChange={(e) => nav.type(e.target.value)}
            maxLength={128}
            aria-label="在代码中查找"
            placeholder="查找代码，回车跳到下一行"
            spellCheck={false}
          />
          <small role="status">
            {plain
              ? '文本过长，请在编辑器中搜索'
              : !nav.text
                ? ''
                : nav.count
                  ? nav.current + 1 + ' / ' + nav.count + ' 行'
                  : '没有匹配的行'}
          </small>
          <button className="icon" title="区分大小写" aria-pressed={nav.exact} onClick={nav.toggleCase}>
            <CaseSensitive size={18} />
          </button>
          <button className="icon" title="上一行  ⇧↵" disabled={!nav.count} onClick={() => nav.find(-1)}>
            <ArrowUp size={15} />
          </button>
          <button className="icon" title="下一行  ↵" disabled={!nav.count} onClick={() => nav.find(1)}>
            <ArrowDown size={15} />
          </button>
          <button className="icon" title="关闭查找  Esc" onClick={() => nav.search(false)}>
            <X size={15} />
          </button>
        </div>
      )}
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
              tabIndex={data ? 0 : -1}
              onKeyDown={data ? navigateLines : undefined}
              role="region"
              aria-label="文件差异，方向键移动行号，回车添加批注"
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
                  <DiffLines
                    rows={data.rows}
                    note={note}
                    split={split}
                    match={nav.match}
                    expand={(start) => open((prev) => new Set(prev).add(start))}
                  />
                </>
              )}
            </div>
            {!problem && data && detail && before !== undefined && (
              <>
                <ChangeRail data={nav.rail} rows={data.rows} jump={nav.jump} />
                <LineAuthors
                  key={JSON.stringify([
                    mode,
                    full,
                    searching,
                    ...opened,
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
