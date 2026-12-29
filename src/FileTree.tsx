import { useLayoutEffect, useMemo, useRef, useState, Fragment, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, FolderClosed, FolderOpen } from 'lucide-react'
import { contextTrigger, type MenuPosition } from './ContextMenu'
import { name } from './model'
import { type Folder, type Tree, reveal, rowWindow, unfolded } from './tree'
import './tree.css'

type Props<T> = {
  tree: Tree<T>
  folderMenu?: (path: string, position: MenuPosition) => void
  active?: string
  revealId?: number
  limit: number
  renderFile: (file: T, depth: number) => ReactNode
  count: (folder: Folder) => string
  checkbox?: (folder: Folder) => ReactNode
}
export function indent(depth: number) {
  return 10 + Math.min(depth, 5) * 13
}
export function FileTree<T>({
  tree,
  active,
  revealId,
  renderFile,
  count,
  checkbox,
  folderMenu,
  limit,
}: Props<T>) {
  const [fold, setFold] = useState(() => new Set<string>())
  const box = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ start: 0, end: limit })
  const rowHeight = checkbox ? 36 : 30
  const lastActive = useRef<string>('')
  const rows = useMemo(() => unfolded(tree, fold), [tree, fold])
  useLayoutEffect(() => {
    if (active) {
      lastActive.current = ''
      setFold((old) => reveal(old, active))
    }
  }, [active, revealId])
  useLayoutEffect(() => {
    const el = box.current
    const scroller = el?.closest<HTMLElement>('nav, .git-files')
    if (!el || !scroller) return
    const position = () =>
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop
    if (!active) lastActive.current = ''
    if (active && lastActive.current !== active) {
      const index = rows.findIndex((row) => row.kind === 'file' && row.path === active)
      if (index >= 0) {
        lastActive.current = active
        const y = position() + index * rowHeight
        if (y < 0) scroller.scrollTop += y
        else if (y + rowHeight > scroller.clientHeight)
          scroller.scrollTop += y + rowHeight - scroller.clientHeight
      }
    }
    if (rows.length <= limit) {
      setRange((prev) => (prev.start === 0 && prev.end === limit ? prev : { start: 0, end: limit }))
      return
    }
    const update = () => {
      const bounds = rowWindow(rows.length, position(), scroller.clientHeight, rowHeight, limit)
      setRange((prev) => (prev.start === bounds.start && prev.end === bounds.end ? prev : bounds))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(scroller)
    // In the sidebar, a fold above this repository also moves the viewport.
    if (!checkbox) {
      for (const section of scroller.children) {
        if (section.contains(el)) break
        observer.observe(section)
      }
    }
    scroller.addEventListener('scroll', update, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [active, revealId, rows, rowHeight, limit, !!checkbox])
  const first = Math.min(range.start, Math.max(0, rows.length - limit))
  const end = Math.min(rows.length, range.end)
  return (
    <div
      ref={box}
      className="file-window"
      style={{ paddingTop: first * rowHeight, paddingBottom: (rows.length - end) * rowHeight }}
    >
      {rows.slice(first, end).map((row) => {
        if (row.kind === 'file')
          return <Fragment key={'file:' + row.path}>{renderFile(row.value, row.depth)}</Fragment>
        const closed = fold.has(row.path)
        const Icon = closed ? FolderClosed : FolderOpen
        return (
          <div key={'dir:' + row.path} className="tree-folder" style={{ paddingLeft: indent(row.depth) }}>
            {checkbox?.(row)}
            <button
              type="button"
              {...(folderMenu ? contextTrigger((position) => folderMenu(row.path, position)) : {})}
              title={row.path}
              aria-expanded={!closed}
              onClick={() => {
                const next = new Set(fold)
                if (closed) next.delete(row.path)
                else next.add(row.path)
                setFold(next)
              }}
            >
              {closed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <Icon size={15} />
              <strong>{name(row.path)}</strong>
              <small>{count(row)}</small>
            </button>
          </div>
        )
      })}
    </div>
  )
}
