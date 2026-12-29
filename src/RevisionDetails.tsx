import { useLayoutEffect, useMemo, useRef, type MouseEventHandler, type RefCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  Search,
  Tag,
  X,
} from 'lucide-react'
import { localTime, originalTime, timeHint } from './commitTime'
import { shortRef, type Info, type Revision } from './git'
import {
  mergeClue,
  revisionReport,
  type ReportDetail,
  type RevisionContext,
  type Introduced,
  type RevisionSummary,
  type Integration,
} from './history'
import { copyFeedback } from './clipboard'
import { sampleIntroduced, sampleTrace } from './sampleHistory'
import { ReadError } from './ReadError'
import { useLocalRead } from './useLocalRead'

export type RevisionLink = (
  c: Revision,
  kind: 'parent' | 'source' | 'trace',
  source?: number,
) => { onClick: MouseEventHandler<HTMLButtonElement>; ref: RefCallback<HTMLButtonElement> }
type DetailProps = {
  revision: Revision
  parents: string[]
  context?: RevisionContext
  links: Map<string, string[]>
  link: RevisionLink
  compareParent: (id: string, label: string) => void
}
function Parent({
  id,
  index,
  context,
  link,
  compareParent,
  links,
  merge,
}: Pick<DetailProps, 'context' | 'link' | 'compareParent' | 'links'> & {
  id: string
  index: number
  merge: boolean
}) {
  const item = context?.parents.find((c) => c.id === id)
  const refs = links.get(id)
  const label = merge ? (index === 0 ? '合入前的基线' : '来源 ' + index) : '父提交'
  return (
    <div className="merge-parent">
      <div className="parent-title">
        <span>{label}</span>
        {item ? (
          <button title={'查看父提交 ' + id} {...link(item, 'parent')}>
            <code>{id.slice(0, 9)}</code>
            <ChevronRight size={12} />
          </button>
        ) : (
          <code title={id}>{id.slice(0, 9)}</code>
        )}
        <button
          title="用此父提交与所选结果比较文件"
          onClick={() => compareParent(id, item?.subject || label)}
        >
          <GitCompare size={14} />
          与结果比较
        </button>
      </div>
      {refs?.length ? (
        <div className="current-tips" title={refs.map(shortRef).join(' · ')}>
          <GitBranch size={13} />
          <span>
            当前指向这里 · {refs.slice(0, 3).map(shortRef).join('、')}
            {refs.length > 3 ? ' 等 ' + refs.length + ' 个分支' : ''}
          </span>
        </div>
      ) : (
        merge && <small className="no-tip">没有分支直接指向这条提交</small>
      )}
      {item && (
        <div className="parent-caption">
          <span title={item.subject}>{item.subject || '无标题提交'}</span>
          <small title={timeHint(item.date)}>
            {item.author || '未知作者'} · {localTime(item.date)}
          </small>
        </div>
      )}
    </div>
  )
}

function DateLine({ label, person, value }: { label: string; person?: string; value?: string }) {
  return (
    <div className="who-when">
      <dt>{label}</dt>
      <dd>
        <b>{person || '未知'}</b>
        <time dateTime={value}>
          {localTime(value)} <small>本机</small>
        </time>
        {value && originalTime(value) !== value && <small>原记录 {originalTime(value)}</small>}
      </dd>
    </div>
  )
}
function CopyReport({
  revision,
  context,
  data,
}: {
  revision: Revision
  context?: RevisionContext
  data?: ReportDetail
}) {
  if (!context || !data) return null
  const label = 'files' in data ? '提交信息' : '合并摘要'
  return (
    <button
      className="copy-report"
      title={'复制' + label + '、父提交、所在分支和标签'}
      onClick={() =>
        void copyFeedback(revisionReport(revision, context, data), label + '已复制').catch(() => {})
      }
    >
      <Copy size={13} />
      复制{label}
    </button>
  )
}
export function Metadata({
  revision,
  summary,
  busy,
  ...props
}: DetailProps & { summary?: RevisionSummary; busy: boolean }) {
  const { parents } = props
  return (
    <div className="commit-metadata">
      <div className="report-head">
        <span role="status">
          {busy
            ? '正在读取提交说明与文件…'
            : summary
              ? '变更 ' + summary.files.length + ' 个文件' + (parents.length > 1 ? ' · 相对第一父提交' : '')
              : '提交详情'}
        </span>
        <CopyReport revision={revision} context={props.context} data={summary} />
      </div>
      <dl>
        <DateLine label="作者" person={revision.author} value={revision.authorDate} />
        <DateLine label="提交者" person={revision.committer} value={revision.date} />
        <div>
          <dt>提交号</dt>
          <dd>
            <code>{revision.id}</code>
          </dd>
        </div>
        <div>
          <dt>提交说明</dt>
          <dd className="commit-body-text">
            {revision.subject || '无标题提交'}
            {summary?.body ? '\n\n' + summary.body : ''}
            {summary?.truncated ? '…（正文仅展示前 8,192 字）' : ''}
          </dd>
        </div>
        <div>
          <dt>父提交</dt>
          <dd>
            {parents.length
              ? parents.map((id) => <code key={id}>{id}</code>)
              : props.context?.shallow
                ? '本机历史从这里开始'
                : '初始提交'}
          </dd>
        </div>
      </dl>
      {parents.length === 1 && <Parent {...props} id={parents[0]} index={0} merge={false} />}
    </div>
  )
}

type TraceProps = { root: string; sample: boolean; revision: Revision; link: RevisionLink }
function IntegrationPoint({
  root,
  sample,
  revision,
  link,
  target,
  tip,
  close,
}: TraceProps & { target: string; tip: string; close: () => void }) {
  const id = revision.id
  const box = useRef<HTMLDivElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  const read = useLocalRead<Integration>(
    JSON.stringify([root, id, target, tip]),
    async () => {
      if (id === tip) return { kind: 'direct' }
      return sample ? sampleTrace(id, tip) : invoke('git_integration', { path: root, id, target, tip })
    },
    0,
  )
  useLayoutEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [target, read.data, read.error])
  const data = read.data
  return (
    <div className="integration-point" ref={box} aria-live="polite">
      <div className="trace-heading">
        <GitMerge size={15} />
        <span>
          追溯至 <b>{shortRef(target)}</b>
        </span>
        <button ref={dismiss} onClick={close} title="收起合入记录">
          <X size={14} />
        </button>
      </div>
      {read.pending && <p role="status">沿第一父提交查找合入点…</p>}
      {read.error && <ReadError message={read.error} retry={read.retry} target={() => dismiss.current} />}
      {data?.kind === 'direct' && (
        <p>此提交就在该分支的主线上。没有单独的合入记录，无法从提交图确定是否发生过快进。</p>
      )}
      {data?.kind === 'merge' && (
        <>
          <p>
            首次随来源 {data.sources.join('、')} 进入这条主线 · {localTime(data.commit.date)}
          </p>
          <button
            className="trace-merge"
            {...link(data.commit, 'trace', data.sources[0])}
            title="展开这次合并的来源与文件"
          >
            <code>{data.commit.id.slice(0, 8)}</code>
            <span>{data.commit.subject}</span>
            <ChevronRight size={14} />
          </button>
        </>
      )}
    </div>
  )
}
export type ReferenceSearch = { query: string; page: number }
type ReferencesProps = TraceProps & {
  context: RevisionContext
  info: Info
  open: (ref: string) => void
  target?: string
  select: (ref?: string) => void
  search?: ReferenceSearch
  filter: (next: ReferenceSearch) => void
}
export function References({
  context,
  revision,
  info,
  open,
  root,
  sample,
  link,
  target,
  select,
  search,
  filter,
}: ReferencesProps) {
  const { query, page } = search ?? { query: '', page: 0 }
  const tags = context.tags
  const current = 'refs/heads/' + info.branch
  const rows = useMemo(() => {
    const lists: [string, string][][] = [[], [], [], []]
    for (const name of Object.keys(context.branches).sort()) {
      const id = context.branches[name]
      const position = name === current ? 0 : id === revision.id ? 1 : name.startsWith('refs/heads/') ? 2 : 3
      lists[position].push([name, id])
    }
    return lists.flat()
  }, [context, current, revision.id])
  const q = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      q ? rows.filter(([ref, tip]) => shortRef(ref).toLowerCase().includes(q) || tip.startsWith(q)) : rows,
    [q, rows],
  )
  const locals = useMemo(() => rows.filter(([ref]) => ref.startsWith('refs/heads/')).length, [rows])
  const update = (text: string) => filter({ query: text, page: 0 })
  const pages = usePagedResults(page, true, (next) => filter({ query, page: next }))
  const size = 40
  return (
    <div className="commit-refs">
      <div className="reference-totals">
        <span>
          <GitBranch size={14} />
          本地 <b>{locals}</b>
        </span>
        <span>
          <Cloud size={15} />
          远端跟踪 <b>{rows.length - locals}</b>
        </span>
        <span>
          <Tag size={13} />
          标签 <b>{tags.length}</b>
        </span>
      </div>
      <p>
        点分支名追溯这条提交的合入记录。远端跟踪分支以本机上次获取为准。
        {context.shallow ? '浅克隆可能缺少记录。' : ''}
      </p>
      {tags.length > 0 && (
        <div className="commit-tags">
          {tags.slice(0, 60).map((tag) => (
            <span key={tag}>
              <Tag size={12} />
              {tag}
            </span>
          ))}
          {tags.length > 60 && <small>仅显示前 60 个标签</small>}
        </div>
      )}
      {rows.length > 0 && (
        <label className="search">
          <Search size={14} />
          <input
            aria-label="筛选包含此提交的分支"
            placeholder="筛选分支名或分支最新提交号"
            value={query}
            onChange={(e) => update(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === 'Escape' && query) {
                e.preventDefault()
                update('')
              }
            }}
          />
          {query && (
            <button onClick={() => update('')} aria-label="清除分支搜索">
              <X size={13} />
            </button>
          )}
        </label>
      )}
      {target &&
        (context.branches[target] && info.refTips?.[target] === context.branches[target] ? (
          <IntegrationPoint
            {...{ root, sample, revision, link, target }}
            tip={context.branches[target]}
            close={() => select()}
          />
        ) : (
          <p role="alert">分支记录已变化，请刷新后重新选择。</p>
        ))}
      <div className="ref-results" ref={pages.list}>
        {matches.slice(page * size, (page + 1) * size).map(([ref, tip]) => {
          const remote = ref.startsWith('refs/remotes/')
          const Icon = remote ? Cloud : GitBranch
          const known = info.refTips?.[ref] === tip
          const name = shortRef(ref)
          return (
            <div className="ref-row" key={ref}>
              <button
                disabled={!known}
                aria-pressed={target === ref}
                title={(known ? '追溯合入记录 · ' : '分支已变化，请刷新 · ') + name + ' · ' + tip}
                onClick={() => select(target === ref ? undefined : ref)}
              >
                <Icon size={14} />
                <span>{name}</span>
                {ref === current && <b>当前</b>}
                {tip === revision.id && <b>最新</b>}
                <code>{tip.slice(0, 8)}</code>
              </button>
              <button
                disabled={!known}
                title={'查看分支历史 · ' + name}
                onClick={() => open(ref === current ? '' : ref)}
              >
                历史
                <ChevronRight size={13} />
              </button>
            </div>
          )
        })}
        {!matches.length && (
          <div className="git-empty">{rows.length ? '没有匹配的分支' : '当前可见分支均未包含此提交'}</div>
        )}
      </div>
      {matches.length > size && (
        <Pagination
          page={page}
          total={matches.length}
          go={pages.move}
          more={(page + 1) * size < matches.length}
        />
      )}
    </div>
  )
}

function usePagedResults(page: number, ready: boolean, go: (page: number) => void) {
  const list = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  const requested = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (requested.current !== page || !ready) return
    requested.current = undefined
    const active = document.activeElement
    if (
      active !== document.body &&
      active !== heading.current &&
      !active?.closest('.relation-pages,.read-error')
    )
      return
    const first = list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    first?.scrollIntoView({ block: 'center' })
  }, [page, ready])
  return {
    list,
    heading,
    move: (next: number) => {
      requested.current = next
      go(next)
    },
  }
}
function Pagination({
  page,
  total,
  go,
  more,
}: {
  page: number
  total: number
  go: (page: number) => void
  more: boolean
}) {
  return (
    <div className="relation-pages">
      <button disabled={page === 0} onClick={() => go(page - 1)}>
        <ChevronLeft size={14} />
        上一页
      </button>
      <span>
        {page * 40 + 1}–{Math.min((page + 1) * 40, total)} / {total}
      </span>
      <button disabled={!more} onClick={() => go(page + 1)}>
        下一页
        <ChevronRight size={14} />
      </button>
    </div>
  )
}
function Contributions({
  root,
  sample,
  revision,
  source,
  side,
  context,
  link,
  page,
  go,
}: TraceProps & {
  source: string
  side: number
  context?: RevisionContext
  page: number
  go: (page: number) => void
}) {
  const id = revision.id
  const result = useLocalRead<Introduced>(JSON.stringify([root, id, source, page]), async () =>
    sample
      ? sampleIntroduced(revision, source)
      : invoke('git_merge_history', { path: root, id, parent: source, skip: page * 40 }),
  )
  const data = result.data
  const pages = usePagedResults(page, !!data, go)
  return (
    <div className="merge-contributions">
      <div className="introduced-title" ref={pages.heading} tabIndex={-1}>
        <GitCommitHorizontal size={16} />
        此次带入的提交 {data && <b>{data.total}</b>}
        <CopyReport revision={revision} context={context} data={data && { side, total: data.total }} />
      </div>
      <p>
        来源 <code>{source.slice(0, 8)}</code> 比第一父提交多出的记录。
        {(revision.parents?.length ?? 0) > 2 ? '不同来源可能包含相同提交。' : ''}
      </p>
      {result.error && (
        <ReadError message={result.error} retry={result.retry} target={() => pages.heading.current} />
      )}
      {result.pending && <p role="status">正在追溯来源…</p>}
      {data && (
        <>
          <div ref={pages.list}>
            {data.commits.map((item) => (
              <button
                className="contribution"
                key={item.id}
                title={item.subject + ' · ' + item.id}
                {...link(item, 'source')}
              >
                <span>{item.subject || '无标题提交'}</span>
                <small>
                  <code>{item.id.slice(0, 8)}</code>
                  <span>{item.author || '未知作者'}</span>
                  <time title={timeHint(item.date)}>{localTime(item.date)}</time>
                </small>
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
          {!data.total && <p>来源的提交此前已全部包含在基线中。</p>}
          {data.total > 40 && (
            <Pagination page={page} total={data.total} more={data.more && page < 49} go={pages.move} />
          )}
          {data.total > 2000 && <p>仅可浏览前 2,000 条记录。</p>}
        </>
      )}
    </div>
  )
}
export function MergeDetails({
  root,
  sample,
  side,
  choose,
  page,
  go,
  ...props
}: DetailProps & {
  root: string
  sample: boolean
  side: number
  choose: (index: number) => void
  page: number
  go: (page: number) => void
}) {
  const { revision, parents, context, links } = props
  const index = parents[side] && side > 0 ? side : 1
  const clue = mergeClue(revision)
  return (
    <div className="merge-details">
      <div className="merge-hint">
        <GitMerge size={17} />
        <div>
          {clue ? (
            <>
              <span>标题线索{clue.request ? ' · ' + clue.request : ''}</span>
              <div>
                <strong>{clue.source}</strong>
                {clue.target && (
                  <>
                    <ArrowRight size={13} />
                    <strong>{clue.target}</strong>
                  </>
                )}
              </div>
            </>
          ) : (
            <span>提交标题没有标明来源分支</span>
          )}
          <p>父提交由 Git 记录。分支名来自标题或现有引用，分支可能已移动或删除。</p>
          {context?.shallow && <p>这是浅克隆，合入记录可能不完整。</p>}
        </div>
      </div>
      {parents.length > 2 && (
        <label className="merge-source-picker">
          选择合入来源
          <select aria-label="选择合入来源" value={index} onChange={(e) => choose(Number(e.target.value))}>
            {parents.slice(1).map((id, i) => (
              <option key={id} value={i + 1}>
                来源 {i + 1} · {id.slice(0, 8)} {links.get(id)?.slice(0, 1).map(shortRef)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="merge-parents">
        <Parent {...props} index={0} id={parents[0]} merge />
        <Parent {...props} index={index} id={parents[index]} merge />
      </div>
      {index >= 32 && <p>超过前 32 个父提交，此处仅展示提交号和比较入口。</p>}
      <Contributions
        {...{ root, sample, revision, context, link: props.link, page, go }}
        side={index}
        source={parents[index]}
      />
    </div>
  )
}
