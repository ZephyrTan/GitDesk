import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Cloud, GitBranch, Search } from 'lucide-react'
import { matchingBranches, switchChoices, type Info } from './git'
import './branches.css'

const pageSize = 50

type Props = {
  info?: Info
  disabled: boolean
  onPreview: (ref: string) => void
}

export function BranchPicker({ info, disabled, onPreview }: Props) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const choices = useMemo(() => (info ? switchChoices(info) : []), [info])
  const matches = useMemo(() => matchingBranches(choices, query), [choices, query])
  useEffect(() => {
    if (info) search.current?.focus()
  }, [info])
  return (
    <>
      <label className="branch-search">
        <Search size={15} />
        <input
          ref={search}
          type="search"
          value={query}
          aria-label="搜索本地或远端分支"
          placeholder="搜索本地或远端分支"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setLimit(pageSize)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || disabled) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              list.current?.querySelector('button')?.focus()
            } else if (e.key === 'Enter' && matches.length === 1) {
              e.preventDefault()
              onPreview(matches[0].source)
            }
          }}
        />
        <span role="status">{matches.length} 个可选</span>
      </label>
      <div
        className="branch-list"
        ref={list}
        aria-label="可切换分支"
        role="group"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const target = e.target as HTMLButtonElement
          const next = e.key === 'ArrowDown' ? target.nextElementSibling : target.previousElementSibling
          if (next instanceof HTMLButtonElement) next.focus()
          else if (e.key === 'ArrowUp') search.current?.focus()
        }}
      >
        {matches.slice(0, limit).map(({ ref, label, source, remote }) => {
          const Icon = remote ? Cloud : GitBranch
          const hint = !remote ? '本地' : source === ref ? '新建并跟踪' : '切换同名本地'
          return (
            <button
              key={ref}
              disabled={disabled}
              onClick={() => onPreview(source)}
              title={label + ' · ' + hint + ' · 点击预览'}
            >
              <Icon size={15} />
              <span>{label}</span>
              <small>{hint}</small>
              <ChevronRight size={14} />
            </button>
          )
        })}
        {matches.length > limit && (
          <button className="branch-more" onClick={() => setLimit((n) => n + pageSize)}>
            显示更多 · 剩余 {matches.length - limit} 个
          </button>
        )}
        {!matches.length && (
          <div className="git-empty">
            {!info ? '暂无分支信息' : query.trim() ? '没有匹配的分支' : '暂无其他可切换分支'}
          </div>
        )}
      </div>
      <small>选择分支先预览，确认后才切换。远端列表来自本机记录，可在「获取远端」更新。</small>
    </>
  )
}
