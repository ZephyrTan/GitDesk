import { useLayoutEffect, useMemo, useRef, useState, Fragment, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, FolderClosed, FolderOpen } from 'lucide-react'
import { name } from './model'
import { type Folder, type Tree, reveal, unfolded } from './tree'
import './tree.css'

type Props<T> = {
  tree: Tree<T>
  active?: string
  limit: number
  renderFile: (file: T, depth: number) => ReactNode
  count: (folder: Folder) => string
  checkbox?: (folder: Folder) => ReactNode
}
export function indent(depth: number) {
  return 10 + Math.min(depth, 5) * 13
}
export function FileTree<T>({ tree, active, renderFile, count, checkbox, limit }: Props<T>) {
  const [fold, setFold] = useState(() => new Set<string>())
  const [max, setMax] = useState(limit)
  const lastActive = useRef<string>('')
  const rows = useMemo(() => unfolded(tree, fold), [tree, fold])
  useLayoutEffect(() => {
    if (active) setFold((old) => reveal(old, active))
  }, [active])
  useLayoutEffect(() => {
    if (!active) {
      lastActive.current = ''
      return
    }
    if (active === lastActive.current) return
    const index = rows.findIndex((row) => row.kind === 'file' && row.path === active)
    if (index >= max) setMax(index + limit)
    else if (index >= 0) {
      lastActive.current = active
      document.querySelector('.file.selected')?.scrollIntoView({ block: 'nearest' })
    }
  }, [active, max, rows])
  return (
    <>
      {rows.slice(0, max).map((row) => {
        if (row.kind === 'file')
          return <Fragment key={'file:' + row.path}>{renderFile(row.value, row.depth)}</Fragment>
        const closed = fold.has(row.path)
        const Icon = closed ? FolderClosed : FolderOpen
        return (
          <div key={'dir:' + row.path} className="tree-folder" style={{ paddingLeft: indent(row.depth) }}>
            {checkbox?.(row)}
            <button
              type="button"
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
      {rows.length > max && (
        <button className="more" onClick={() => setMax(max + limit)}>
          显示更多 · 剩余 {rows.length - max} 项
        </button>
      )}
    </>
  )
}
