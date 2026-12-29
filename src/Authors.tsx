import { useEffect, useState, type RefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Item } from './model'
import type { Revision } from './git'
import { localTime, unixTime } from './commitTime'
import './reviewMeta.css'

type Block = { start: number; count: number; id: string; author: string; subject: string; timestamp: number }
type Context = { item: Item; stage: boolean; since: boolean }
function localStatus({ item: { file: f }, stage }: Context) {
  if (stage) return '已暂存 · 未提交'
  if (f.kind === 'U') return '未跟踪'
  if (f.unstaged) return '工作区未提交'
  if (f.staged) return '已暂存 · 未提交'
  return ''
}
function commits({ item: { repo, file }, stage, since }: Context) {
  return [
    since || !(stage ? file.head : file.old) ? undefined : stage ? repo.headCommit : repo.originCommit,
    file.head || file.committed ? repo.headCommit : undefined,
  ]
}
function describe(c: Revision) {
  return [c.author || '未知作者', localTime(c.authorDate || c.date), c.id.slice(0, 9), c.subject].join(' · ')
}
export function Authors(props: Context & { labels: string[]; split: boolean }) {
  const {
    item: { repo, file },
    labels,
    split,
  } = props
  const [left, right] = commits(props)
  const [info, set] = useState<Record<string, Revision | null>>({})
  useEffect(() => {
    const ids = Array.from(new Set([left, right].filter((c): c is string => !!c && c !== '(initial)')))
    if (!ids.length) return
    let active = true
    const timer = setTimeout(() => {
      invoke<(Revision | null)[]>('file_authors', { path: repo.root, file: file.path, commits: ids })
        .then((entries) => {
          if (active) set(Object.fromEntries(ids.map((id, i) => [id, entries[i]])))
        })
        .catch(() => {
          if (active) set(Object.fromEntries(ids.map((id) => [id, null])))
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [left, right, repo.root, file.path])
  return (
    <div className={'legends ' + (split ? '' : 'single')}>
      {labels.map((text, i) => {
        const id = i ? right : left
        const rev = id ? info[id] : undefined
        const status = i ? localStatus(props) : ''
        const author = rev
          ? (status ? '最近提交 · ' : '') + (rev.author || '未知作者')
          : rev === null
            ? '无可用记录'
            : ''
        const title = [text, status, rev ? (status ? '最近提交 · ' : '') + describe(rev) : author]
          .filter(Boolean)
          .join(' · ')
        return (
          <span key={i} title={title}>
            <span className="version-label">
              {!split && i ? '→ ' : ''}
              {text}
            </span>
            {status && <small>{status}</small>}
            {author && <b>{author}</b>}
          </span>
        )
      })}
    </div>
  )
}

export function LineAuthors(
  props: Context & { area: RefObject<HTMLDivElement | null>; after: string; before: string; split: boolean },
) {
  const {
    area,
    item: { repo, file },
    stage,
    since,
    after,
    before,
    split,
  } = props
  const [left, right] = commits(props)
  const status = localStatus(props)
  const [tip, setTip] = useState<{ x: number; y: number; above: boolean; text: string }>()
  useEffect(() => {
    const el = area.current
    if (!el) return
    const cache = new Map<string, Block[]>()
    let selected = '',
      timer: number | undefined,
      active = true
    let pending = Promise.resolve()
    const counts = [before, after].map((s) => s.split('\n').length - Number(s.endsWith('\n')))
    function hide() {
      selected = ''
      clearTimeout(timer)
      setTip(undefined)
    }
    function enter(e: MouseEvent | FocusEvent) {
      const target = e.target as HTMLElement
      const cell = target.closest('.cell')
      const line =
        target.closest<HTMLElement>('[data-line]') ??
        cell?.querySelector<HTMLElement>('[data-line^=R]') ??
        cell?.querySelector<HTMLElement>('[data-line]')
      const key = line?.dataset.line
      if (!key || !cell) {
        hide()
        return
      }
      if (selected === key) return
      hide()
      selected = key
      const newer = key[0] === 'R',
        n = Number(key.slice(1))
      const id = newer ? right : left
      const rect = cell.getBoundingClientRect()
      const x = Math.max(
        8,
        Math.min(innerWidth - 368, e instanceof MouseEvent ? e.clientX + 12 : rect.left + 16),
      )
      const y = e instanceof MouseEvent ? e.clientY : Math.max(8, Math.min(rect.top, innerHeight - 10))
      const above = y > 130
      const display = (text: string) => {
        if (active && key === selected) setTip({ x, y: above ? y - 14 : y + 18, above, text })
      }
      timer = window.setTimeout(() => {
        if (!newer && since) {
          display('上次审阅快照 · 无提交记录')
          return
        }
        if (!id || id === '(initial)' || (newer && !file.head)) {
          display(newer && status ? status : '无可用提交记录')
          return
        }
        const start = Math.floor((n - 1) / 128) * 128 + 1
        const end = Math.min(counts[Number(newer)], start + 127)
        const local = !!(newer && status)
        const k = [id, local, start, end].join(':')
        if (!cache.has(k)) display('正在读取行记录…')
        pending = pending
          .then(async () => {
            if (!active || selected !== key) return
            let blocks = cache.get(k)
            if (!blocks) {
              blocks = await invoke<Block[]>('line_authors', {
                path: repo.root,
                query: {
                  commit: id,
                  file: file.path,
                  start,
                  end,
                  contents: local ? after : null,
                },
              })
              if (cache.size >= 8) cache.delete(cache.keys().next().value!)
              cache.set(k, blocks)
            }
            const b = blocks.find((b) => n >= b.start && n < b.start + b.count)
            if (!b) display('无可用提交记录')
            else if (/^0+$/.test(b.id)) display(status || '未提交')
            else display(describe({ ...b, date: unixTime(b.timestamp) }))
          })
          .catch(() => display('行记录暂不可用，请刷新后重试'))
      }, 320)
    }
    el.addEventListener('mouseover', enter)
    el.addEventListener('focusin', enter)
    el.addEventListener('mouseleave', hide)
    el.addEventListener('focusout', hide)
    el.addEventListener('scroll', hide)
    window.addEventListener('resize', hide)
    return () => {
      active = false
      clearTimeout(timer)
      el.removeEventListener('mouseover', enter)
      el.removeEventListener('focusin', enter)
      el.removeEventListener('mouseleave', hide)
      el.removeEventListener('focusout', hide)
      el.removeEventListener('scroll', hide)
      window.removeEventListener('resize', hide)
    }
  }, [left, right, status, area, stage, since, after, before, split, file.path, file.head, repo.root])
  return tip ? (
    <div
      role="tooltip"
      className="line-history"
      style={{ left: tip.x, top: tip.y, transform: tip.above ? 'translateY(-100%)' : undefined }}
    >
      {tip.text}
    </div>
  ) : null
}
