import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  Cloud,
  CloudDownload,
  GitBranch,
  GitBranchPlus,
  GitCompare,
  GitMerge,
  History,
  Search,
  Star,
  X,
} from 'lucide-react'
import { BranchCopy, plainTab } from './BranchPicker'
import { branchDirectory, matchingBranches, shortRef, type Info, type Revision } from './git'
import { invoke } from '@tauri-apps/api/core'
import { useLocalRead } from './useLocalRead'
import { ReadError } from './ReadError'
import { usePanelNavigation } from './usePanelNavigation'
import { samplePage, sampleCoverage } from './sampleHistory'
import { branchRelation, relationLabel, type Direction, type Coverage, type Relation } from './history'
import { localTime, timeHint } from './commitTime'
import './branchBrowser.css'

type Props = {
  info: Info
  root: string
  sample: boolean
  favorites: string[]
  saveFavorites: (refs: string[]) => void
  disabled: boolean
  create: (source: string) => void
  history: (source: string, side: Direction, entry?: 'files' | 'trace') => void
  merge: (ref: string) => void
  onPreview: (source: string) => void
  fetch: () => void
}
const groups = [
  ['all', '全部'],
  ['local', '本地'],
  ['remote', '远端'],
  ['stars', '收藏'],
] as const
const page = 60
export function BranchBrowser({
  info,
  root,
  sample,
  favorites,
  saveFavorites,
  disabled,
  create,
  history,
  merge,
  onPreview,
  fetch,
}: Props) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const items = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [ref, setRef] = useState('')
  const [group, setGroup] = useState<(typeof groups)[number][0]>('all')
  const [relation, setRelation] = useState<Relation>('all')
  const [limit, more] = useState(page)
  const rows = useMemo(() => branchDirectory(info, favorites), [info, favorites])
  const base = info.head
  const coverage = useLocalRead<Coverage>(
    base ? JSON.stringify([root, base]) : '',
    async () => (sample ? sampleCoverage(info) : invoke('git_branch_coverage', { path: root, head: base })),
    0,
  )
  const scope = useMemo(
    () =>
      matchingBranches(
        group === 'all'
          ? rows
          : rows.filter((r) => (group === 'stars' ? r.favorite : group === 'remote' ? r.remote : !r.remote)),
        query,
      ),
    [rows, group, query],
  )
  const included = useMemo(() => branchRelation(scope, 'included', coverage.data), [scope, coverage.data])
  const additional = useMemo(() => branchRelation(scope, 'new', coverage.data), [scope, coverage.data])
  const matches = relation === 'included' ? included : relation === 'new' ? additional : scope
  // Removing a star can move a branch thousands of places down the list.
  // Keep that row pinned in view without mounting every intervening result.
  const selected = matches.find((r) => r.ref === ref) ?? matches[0]
  const at = matches.indexOf(selected)
  const displayed = matches.slice(0, limit)
  if (at >= limit) displayed.unshift(selected)
  const tip = selected?.tip
  const source = selected?.ref
  const needsCompare = !!base && !!tip && source && tip !== base
  const compared = useLocalRead<{ incoming: number; outgoing: number; latest?: Revision }>(
    needsCompare ? JSON.stringify([root, base, source, tip]) : '',
    async () => {
      if (sample) {
        const rows = (side: Direction) => samplePage(info, { source, side }, root).commits
        return {
          incoming: rows('incoming').length,
          outgoing: rows('outgoing').length,
          latest: rows('all')[0],
        }
      }
      return invoke('git_compare', { path: root, head: base, source, tip })
    },
    sample ? 0 : 150,
  )
  const counts = tip && tip === base ? { outgoing: 0, incoming: 0 } : compared.data
  const latest = compared.data?.latest ?? (tip && info.history.find((c) => c.id === tip))
  function search(q: string) {
    setQuery(q)
    more(page)
    setRef(q ? '' : (selected?.ref ?? ''))
    if (items.current) items.current.scrollTop = 0
  }
  function choose(i: number) {
    if (!matches[i]) return
    if (i >= limit && i <= limit + page) more(i + page)
    setRef(matches[i].ref)
  }
  usePanelNavigation(input, {
    search: input,
    move: (by) => {
      input.current?.focus({ preventScroll: true })
      choose(at + by)
    },
  })
  function favorite(value: string) {
    const next = new Set(favorites)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    saveFavorites(Array.from(next))
    setRef(value)
  }
  useLayoutEffect(() => {
    if (!disabled) input.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    items.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [at, selected?.ref, limit])
  useLayoutEffect(() => {
    if (detail.current) detail.current.scrollTop = 0
  }, [source])
  const current = selected?.current
  const tracking = selected?.remote && selected.source === selected.ref
  const counterpart = selected?.remote && !tracking && selected.source
  const label = tracking ? '新建并跟踪' : counterpart ? '切换同名本地分支' : '切换分支'
  const from = current ? '' : selected?.ref
  function filterRelation(value: Relation) {
    setRelation(value)
    search(query)
    setRef('')
    input.current?.focus()
  }
  return (
    <div className="branch-browser">
      <div className="branch-navigator">
        <label className="search">
          <Search size={15} />
          <input
            ref={input}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-label="搜索本地或远端分支"
            placeholder="搜索本地或远端分支"
            value={query}
            onChange={(e) => search(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            aria-controls={id}
            aria-activedescendant={selected ? id + '-' + at : undefined}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                search('')
                return
              }
              if (!selected) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                choose(Math.max(0, Math.min(matches.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))))
                return
              }
              if (plainTab(e) && query && query !== selected.label && (matches.length === 1 || ref)) {
                e.preventDefault()
                search(selected.label)
                setRef(selected.ref)
                return
              }
              if (e.key === 'Enter' && !disabled && selected.source) {
                e.preventDefault()
                onPreview(selected.source)
              }
            }}
          />
          {query && (
            <button
              aria-label="清空分支筛选"
              onClick={() => {
                search('')
                input.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
        </label>
        <div className="branch-filters" role="group" aria-label="分支来源">
          {groups.map(([key, name]) => (
            <button
              key={key}
              aria-pressed={group === key}
              onClick={() => {
                setGroup(key)
                search(query)
                setRef('')
                input.current?.focus()
              }}
            >
              {key === 'stars' && <Star size={12} />}
              {name}
            </button>
          ))}
          <span className="grow" />
          <small>{matches.length}</small>
        </div>
        {base && (
          <div
            className="branch-coverage"
            role="group"
            aria-label="合入情况"
            title="按当前提交可追溯的历史判断，包含快进更新，不统计当前分支本身。"
          >
            <GitMerge size={14} />
            <button aria-pressed={relation === 'all'} onClick={() => filterRelation('all')}>
              不限
            </button>
            {coverage.pending && <span role="status">正在核对合入情况…</span>}
            {coverage.error && (
              <button
                title={coverage.error}
                onClick={() => {
                  input.current?.focus({ preventScroll: true })
                  coverage.retry()
                }}
              >
                合入情况读取失败，重试
              </button>
            )}
            {coverage.data && (
              <>
                <button aria-pressed={relation === 'included'} onClick={() => filterRelation('included')}>
                  已包含 <b>{included.length}</b>
                </button>
                <button aria-pressed={relation === 'new'} onClick={() => filterRelation('new')}>
                  {coverage.data.shallow ? '未确认' : '有新提交'} <b>{additional.length}</b>
                </button>
              </>
            )}
          </div>
        )}
        <div ref={items} className="branch-items">
          <div id={id} role="listbox" aria-label="可用分支">
            {displayed.map((r, j) => {
              const i = at >= limit ? (j === 0 ? at : j - 1) : j
              const Icon = r.remote ? Cloud : GitBranch
              return (
                <button
                  type="button"
                  role="option"
                  tabIndex={-1}
                  key={r.ref}
                  title={r.label}
                  aria-selected={selected === r}
                  id={id + '-' + i}
                  onClick={() => {
                    choose(i)
                    input.current?.focus({ preventScroll: true })
                  }}
                >
                  <Icon size={15} />
                  <span>{r.label}</span>
                  {r.favorite && <Star size={13} className="favorite-icon" fill="currentColor" />}
                  {r.current ? (
                    <small>
                      <Check size={13} />
                      当前
                    </small>
                  ) : (
                    <small>
                      {r.tip && coverage.data?.branches[r.ref] === r.tip ? (
                        <>
                          <Check size={12} />
                          已包含
                        </>
                      ) : r.remote ? (
                        '远端'
                      ) : (
                        '本地'
                      )}
                    </small>
                  )}
                </button>
              )
            })}
          </div>
          {matches.length > limit && (
            <button className="more" onClick={() => more((n) => n + page)}>
              显示更多分支
            </button>
          )}
          {!matches.length && (
            <div className="git-empty">
              {relation !== 'all' ? (
                <div>
                  没有符合条件的分支<button onClick={() => filterRelation('all')}>清除合入筛选</button>
                </div>
              ) : query ? (
                '没有匹配的分支'
              ) : group === 'stars' ? (
                '选择分支后点星标即可收藏'
              ) : (
                '这里还没有分支'
              )}
            </div>
          )}
        </div>
      </div>
      <div className="branch-detail" ref={detail}>
        {selected ? (
          <div className="branch-profile">
            <div className="branch-kind">
              <span>{current ? '当前分支' : selected.remote ? '远端跟踪分支' : '本地分支'}</span>
              {tip && <code>{tip.slice(0, 8)}</code>}
              <span className="grow" />
              <BranchCopy name={selected.label} label="复制分支名" />
              <button
                className="icon"
                aria-pressed={selected.favorite}
                title={selected.favorite ? '取消收藏分支' : '收藏分支'}
                onClick={() => favorite(selected.ref)}
              >
                <Star size={16} fill={selected.favorite ? 'currentColor' : 'none'} />
              </button>
            </div>
            <h3>{selected.label}</h3>
            {latest && (
              <div className="branch-last">
                <p className="branch-subject" title={latest.subject}>
                  {latest.subject}
                </p>
                <small title={timeHint(latest.date)}>
                  {latest.author} · {localTime(latest.date)}
                </small>
              </div>
            )}
            {!current && base && tip && (
              <div className="branch-compare">
                <small>
                  {counts
                    ? relationLabel(counts.incoming, counts.outgoing, coverage.data?.shallow)
                    : '各分支独有的提交'}
                </small>
                {compared.pending && <p role="status">正在比较本机记录…</p>}
                {compared.error && (
                  <ReadError message={compared.error} retry={compared.retry} target={() => input.current} />
                )}
                {counts && (
                  <div>
                    <button
                      onClick={() => history(selected.ref, 'incoming')}
                      title={'只在 ' + selected.label + ' 上的提交'}
                    >
                      <span>{selected.label}</span>
                      <strong>{counts.incoming}</strong>条<ArrowRight size={13} />
                    </button>
                    <button
                      onClick={() => history(selected.ref, 'outgoing')}
                      title={'只在 ' + info.branch + ' 上的提交'}
                    >
                      <span>{info.branch}</span>
                      <small>当前</small>
                      <strong>{counts.outgoing}</strong>条<ArrowRight size={13} />
                    </button>
                  </div>
                )}
              </div>
            )}
            {current && info.upstream && (
              <p>
                跟踪 {info.upstream.remote}/{info.upstream.branch}
              </p>
            )}
            {current && coverage.data && (
              <p className="branch-explanation">
                已包含的分支可以从当前提交追溯到，含快进更新。
                {coverage.data.shallow
                  ? '浅克隆可能缺少更早的合并记录。'
                  : '压缩合并或变基后，原提交可能无法追溯。'}
              </p>
            )}
            {!current && selected.source && (
              <div className="switch-block">
                <p>
                  {tracking
                    ? '切换时新建本地分支，跟踪所选远端。'
                    : counterpart
                      ? '已有本地分支 ' + shortRef(counterpart) + '，切换不会更新它的内容。'
                      : '工作区干净后可切换，先查看会改变的文件。'}
                </p>
                <button className="primary" disabled={disabled} onClick={() => onPreview(selected.source!)}>
                  预览{label}
                  <ArrowRight size={14} />
                </button>
              </div>
            )}
            {selected.remote && !selected.source && <p>可直接比较远端记录与当前分支。</p>}
            <div className="branch-links">
              {!current && counts?.incoming === 0 && (
                <button
                  className="branch-trace"
                  title="追溯这个分支的最新提交如何进入当前分支"
                  onClick={() => history(selected.ref, 'all', 'trace')}
                >
                  <GitMerge size={16} />
                  追溯合入当前分支的记录
                </button>
              )}
              {!current && (
                <button disabled={!base || !tip} onClick={() => history(selected.ref, 'all', 'files')}>
                  <GitCompare size={16} />
                  与当前分支比较文件
                </button>
              )}
              <button onClick={() => history(from, 'all')}>
                <History size={16} />
                查看提交历史
              </button>
              <button disabled={disabled} onClick={() => create(from)}>
                <GitBranchPlus size={16} />
                从这里新建分支
              </button>
              {!current && (
                <button disabled={disabled || counts?.incoming === 0} onClick={() => merge(selected.ref)}>
                  <GitMerge size={16} />
                  {counts?.incoming === 0 ? '当前分支已包含，无需合并' : '合并到当前分支'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="git-empty">选择一个分支查看可用操作</div>
        )}
        <div className="branch-end">
          <small>远端分支显示本机上次获取的记录</small>
          <button disabled={disabled || !info.remotes.length} onClick={fetch}>
            <CloudDownload size={14} />
            获取远端
          </button>
        </div>
      </div>
    </div>
  )
}
