import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  FileSearch,
  ScanSearch,
  Search,
  TextSelect,
  Undo2,
  X,
} from 'lucide-react'
import { contextTrigger, type MenuPosition } from './ContextMenu'
import { type Detail, name, type Item } from './model'
import { FileTree, indent } from './FileTree'
import { fileTree } from './tree'
import {
  bulkEligible,
  choiceFor,
  folderSelection,
  selectVisible,
  visibleCandidates,
  type BlockSelection,
  type Candidate,
  type Info,
} from './git'
import { MiniDiff } from './DiffLines'
import { FileGlyph } from './FileGlyph'
import { useLocalRead } from './useLocalRead'
import { ReadError } from './ReadError'
import { usePanelNavigation } from './usePanelNavigation'
import './commitWorkspace.css'

type Props = {
  root: string
  info?: Info
  sampleContent?: Map<string, Detail>
  reload: number
  disabled: boolean
  scope?: string
  showAll: () => void
  review: (item: Item, scope?: string) => void
  files: Candidate[]
  parts?: Map<string, BlockSelection>
  selected: Set<string>
  count: number
  active: string
  select: (id: string) => void
  choose: (next: Set<string>) => void
  pickBlocks: (candidate: Candidate) => void
  folderMenu?: (path: string, position: MenuPosition) => void
  fileMenu?: (path: string, position: MenuPosition) => void
  rollback: () => void
  ai: () => void
  children: ReactNode
}
function canSplit({ reason, item: { file: f } }: Candidate) {
  return (
    !reason &&
    f.head &&
    (f.staged ? f.indexMode : f.mode) === f.headMode &&
    ['100644', '100755'].includes(f.headMode)
  )
}

type InspectProps = Pick<Props, 'root' | 'info' | 'sampleContent' | 'reload' | 'disabled' | 'pickBlocks'> & {
  row: Candidate
  part?: BlockSelection
  picked: boolean
  back: () => void
  review: () => void
  toggle: () => void
  index: number
  total: number
  step: (by: number) => void
}
function CandidatePreview({
  row,
  part,
  picked,
  info,
  root,
  reload,
  disabled,
  sampleContent,
  pickBlocks,
  back,
  review,
  toggle,
  index,
  total,
  step,
}: InspectProps) {
  const {
    item: { file },
    reason,
  } = row
  const [extraFor, showExtra] = useState('')
  const heading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => showExtra(''), [row.id])
  const mixed = file.staged && file.unstaged
  const extra = mixed && extraFor === row.id
  const choice = choiceFor(row, part)
  const id = info && !reason ? JSON.stringify([root, info.head, info.branch, choice, reload, extra]) : ''
  const result = useLocalRead<Detail>(
    id,
    async () => {
      if (sampleContent) {
        const data = sampleContent.get(file.version)
        if (!data) throw Error('示例文件已更新，请刷新。')
        return data
      }
      if (extra) {
        // Only change the left blob of this read. Selection, review marks and
        // preview keep using the versioned candidate, never the disk overlay.
        return invoke('detail', {
          path: root,
          file: { ...file, old: file.index, oldMode: file.indexMode },
          staged: false,
        })
      }
      return invoke('git_candidate_diff', {
        request: {
          path: root,
          branch: info!.branch,
          head: info!.head,
          action: { kind: 'commit', message: '', files: [choice] },
        },
      })
    },
    sampleContent ? 0 : 95,
  )
  const mode = file.staged ? file.indexMode : file.mode
  return (
    <div className="candidate-preview">
      <div className="candidate-head" ref={heading} tabIndex={-1}>
        <button data-panel-back className="icon preview-back" onClick={back} title="返回提交列表">
          <ArrowLeft size={16} />
        </button>
        <FileGlyph path={file.path} />
        <span title={file.path}>{file.path}</span>
        {total > 1 && (
          <div className="candidate-step">
            <button className="icon" disabled={!index} onClick={() => step(-1)} title="上一个文件  ⌥↑">
              <ChevronLeft size={14} />
            </button>
            <small>
              {index + 1} / {total}
            </small>
            <button
              className="icon"
              disabled={index === total - 1}
              onClick={() => step(1)}
              title="下一个文件  ⌥↓"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
        <button className="review-file" onClick={review}>
          <FileSearch size={14} />
          进入审阅
        </button>
      </div>
      <div className="candidate-meta">
        {extra || reason ? (
          <span>{extra ? '不提交' : '不可选'}</span>
        ) : (
          <label
            className={picked ? 'included' : ''}
            title={picked ? '从本次提交移除' : '将当前文件加入本次提交'}
          >
            <input
              type="checkbox"
              checked={picked}
              disabled={disabled}
              onChange={toggle}
              ref={(el) => {
                if (el) el.indeterminate = !!part
              }}
            />
            {picked ? '已勾选' : '加入提交'}
          </label>
        )}
        {extra ? '暂存区' : <code>HEAD</code>}
        <ArrowRight size={12} />
        {extra ? '工作区' : file.staged ? '暂存区' : '工作区'}
        <span className="grow" />
        {part && !extra && (
          <small>
            已选 {part.ids.length} / {part.total} 块
          </small>
        )}
        {!extra && !sampleContent && canSplit(row) && (
          <button className="pick-blocks" disabled={disabled} onClick={() => pickBlocks(row)}>
            <TextSelect size={14} />
            {part ? '修改选区' : '选代码块'}
          </button>
        )}
      </div>
      {mixed && (
        <div className="candidate-notice mixed-file">
          <span>{extra ? '只看未暂存的改动，提交后仍会保留。' : '只从暂存区提交，另有未暂存的改动。'}</span>
          <button aria-pressed={extra} onClick={() => showExtra(extra ? '' : row.id)}>
            {extra ? '返回提交内容' : '查看未暂存'}
          </button>
        </div>
      )}
      {row.hasNote && <div className="candidate-notice">这个文件有未解决的批注，请确认后单独勾选。</div>}
      {!sampleContent && (extra ? file.indexMode : file.headMode) !== (extra ? file.mode : mode) && (
        <div className="file-mode">
          文件模式 <code>{(extra ? file.indexMode : file.headMode) || '无文件'}</code>
          <ArrowRight size={12} />
          <code>{(extra ? file.mode : mode) || '无文件'}</code>
        </div>
      )}
      {reason ? (
        <div className="read-error">{reason}</div>
      ) : result.error ? (
        <ReadError message={result.error} retry={result.retry} target={() => heading.current} />
      ) : result.data ? (
        <MiniDiff key={id} detail={result.data} />
      ) : (
        <div className="git-empty" role="status">
          正在读取提交差异…
        </div>
      )}
    </div>
  )
}

export function CommitWorkspace(props: Props) {
  const {
    scope,
    files,
    selected,
    parts,
    active,
    select,
    choose,
    count,
    root,
    info,
    sampleContent,
    disabled,
    pickBlocks,
    review,
  } = props
  const [query, setQuery] = useState('')
  const [onlyPicked, filter] = useState(false)
  const [inspect, show] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [compact, narrow] = useState<boolean>()
  useLayoutEffect(() => {
    const box = frame.current!
    function resize() {
      if (box.clientWidth) narrow(box.clientWidth < 765)
    }
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  usePanelNavigation(frame, { search, reveal: () => show(false) })
  const visible = useMemo(
    () => visibleCandidates(files, query, onlyPicked, selected),
    [files, query, onlyPicked, selected],
  )
  const tree = useMemo(() => fileTree(visible, (f) => f.item.file.path, bulkEligible), [visible])
  const folder = useMemo(() => folderSelection(tree.files, selected), [tree, selected])
  const ready = useMemo(() => visible.filter(bulkEligible), [visible])
  const num = visible.reduce((n, f) => n + Number(!f.reason && selected.has(f.id)), 0)
  const allPicked = !!num && ready.every((c) => selected.has(c.id))
  const filtered = !!query.trim() || onlyPicked
  const row =
    tree.files.find((f) => f.id === active) ?? tree.files.find((f) => selected.has(f.id)) ?? tree.files[0]
  const index = tree.files.indexOf(row)
  const full = !!row && !!compact && inspect
  useLayoutEffect(() => {
    if (full) frame.current?.querySelector<HTMLButtonElement>('.preview-back')?.focus({ preventScroll: true })
    else if (!row || !compact) show(false)
  }, [full, !!row, compact])
  const folderMenu = filtered ? undefined : props.folderMenu
  function focusFile(c: Candidate) {
    select(c.id)
    if (compact) show(true)
  }
  function toggle(candidate: Candidate) {
    if (candidate.reason) return
    const next = new Set(selected)
    if (next.has(candidate.id)) next.delete(candidate.id)
    else next.add(candidate.id)
    choose(next)
    select(candidate.id)
  }
  function step(by: number) {
    const next = tree.files[index + by]
    if (!next) return
    select(next.id)
    if (!full)
      requestAnimationFrame(() =>
        frame.current
          ?.querySelector<HTMLButtonElement>('.git-file.highlight .inspect-file')
          ?.focus({ preventScroll: true }),
      )
  }
  function back() {
    show(false)
    requestAnimationFrame(() =>
      frame.current?.querySelector<HTMLButtonElement>('.git-file.highlight .inspect-file')?.focus(),
    )
  }
  return (
    <div
      ref={frame}
      className={
        'commit-workspace' + (compact ? ' compact-workspace' : '') + (full ? ' expanded-workspace' : '')
      }
      onKeyDown={(e) => {
        const target = e.target as Element
        if (e.defaultPrevented || e.nativeEvent.isComposing || target.closest('dialog dialog')) return
        if (e.key === 'Escape' && full) {
          e.preventDefault()
          back()
          return
        }
        if (
          !row ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          target.matches('textarea,input:not([type=checkbox]),select')
        )
          return
        if ((e.altKey || target.matches('.inspect-file')) && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault()
          step(e.key === 'ArrowUp' ? -1 : 1)
        }
      }}
    >
      <div className="git-content commit-body">
        <div className="git-heading">
          <h3>
            {scope ? '单文件提交' : '提交更改'}
            <small>
              {count} / {files.length}
            </small>
          </h3>
          {compact && row && (
            <button className="view-change" onClick={() => focusFile(row)}>
              <FileDiff size={14} />
              查看差异
            </button>
          )}
          <span className="grow" />
          <button
            className="rollback-trigger"
            title="预览勾选文件的回滚范围，按整份文件还原"
            disabled={!props.fileMenu || !count}
            onClick={props.rollback}
          >
            <Undo2 size={14} />
            回滚所选…
          </button>
          <button
            className="review-trigger"
            title="先核对脱敏差异，再交给当前模型审阅"
            disabled={!count || disabled || !!sampleContent}
            onClick={props.ai}
          >
            <ScanSearch size={14} />
            AI 审阅
          </button>
        </div>
        {scope ? (
          <button className="scope-back" onClick={props.showAll}>
            <ArrowLeft size={14} />
            查看全部改动
          </button>
        ) : (
          <div className="commit-filter">
            <label className="search">
              <Search size={14} />
              <input
                ref={search}
                aria-label="筛选待提交文件"
                placeholder="筛选文件或路径"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape' && query) {
                    e.preventDefault()
                    setQuery('')
                  }
                  if (e.key === 'Enter' && row) {
                    e.preventDefault()
                    focusFile(row)
                  }
                }}
              />
              {query && (
                <button title="清空筛选" onClick={() => setQuery('')}>
                  <X size={13} />
                </button>
              )}
            </label>
            <button aria-pressed={onlyPicked} onClick={() => filter((v) => !v)}>
              仅已选
            </button>
            <button
              disabled={!ready.length && !num}
              title={allPicked ? '取消选中当前列表中的文件' : '跳过有未解决批注或无法提交的文件'}
              onClick={() => choose(selectVisible(visible, selected, allPicked))}
            >
              {allPicked ? (filtered ? '取消匹配' : '清空选择') : filtered ? '选中匹配' : '全选可提交项'} ·{' '}
              {allPicked ? num : ready.length}
            </button>
          </div>
        )}
        {filtered && count > num && (
          <small className="hidden-count">筛选之外另有 {count - num} 个已选文件，也会提交。</small>
        )}
        <div className="git-files">
          {!visible.length && (
            <div className="git-empty">
              {filtered
                ? '没有匹配的文件'
                : scope
                  ? '文件已变化或已提交，请返回刷新。'
                  : '工作区干净，没有待提交的文件'}
              {filtered && (
                <button
                  onClick={() => {
                    filter(false)
                    setQuery('')
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          )}
          <FileTree
            tree={tree}
            active={full ? undefined : row?.item.file.path}
            folderMenu={folderMenu}
            limit={150}
            count={(dir) => folder(dir).total + ' / ' + (dir.end - dir.start) + ' 已选'}
            checkbox={(dir) => {
              const state = folder(dir)
              return (
                <input
                  type="checkbox"
                  aria-label={'选择目录 ' + dir.path}
                  {...(folderMenu ? contextTrigger((position) => folderMenu(dir.path, position)) : {})}
                  title={'选择目录 ' + dir.path + ' 下的 ' + dir.ready + ' 个可选文件'}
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
              const f = item.file,
                part = parts?.get(id),
                picked = selected.has(id) && !reason
              return (
                <div
                  style={{ paddingLeft: indent(depth) }}
                  className={'git-file' + (picked ? ' chosen' : '') + (candidate === row ? ' highlight' : '')}
                  key={id}
                  {...(props.fileMenu && !reason
                    ? contextTrigger((position) => props.fileMenu!(f.path, position))
                    : {})}
                >
                  <input
                    type="checkbox"
                    aria-label={f.path}
                    title={reason || (picked ? '从本次提交移除' : '加入本次提交')}
                    disabled={!!reason}
                    ref={(el) => {
                      if (el) el.indeterminate = !!part
                    }}
                    checked={picked}
                    onChange={() => toggle(candidate)}
                  />
                  <button
                    className="inspect-file"
                    title={'查看提交差异 · ' + f.path}
                    aria-pressed={candidate === row}
                    onKeyDown={(e) => {
                      if (e.key === ' ' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        if (!e.repeat) toggle(candidate)
                      }
                    }}
                    onClick={() => focusFile(candidate)}
                  >
                    <b className={f.kind}>{f.kind}</b>
                    <span>{name(f.path)}</span>
                    <small title={label}>
                      {picked
                        ? part
                          ? '已选 ' + part.ids.length + ' 块'
                          : f.staged
                            ? '已选暂存'
                            : '已选'
                        : candidate === row && !reason
                          ? '未勾选'
                          : label}
                    </small>
                  </button>
                  {!sampleContent && canSplit(candidate) && (
                    <button
                      className={'pick-blocks' + (part ? ' partial' : '')}
                      title={'选择代码块 · ' + f.path}
                      disabled={disabled}
                      onClick={() => {
                        select(id)
                        pickBlocks(candidate)
                      }}
                    >
                      <TextSelect size={15} />
                    </button>
                  )}
                  <button
                    className={'review-status' + (reason || hasNote ? ' needs' : '')}
                    onClick={() => review(item, scope)}
                    title={reason || '进入审阅 · ' + f.path}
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
        {props.children}
      </div>
      {compact !== undefined &&
        (!compact || full) &&
        (row ? (
          <CandidatePreview
            {...{ row, info, root, sampleContent, disabled, pickBlocks, back }}
            reload={props.reload}
            review={() => review(row.item, scope)}
            toggle={() => toggle(row)}
            index={index}
            total={tree.files.length}
            step={step}
            picked={!row.reason && selected.has(row.id)}
            part={parts?.get(row.id)}
          />
        ) : (
          <div className="log-blank">
            <FileDiff size={34} />
            选择文件查看本次提交的差异
          </div>
        ))}
    </div>
  )
}
