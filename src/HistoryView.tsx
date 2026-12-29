import { useMemo, useRef, useState, useLayoutEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  GitBranchPlus,
  GitCommitHorizontal,
  GitMerge,
  Search,
  X,
  FileClock,
  Cherry,
  GitCompare,
} from 'lucide-react'
import {
  Metadata,
  MergeDetails,
  References,
  type RevisionLink,
  type ReferenceSearch,
} from './RevisionDetails'
import { localTime, timeHint } from './commitTime'
import { HistoryDates } from './HistoryDates'
import { BranchSelect } from './BranchPicker'
import { copyFeedback } from './clipboard'
import { FileFilter, RevisionRows, useRevisionFiles } from './RevisionFiles'
import { ReadError } from './ReadError'
import { ModeChange, SnapshotComparison, type Comparison, type Endpoint } from './SnapshotComparison'
import { MiniDiff } from './DiffLines'
import { shortRef, type Info, type Revision } from './git'
import {
  branchLinks,
  eligibleForPick,
  historyMatches,
  referenceOptions,
  tracks,
  type Track,
  type HistoryPage,
  type RevisionSummary,
  type RevisionContext,
  type HistoryFilter,
  type Pair,
} from './history'
import { samplePage, samplePair, sampleRevision, sampleContext } from './sampleHistory'
import { useLocalRead } from './useLocalRead'
import { usePanelNavigation } from './usePanelNavigation'
import './history.css'

type Props = {
  info: Info
  root: string
  sample: boolean
  disabled: boolean
  entry?: 'files' | 'trace'
  filter: HistoryFilter
  change: (filter: HistoryFilter) => void
  pick: (id: string) => void
  create: (source: string) => void
}
function TrackMark({ data, width }: { data?: Track; width: number }) {
  if (!data) return <GitCommitHorizontal size={16} />
  const x = (i: number) => 8 + i * 11
  const color = (i: number) =>
    ['var(--blue)', 'var(--positive)', 'var(--syntax-keyword)', 'var(--caution)'][i % 4]
  const line = (lane: number, end: number) => (
    <path key={lane} d={'M' + x(lane) + ' 0 V' + end} stroke={color(lane)} />
  )
  return (
    <svg aria-hidden="true" className="graph" width={width * 11 + 5} height={64} fill="none">
      {data.through.map((i) => line(i, 64))}
      {data.input && line(data.lane, 32)}
      {data.edges.map(({ start, end, lane }, index) => (
        <path
          key={'edge' + index}
          stroke={color(lane)}
          d={'M' + x(start) + ' 32 C' + x(start) + ' 48 ' + x(end) + ' 42 ' + x(end) + ' 64'}
        />
      ))}
      <circle
        cx={x(data.lane)}
        cy={32}
        r={4}
        fill="var(--workspace-bg)"
        stroke={color(data.lane)}
        strokeWidth={2.5}
      />
    </svg>
  )
}
export function HistoryView(props: Props) {
  const { info, filter, change, root } = props
  const [query, setQuery] = useState('')
  const options = useMemo(() => {
    const refs = referenceOptions(info)
    // This option only belongs to history, never to branch creation.
    refs.splice(1, 0, { value: '*', label: '所有分支', hint: '本地和远端跟踪' })
    return refs
  }, [info])
  const refId = info.refTips?.[filter.source]
  const branchComparison =
    refId && info.head
      ? { from: { id: info.head, label: info.branch }, to: { id: refId, label: shortRef(filter.source) } }
      : undefined
  const [range, inspect] = useState<Comparison | undefined>(
    props.entry === 'files' ? branchComparison : undefined,
  )
  const [seen, showList] = useState(!range)
  const [baseline, pin] = useState<Endpoint>()
  const returnTo = useRef<HTMLElement | null>(null)
  function openRange(range: Comparison) {
    const active = document.activeElement
    returnTo.current = active instanceof HTMLElement && active.closest('.history-view') ? active : null
    inspect(range)
  }
  const input = useRef<HTMLInputElement>(null)
  usePanelNavigation(input, { search: input })
  function clearBaseline() {
    pin(undefined)
    input.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
  }, [])
  function compare(chosen: Revision) {
    const selected = { id: chosen.id, label: chosen.subject || '无标题提交' }
    if (!baseline) {
      pin(selected)
      return
    }
    if (selected.id !== baseline.id) openRange({ from: baseline, to: selected })
    pin(undefined)
  }
  function close() {
    inspect(undefined)
    showList(true)
    requestAnimationFrame(() =>
      (returnTo.current?.isConnected ? returnTo.current : input.current)?.focus({ preventScroll: true }),
    )
  }
  return (
    <>
      {range && (
        <SnapshotComparison
          root={root}
          sample={props.sample}
          range={range}
          initialFile={filter.file}
          close={close}
        />
      )}
      {seen && (
        <div
          className="history-view"
          hidden={!!range}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && baseline && !e.defaultPrevented && !e.nativeEvent.isComposing) {
              e.preventDefault()
              pin(undefined)
            }
          }}
        >
          <div className="history-filter">
            <h3>提交历史</h3>
            <div className="git-field">
              <BranchSelect
                label="查看提交历史"
                options={options}
                value={filter.allBranches ? '*' : filter.source}
                onChange={(source) => {
                  setQuery('')
                  change({
                    ...filter,
                    source: source === '*' ? '' : source,
                    allBranches: source === '*',
                    side: 'all',
                  })
                }}
              />
            </div>
            <label className="search">
              <Search size={14} />
              <input
                ref={input}
                aria-label="搜索已加载的提交"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape' && query) {
                    e.preventDefault()
                    setQuery('')
                  }
                  if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault()
                    e.currentTarget
                      .closest('.history-view')
                      ?.querySelector<HTMLButtonElement>('.revision-row[aria-pressed="true"]')
                      ?.focus()
                  }
                }}
                title="在已加载记录中按标题、人员、时间或提交号搜索 · 回车进入列表"
                placeholder="搜索提交"
                maxLength={160}
              />
              {query && (
                <button title="清除搜索" onClick={() => setQuery('')}>
                  <X size={14} />
                </button>
              )}
            </label>
            <HistoryDates period={filter.period} change={(period) => change({ ...filter, period })} />
            <div className="segments compact history-modes" role="group" aria-label="历史范围">
              {(
                [
                  ['all', '全部', '全部可追溯的提交'],
                  ['merges', '合并', '仅查看有多个父提交的合并记录'],
                  ['firstParent', '主线', '沿第一父提交追踪主线，保留合并记录'],
                ] as const
              ).map(([mode, label, title]) => (
                <button
                  key={mode}
                  title={title}
                  aria-pressed={(filter.mode || 'all') === mode}
                  onClick={() => change({ ...filter, mode })}
                >
                  {mode === 'merges' && <GitMerge size={13} />}
                  {label}
                </button>
              ))}
            </div>
          </div>
          {(filter.file || filter.source || filter.allBranches) && (
            <div className="log-scope">
              {filter.allBranches && (
                <span title="不包含仅由标签或储藏引用的提交。不会联网获取。">
                  所有分支 · 同一提交只列一次 · 远端跟踪以本机为准
                </span>
              )}
              {filter.source && (
                <div className="segments compact" role="group" aria-label="与当前分支比较">
                  {(
                    [
                      ['all', '全部记录'],
                      ['incoming', '所选分支独有'],
                      ['outgoing', '当前分支独有'],
                    ] as const
                  ).map(([side, label]) => (
                    <button
                      key={side}
                      title={side === 'outgoing' ? info.branch : shortRef(filter.source)}
                      aria-pressed={filter.side === side}
                      onClick={() => change({ ...filter, side })}
                    >
                      {label}
                    </button>
                  ))}
                  {branchComparison && (
                    <button
                      onClick={() => openRange(branchComparison)}
                      title="比较当前和所选分支最新提交的全部文件"
                    >
                      比较文件
                    </button>
                  )}
                </div>
              )}
              {filter.file ? (
                <button
                  className="log-file-chip"
                  title={'清除路径筛选 · ' + filter.file}
                  onClick={() => change({ ...filter, file: undefined })}
                >
                  <FileClock size={14} />
                  <span>{filter.file}</span>
                  <X size={13} />
                </button>
              ) : (
                !filter.allBranches && <span title={info.branch}>当前分支 · {info.branch}</span>
              )}
            </div>
          )}
          {baseline && (
            <div className="compare-banner">
              <GitCompare size={15} />
              <span title={baseline.label}>
                已选起点 <code>{baseline.id.slice(0, 8)}</code> · 选另一条提交后点击「比较」
              </span>
              <button data-panel-back="baseline" onClick={clearBaseline}>
                取消
              </button>
            </div>
          )}
          {info.head ? (
            <Journal
              search={() => input.current}
              compare={compare}
              baseline={baseline}
              openRange={openRange}
              key={JSON.stringify([root, info.head, filter, info.refTips?.[filter.source]])}
              {...props}
              query={query}
              clear={() => setQuery('')}
            />
          ) : (
            <div className="git-empty">还没有提交，完成首次提交后可在这里查看。</div>
          )}
        </div>
      )}
    </>
  )
}
type CompareProps = {
  baseline?: Endpoint
  compare: (c: Revision) => void
  openRange: (range: Comparison) => void
}
function Journal(
  props: Props & CompareProps & { query: string; clear: () => void; search: () => HTMLInputElement | null },
) {
  const { root, info, filter, sample, query, clear } = props
  const list = useRef<HTMLDivElement>(null)
  const [active, select] = useState('')
  const [previous, append] = useState<Revision[]>([])
  const [limit, more] = useState(80)
  const tip = filter.source ? info.refTips?.[filter.source] : info.head
  const reuse =
    !previous.length &&
    !filter.allBranches &&
    !filter.source &&
    !filter.file &&
    !filter.period &&
    (!filter.mode || filter.mode === 'all')
  const page = useLocalRead<HistoryPage>(
    reuse ? '' : JSON.stringify([root, tip, filter, previous.length]),
    async () => {
      if (sample) return samplePage(info, filter, root)
      const { allBranches, ...query } = filter
      if (!tip || (allBranches && !info.refVersion)) throw Error('分支已变化，请刷新仓库后重新选择。')
      return invoke('git_history', {
        path: root,
        query: {
          ...query,
          branches: allBranches ? info.refVersion : undefined,
          head: info.head,
          tip,
          skip: previous.length,
        },
      })
    },
    0,
  )
  const data = useMemo(
    () =>
      reuse ? { commits: info.history, more: info.historyMore ?? info.history.length === 40 } : page.data,
    [reuse, info, page.data],
  )
  const loaded = useMemo(() => previous.concat(data?.commits ?? []), [previous, data])
  const filtered = useMemo(() => historyMatches(loaded, query), [loaded, query])
  const visible = filtered.slice(0, limit)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [query])
  const graph = useMemo(() => tracks(filtered), [filtered])
  const current = filtered.find((c) => c.id === active) ?? filtered[0]
  useLayoutEffect(() => {
    if (current && query && current.id !== active) select(current.id)
  }, [current, query, active])
  const index = filtered.indexOf(current)
  const keyboardFocus = useRef('')
  useLayoutEffect(() => {
    if (!current || !list.current) return
    if (index >= limit) {
      more(index + 40)
      return
    }
    const row = list.current.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    if (keyboardFocus.current === current.id) row?.focus({ preventScroll: true })
    keyboardFocus.current = ''
    row?.scrollIntoView({ block: 'nearest' })
  }, [current, index, limit, query])
  function focus(next: number) {
    if (!filtered[next] || next === index) {
      list.current?.querySelector<HTMLButtonElement>('.revision-row[aria-pressed=true]')?.focus()
      return
    }
    keyboardFocus.current = filtered[next].id
    select(filtered[next].id)
    if (next >= limit) more(next + 40)
  }
  const step = (delta: number) => focus(index + delta)
  usePanelNavigation(list, { move: step })
  const canLoad = !!data?.more && loaded.length < 2000
  const keyboardPage = useRef<{ index: number; query: string } | undefined>(undefined)
  function nextPage(keyboard: boolean) {
    if (keyboard) keyboardPage.current = { index: visible.length, query }
    if (filtered.length > limit) more((n) => n + 80)
    else if (canLoad) {
      append(loaded)
      more((n) => Math.max(n, loaded.length + 40))
    }
  }
  useLayoutEffect(() => {
    const target = keyboardPage.current
    if (!target || page.pending) return
    keyboardPage.current = undefined
    const el = document.activeElement
    if (target.query !== query || (el !== document.body && !el?.matches('.revision-scroll .more'))) return
    if (visible[target.index]) focus(target.index)
    else list.current?.querySelector<HTMLButtonElement>('.more,.read-error button')?.focus()
  }, [page.pending, visible.length, query])
  const links = useMemo(() => branchLinks(info.refTips), [info.refTips])
  const [reset, bump] = useState(0)
  return (
    <div className="journal">
      <div className="revision-list">
        <div className="log-caption">
          <span>
            {query ? '已加载中匹配 ' + filtered.length + ' / ' : '已加载 '}
            {loaded.length} 条
          </span>
          <small title="列表时间为提交者记录的时间，已换算至本机时区">
            {filter.mode === 'merges' ? '合并 · ' : filter.mode === 'firstParent' ? '第一父提交 · ' : ''}
            本机时间
          </small>
        </div>
        <div
          className="revision-scroll"
          ref={list}
          onKeyDown={(e) => {
            if (!(e.target as HTMLElement).closest('.revision-row')) return
            if (e.key === 'ArrowDown' && index === visible.length - 1) {
              e.preventDefault()
              if (!e.repeat) list.current?.querySelector<HTMLButtonElement>('.more')?.focus()
              return
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              focus(index + (e.key === 'ArrowDown' ? 1 : -1))
            }
            if (e.key === 'Home' || e.key === 'End') {
              e.preventDefault()
              focus(e.key === 'Home' ? 0 : visible.length - 1)
            }
          }}
        >
          {visible.map((c, i) => {
            const labels = links.get(c.id)?.map(shortRef)
            return (
              <button
                key={c.id}
                className="revision-row"
                title={[c.subject, c.author, timeHint(c.date), c.id, ...(labels ?? [])].join(' · ')}
                aria-pressed={current === c}
                tabIndex={current === c ? 0 : -1}
                onClick={() => {
                  if (current === c) bump((n) => n + 1)
                  select(c.id)
                }}
              >
                <TrackMark data={graph?.rows[i]} width={graph?.width ?? 1} />
                <span className="revision-text">
                  <span className="revision-subject">
                    <strong>
                      {c.id === info.head && <b>HEAD</b>}
                      {(c.parents?.length ?? 0) > 1 && <GitMerge size={13} />}
                      {c.subject || '无标题提交'}
                    </strong>
                    {labels?.length && c.id !== info.head ? (
                      <span className="revision-tip" title={'当前指向此提交 · ' + labels.join(' · ')}>
                        {labels[0]}
                        {labels.length > 1 ? ' +' + (labels.length - 1) : ''}
                      </span>
                    ) : null}
                  </span>
                  <small>
                    <code>{c.id.slice(0, 8)}</code>
                    <span>{c.author || '未知作者'}</span>
                    <time dateTime={c.date}>{localTime(c.date)}</time>
                  </small>
                </span>
              </button>
            )
          })}
          {filtered.length > limit || canLoad ? (
            <button className="more" onClick={(e) => nextPage(!e.detail)}>
              {filtered.length > limit ? '显示更多' : '加载更早的 40 条'}
            </button>
          ) : data?.more ? (
            <small className="log-cap">已达 2,000 条，请按分支或文件缩小范围。</small>
          ) : null}
          {page.pending && (
            <div className="git-empty" role="status">
              正在读取历史…
            </div>
          )}
          {page.error && <ReadError message={page.error} retry={page.retry} target={props.search} />}
          {!page.pending && !page.error && !filtered.length && (
            <div className="git-empty">
              {query
                ? '已加载的提交里没有匹配项'
                : filter.mode === 'merges'
                  ? '当前范围内没有合并提交'
                  : filter.period
                    ? '这个时间段没有匹配的提交'
                    : filter.file
                      ? '这条路径下没有提交'
                      : filter.side !== 'all'
                        ? '没有这一方向的独有提交'
                        : '没有可显示的提交'}
            </div>
          )}
        </div>
      </div>
      {current ? (
        <RevisionInspector {...props} selected={current} links={links} reset={reset} step={step} />
      ) : (
        <div className="log-blank">
          <GitCommitHorizontal size={32} />
          {query ? (
            <button className="outline" onClick={clear}>
              清除搜索条件
            </button>
          ) : filter.mode === 'merges' && !page.pending && !page.error ? (
            <>
              <span>快进、变基和压缩合并不会生成多父提交。</span>
              <button className="outline" onClick={() => props.change({ ...filter, mode: 'all' })}>
                查看全部历史
              </button>
            </>
          ) : (
            <span>{page.pending ? '正在读取提交' : '选择提交查看文件与差异'}</span>
          )}
        </div>
      )}
    </div>
  )
}
type Section = 'files' | 'merge' | 'refs' | 'meta'
type Origin = { key: string; offset: number }
type Frame = {
  revision: Revision
  section: Section
  side: number
  page: number
  target?: string
  origin?: Origin
  search?: ReferenceSearch
}
function frame(revision: Revision, preferMerge = false, target?: string): Frame {
  return {
    revision,
    section: target ? 'refs' : preferMerge && (revision.parents?.length ?? 0) > 1 ? 'merge' : 'files',
    side: 1,
    page: 0,
    target,
  }
}
function RevisionInspector({
  root,
  sample,
  selected,
  links,
  disabled,
  pick,
  create,
  info,
  filter,
  change,
  compare,
  baseline,
  openRange,
  reset,
  step,
  clear,
  entry,
}: Props &
  CompareProps & {
    selected: Revision
    links: Map<string, string[]>
    reset: number
    step: (delta: number) => void
    clear: () => void
  }) {
  // Keep the active parent and page when returning from a commit outside
  // the visible range. Leave reads mounted to coalesce rapid arrow navigation.
  const trace =
    entry === 'trace' && selected.id === info.refTips?.[filter.source]
      ? 'refs/heads/' + info.branch
      : undefined
  const [history, update] = useState(() => ({
    reset,
    stack: [frame(selected, filter.mode === 'merges', trace)],
  }))
  const stack =
    history.reset === reset && history.stack[0].revision.id === selected.id
      ? history.stack
      : [frame(selected, filter.mode === 'merges', trace)]
  if (stack !== history.stack) update({ reset, stack })
  const last = stack.at(-1)!
  const { revision, section, side, page } = last
  const set = (patch: Partial<Frame>) =>
    update({ reset, stack: [...stack.slice(0, -1), { ...last, ...patch }] })
  const drilled = stack.length > 1
  const id = revision.id
  const labels = links.get(id)?.map(shortRef) ?? []
  const inspector = useRef<HTMLDivElement>(null)
  const activeTab = () =>
    inspector.current?.querySelector<HTMLButtonElement>('.inspector-tabs [aria-pressed="true"]')
  const moved = useRef(false)
  const pendingFocus = useRef<Origin | undefined>(undefined)
  function back() {
    moved.current = true
    pendingFocus.current = last.origin
    update({ reset, stack: stack.slice(0, -1) })
  }
  useLayoutEffect(() => {
    const box = inspector.current
    if (!box) return
    box.scrollTop = 0
    if (moved.current) {
      moved.current = false
      activeTab()?.focus({ preventScroll: true })
    } else pendingFocus.current = undefined
  }, [id, section])
  const key = JSON.stringify([root, id])
  const summary = useLocalRead<RevisionSummary>(
    section === 'files' || section === 'meta' ? key : '',
    async () => (sample ? sampleRevision(root, revision) : invoke('git_revision', { path: root, id })),
  )
  const context = useLocalRead<RevisionContext>(section === 'files' ? '' : key, async () =>
    sample ? sampleContext(info, revision) : invoke('git_revision_context', { path: root, id }),
  )
  const data = summary.data
  const parents = data?.parents ?? revision.parents ?? []
  const merge = parents.length > 1
  const reason = eligibleForPick(revision, info.head)
  // The source row can be on a later page that has to load again. Its ref
  // is the first reliable moment to restore its position and keyboard focus.
  const link: RevisionLink = (c, kind, source = 1) => {
    const key = [id, kind, c.id].join(':')
    return {
      onClick: (e) => {
        const old = stack.findIndex((f) => f.revision.id === c.id)
        const offset =
          e.currentTarget.getBoundingClientRect().top - (inspector.current?.getBoundingClientRect().top ?? 0)
        moved.current = true
        pendingFocus.current = old >= 0 ? stack[old + 1]?.origin : undefined
        update({
          reset,
          stack:
            old < 0
              ? [...stack, { ...frame(c, true), side: source, origin: { key, offset } }]
              : stack.slice(0, old + 1),
        })
      },
      ref: (node) => {
        const origin = pendingFocus.current
        if (!node || origin?.key !== key || context.pending) return
        pendingFocus.current = undefined
        requestAnimationFrame(() => {
          const box = inspector.current
          if (!box || !node.isConnected || !box.contains(node)) return
          const active = document.activeElement
          if (active !== document.body && !active?.closest('.inspector-tabs')) return
          box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - origin.offset
          node.focus({ preventScroll: true })
        })
      },
    }
  }
  const details = {
    revision,
    parents,
    context: context.data,
    links,
    link,
    compareParent: (from: string, label: string) =>
      openRange({ from: { id: from, label }, to: { id, label: revision.subject || '合并结果' } }),
  }
  return (
    <div
      className="inspector"
      ref={inspector}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (drilled && e.key === 'Escape') {
          e.preventDefault()
          back()
        }
        // Related commits may be outside this list. Keep their stack intact,
        // and leave file selection, inputs and the diff's own arrows alone.
        if (
          !drilled &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey &&
          (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
          (e.target as HTMLElement).matches(
            '.inspector-tabs button, .trace-heading button, .introduced-title',
          )
        ) {
          e.preventDefault()
          step(e.key === 'ArrowDown' ? 1 : -1)
        }
      }}
    >
      {drilled && (
        <div className="drill-back">
          <button data-panel-back title="返回上一条提交  Esc" onClick={back}>
            <ArrowLeft size={14} />
            返回 {stack.at(-2)?.revision.id.slice(0, 8)}
          </button>
          <span>关联提交 · 第 {stack.length - 1} 层</span>
        </div>
      )}
      <div className="revision-meta">
        <div className="hash-actions">
          <button
            className="hash-copy"
            title="复制完整提交号"
            onClick={() => void copyFeedback(id, '提交号已复制').catch(() => {})}
          >
            <code>{id.slice(0, 10)}</code>
            <Copy size={13} />
          </button>
          <span className="grow" />
          <button
            title={baseline ? '对比已选起点与此提交' : '选择这次提交，再选另一条比较文件'}
            aria-pressed={baseline?.id === id}
            onClick={() => compare(revision)}
          >
            <GitCompare size={15} />
            比较
          </button>
          <button onClick={() => create(id)} disabled={disabled} title="从这次提交新建分支">
            <GitBranchPlus size={15} />
            新建分支
          </button>
          <button
            disabled={disabled || !!reason}
            title={reason || '预览挑选到 ' + info.branch}
            onClick={() => pick(id)}
          >
            <Cherry size={15} />
            挑选
            <ChevronRight size={12} />
          </button>
        </div>
        <h3 title={revision.subject}>{revision.subject || '无标题提交'}</h3>
        <div className="author-and-date">
          <span title={revision.author}>{revision.author || '未知作者'}</span>
          <time dateTime={revision.date} title={timeHint(revision.date)}>
            {localTime(revision.date)}
          </time>
          {labels.length > 0 && (
            <button title={'分支最新提交 · ' + labels.join(' · ')} onClick={() => set({ section: 'refs' })}>
              {labels[0]}
              {labels.length > 1 ? ' +' + (labels.length - 1) : ''}
            </button>
          )}
        </div>
      </div>
      <div className="inspector-tabs" role="group" aria-label="提交详情">
        <button aria-pressed={section === 'files'} onClick={() => set({ section: 'files' })}>
          文件差异
        </button>
        {merge && (
          <button aria-pressed={section === 'merge'} onClick={() => set({ section: 'merge' })}>
            <GitMerge size={13} />
            合并详情
          </button>
        )}
        <button aria-pressed={section === 'refs'} onClick={() => set({ section: 'refs' })}>
          所在分支
        </button>
        <button aria-pressed={section === 'meta'} onClick={() => set({ section: 'meta' })}>
          提交信息
        </button>
      </div>
      {section === 'files' && summary.pending && (
        <div className="git-empty" role="status">
          读取变更文件…
        </div>
      )}
      {(section === 'files' || section === 'meta') && summary.error && (
        <ReadError message={summary.error} retry={summary.retry} target={activeTab} />
      )}
      {section !== 'files' && context.error && (
        <ReadError message={context.error} retry={context.retry} target={activeTab} />
      )}
      {section !== 'files' && context.pending && (
        <p className="context-wait" role="status">
          正在核对提交和分支引用…
        </p>
      )}
      {section === 'files' && data && (
        <RevisionChanges key={id} {...{ root, revision, filter, change, sample, data }} />
      )}
      {section === 'meta' && <Metadata {...details} busy={summary.pending} summary={data} />}
      {section === 'refs' && context.data && (
        <References
          context={context.data}
          revision={revision}
          info={info}
          root={root}
          sample={sample}
          link={link}
          search={last.search}
          filter={(search) => set({ search })}
          target={last.target}
          select={(target) => set({ target })}
          open={(source) => {
            clear()
            change({ source, side: 'all', mode: 'all' })
          }}
        />
      )}
      {section === 'merge' && merge && (
        <MergeDetails
          {...details}
          root={root}
          sample={sample}
          side={side}
          choose={(side) => set({ side, page: 0 })}
          page={page}
          go={(page) => set({ page })}
        />
      )}
    </div>
  )
}
function RevisionChanges({
  data,
  revision,
  root,
  filter,
  change,
  sample,
}: Pick<Props, 'root' | 'filter' | 'change' | 'sample'> & { data: RevisionSummary; revision: Revision }) {
  const id = revision.id
  const files = useRevisionFiles(data.files, filter.file)
  const file = files.active
  const pair = useLocalRead<Pair>(file ? JSON.stringify([root, id, file.path]) : '', async () =>
    sample
      ? samplePair(root, revision, file!.path)
      : invoke('git_revision_diff', { path: root, id, file: file!.path }),
  )
  if (!data.files.length) return <div className="git-empty">与父版本相比，没有文件内容变更。</div>
  return (
    <>
      <div className="revision-files" onKeyDown={files.navigate}>
        <div className="log-caption">
          <span title={data.parents[0]}>
            {data.parents.length > 1 ? '对比第一父提交' : '变更文件'} · {files.count}
          </span>
          {data.files.length > 5 && <FileFilter list={files} />}
          {file && (
            <button
              title="仅显示这个路径的历史"
              disabled={filter.file === file.path}
              onClick={() => change({ ...filter, file: file.path })}
            >
              <FileClock size={13} />
              文件历史
            </button>
          )}
        </div>
        <div className="revision-file-scroll" ref={files.list}>
          <RevisionRows list={files} />
          {!file && <div className="git-empty">没有匹配的文件</div>}
        </div>
      </div>
      {file && (
        <div className="revision-preview">
          <ModeChange file={file} />
          {pair.pending && (
            <div className="git-empty" role="status">
              读取文件差异…
            </div>
          )}
          {pair.error && <ReadError message={pair.error} retry={pair.retry} target={files.selectedRow} />}
          {pair.data && <MiniDiff key={JSON.stringify([id, file.path])} detail={pair.data} canSplit />}
        </div>
      )}
    </>
  )
}
