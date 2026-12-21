import { diffLines } from 'diff'
export type Side = { n: number; v: string }
export type Row = { left?: Side; right?: Side; changed?: boolean; gap?: number }
function lines(s: string) {
  return s.match(/[^\n]*\n|[^\n]+$/g) ?? []
}
export function makeRows(before: string, after: string, split: boolean, full: boolean) {
  if (before.length + after.length > 1400000 || lines(before).length + lines(after).length > 30000)
    throw Error('文本较长')
  const parts = diffLines(before, after, { timeout: 300, maxEditLength: 4000 })
  if (!parts) throw Error('改动过于密集')
  let old = 1,
    next = 1,
    added = 0,
    removed = 0
  const rows: Row[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (!p.added && !p.removed) {
      const same = lines(p.value)
      const top = i === 0 ? 0 : 5,
        bottom = i === parts.length - 1 ? 0 : 5
      for (let k = 0; k < same.length; k++) {
        if (!full && parts.length > 1 && same.length > top + bottom + 5 && k === top) {
          const gap = same.length - top - bottom
          rows.push({ gap })
          old += gap
          next += gap
          k += gap - 1
          continue
        }
        rows.push({ left: { v: same[k], n: old++ }, right: { v: same[k], n: next++ } })
      }
      continue
    }
    const rm = p.removed ? lines(p.value) : []
    const add = p.added ? lines(p.value) : split && parts[i + 1]?.added ? lines(parts[++i].value) : []
    added += add.length
    removed += rm.length
    for (let j = 0; j < Math.max(add.length, rm.length); j++)
      rows.push({
        changed: true,
        left: j < rm.length ? { n: old++, v: rm[j] } : undefined,
        right: j < add.length ? { n: next++, v: add[j] } : undefined,
      })
  }
  if (
    rows.length > 3500 ||
    rows.some((r) => (r.left?.v.length || 0) > 5000 || (r.right?.v.length || 0) > 5000)
  )
    throw Error('单行或差异过长')
  return { rows, added, removed }
}

// A replacement is one blue block even in unified view, where the deletion
// and insertion occupy successive rows. Keep folded context in the scale.
export function changeMarks(rows: Row[]) {
  const marks: { row: number; offset: number; length: number; kind: 'add' | 'remove' | 'edit' }[] = []
  let offset = 0
  for (let i = 0; i < rows.length;) {
    if (!rows[i].changed) {
      offset += rows[i++].gap || 1
      continue
    }
    const row = i
    let left = false,
      right = false
    while (i < rows.length && rows[i].changed) {
      left ||= !!rows[i].left
      right ||= !!rows[i].right
      i++
    }
    marks.push({ row, offset, length: i - row, kind: left && right ? 'edit' : left ? 'remove' : 'add' })
    offset += i - row
  }
  return { marks, total: offset }
}
