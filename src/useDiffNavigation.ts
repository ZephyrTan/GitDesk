import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { changeMarks, matchingRows, type Row } from './diff'

export function useDiffNavigation(
  area: RefObject<HTMLDivElement | null>,
  rows: Row[] | undefined,
  enabled: boolean,
  searching: boolean,
  show: (open: boolean) => void,
) {
  const [text, set] = useState('')
  const [exact, setExact] = useState(false)
  const [hit, setHit] = useState(0)
  const [mark, select] = useState<number>()
  const input = useRef<HTMLInputElement>(null)
  const rail = useMemo(() => changeMarks(rows ?? []), [rows])
  const match = useMemo(() => (searching && text ? { text, exact } : undefined), [searching, text, exact])
  const hits = useMemo(
    () => (rows && match ? matchingRows(rows, match.text, match.exact) : []),
    [rows, match],
  )
  const current = hit < hits.length ? hit : 0
  const position = mark !== undefined && mark < rail.marks.length ? mark : undefined
  function line(row: number) {
    const node = area.current
    return node?.children.item(row + Number(!!node.firstElementChild?.classList.contains('notice')))
  }
  function reveal(row: number) {
    const el = line(row)
    el?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  function jump(i: number) {
    const count = rail.marks.length
    if (!count) return
    const index = (i + count) % count
    select(index)
    reveal(rail.marks[index].row)
  }
  function move(direction: 1 | -1) {
    jump((position ?? (direction === 1 ? -1 : 0)) + direction)
  }
  function find(direction: 1 | -1) {
    if (!hits.length) return
    const i = (current + direction + hits.length) % hits.length
    setHit(i)
    reveal(hits[i])
  }
  function search(open: boolean) {
    show(open)
    setHit(0)
    if (open) input.current?.select()
    else area.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (searching) input.current?.select()
  }, [searching])
  useLayoutEffect(() => {
    if (!match || !hits.length) return
    const node = line(hits[current])
    node?.classList.add('found-row')
    reveal(hits[current])
    return () => node?.classList.remove('found-row')
  }, [area, match, hits, current])
  useLayoutEffect(() => {
    if (position === undefined) return
    const m = rail.marks[position]
    const targets = Array.from({ length: m.length }, (_, i) => line(m.row + i))
    for (const el of targets) el?.classList.add('active-change')
    return () => targets.forEach((el) => el?.classList.remove('active-change'))
  }, [position, rail, area])
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || !enabled || document.querySelector('dialog[open]')) return
      const el = e.target as HTMLElement
      if (el.closest('.xterm,.dock-work,[contenteditable],textarea,select')) return
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        search(true)
      } else if (el.matches('input') && el !== input.current) return
      else if (searching && e.key === 'Escape') {
        e.preventDefault()
        search(false)
      } else if (
        searching &&
        ((e.key === 'Enter' && el === input.current) ||
          ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g'))
      ) {
        e.preventDefault()
        find(e.shiftKey ? -1 : 1)
      } else if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        el !== input.current &&
        (e.key === '[' || e.key === ']')
      ) {
        e.preventDefault()
        move(e.key === '[' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  })
  return {
    rail,
    jump,
    move,
    position,
    input,
    searching,
    text,
    search,
    exact,
    match,
    current,
    type: (v: string) => {
      set(v)
      setHit(0)
    },
    toggleCase: () => {
      setExact(!exact)
      setHit(0)
    },
    find,
    count: hits.length,
  }
}
