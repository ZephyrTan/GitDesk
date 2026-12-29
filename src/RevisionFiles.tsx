import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { FileGlyph } from './FileGlyph'
import { name } from './model'
import type { RevisionFile } from './history'

const size = 60
// Both snapshot comparisons and a single commit can contain 10,000 files.
// Start on the page containing the selected path, including after reversing.
export function useRevisionFiles(files?: RevisionFile[], initial?: string) {
  const [selected, choose] = useState(initial)
  const [query, filter] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? (files?.filter((f) => f.path.toLowerCase().includes(q)) ?? []) : (files ?? [])
  }, [files, query])
  const at = Math.max(
    0,
    rows.findIndex((f) => f.path === selected),
  )
  const active = rows[at]
  function type(value: string) {
    // Clearing a filter keeps the inspected file, even on a later page.
    if (!value.trim() && active) choose(active.path)
    filter(value)
  }
  const offset = Math.floor(at / size) * size
  const selectedRow = () => list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
  const keyboardFocus = useRef('')
  function move(index: number, focus = true) {
    if (!rows[index]) return
    if (index === at) {
      if (focus) selectedRow()?.focus({ preventScroll: true })
      return
    }
    keyboardFocus.current = focus ? rows[index].path : ''
    choose(rows[index].path)
  }
  function navigate(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      type('')
      input.current?.focus()
      return
    }
    if (e.target !== input.current && !(e.target as HTMLElement).closest('.log-file')) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      move(at + (e.key === 'ArrowDown' ? 1 : -1), e.target !== input.current)
    }
    if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault()
      move(at)
    }
  }
  useLayoutEffect(() => {
    const box = list.current
    const target = selectedRow()
    if (!box || !target) return
    if (keyboardFocus.current === active?.path) target.focus({ preventScroll: true })
    keyboardFocus.current = ''
    // Do not scroll the surrounding inspector while it is reading a revision.
    const rect = box.getBoundingClientRect()
    const row = target.getBoundingClientRect()
    if (row.top < rect.top) box.scrollTop -= rect.top - row.top
    else if (row.bottom > rect.bottom) box.scrollTop += row.bottom - rect.bottom
  }, [at, rows])
  return {
    query,
    type,
    list,
    input,
    navigate,
    active,
    selectedRow,
    offset,
    move,
    step: (delta: number) => move(Math.max(0, Math.min(rows.length - 1, at + delta))),
    rows,
    count: rows.length + (query && files ? ' / ' + files.length : ''),
  }
}
type Props = { list: ReturnType<typeof useRevisionFiles> }
export function FileFilter({ list: { input, query, type } }: Props) {
  return (
    <label className="search log-search">
      <Search size={14} />
      <input
        ref={input}
        value={query}
        aria-label="筛选差异文件"
        placeholder="筛选文件或路径"
        onChange={(e) => type(e.target.value)}
        maxLength={256}
      />
      {query && (
        <button
          aria-label="清空筛选"
          onClick={() => {
            type('')
            input.current?.focus()
          }}
        >
          <X size={13} />
        </button>
      )}
    </label>
  )
}
export function RevisionRows({ list: { offset, rows, move, active } }: Props) {
  const next = offset + size
  return (
    <>
      {offset > 0 && (
        <button className="more" onClick={() => move(offset - 1)}>
          上一页 · {offset - size + 1} – {offset}
        </button>
      )}
      {rows.slice(offset, next).map((file, index) => {
        const { path, oldMode, mode, kind } = file
        return (
          <button
            className="log-file"
            key={path}
            tabIndex={active === file ? 0 : -1}
            aria-pressed={active === file}
            title={path + ' · ' + oldMode + ' → ' + mode}
            onClick={() => move(offset + index, false)}
          >
            <FileGlyph path={path} />
            <span>
              {path.slice(0, -name(path).length)}
              <b>{name(path)}</b>
            </span>
            <code className={kind}>{kind}</code>
          </button>
        )
      })}
      {rows.length > next && (
        <button className="more" onClick={() => move(next)}>
          下一页 · {next + 1} – {Math.min(rows.length, next + size)}
        </button>
      )}
    </>
  )
}
