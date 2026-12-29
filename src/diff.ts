import { diffLines } from 'diff'
export type Side = { n: number; v: string }
export type Row = { left?: Side; right?: Side; changed?: boolean; gap?: number; start?: number; peer?: Side }
function lines(s: string) {
  return s.match(/[^\n]*\n|[^\n]+$/g) ?? []
}
// Line matching changes the presentation only. Preserve the complete ordered
// contents of each side, including the final newline. Keep the optimization
// local to small replacement groups so a large pasted block stays linear.
function align(removed: Side[], added: Side[]) {
  const pairs: Row[] = []
  let i = 0,
    j = 0
  function fill(a: number, b: number) {
    while (i < a || j < b)
      pairs.push({
        changed: true,
        left: i < a ? removed[i++] : undefined,
        right: j < b ? added[j++] : undefined,
      })
  }
  const n = removed.length,
    m = added.length
  if (n && m && n !== m && n <= 48 && m <= 48) {
    const trim = (line: Side) => line.v.trim().slice(0, 160)
    const a = removed.map(trim),
      b = added.map(trim)
    const width = m + 1
    const best = new Float32Array((n + 1) * width),
      take = new Uint8Array(best.length)
    for (let r = n - 1; r >= 0; r--)
      for (let c = m - 1; c >= 0; c--) {
        const pos = r * width + c,
          old = a[r],
          next = b[c]
        const length = Math.min(old.length, next.length)
        let prefix = 0,
          end = 0
        while (prefix < length && old[prefix] === next[prefix]) prefix++
        while (end < length - prefix && old[old.length - end - 1] === next[next.length - end - 1]) end++
        const common = prefix + end
        const score = common >= 3 ? common / Math.max(old.length, next.length) : 0
        const match = score >= 0.3 ? score + best[pos + width + 1] : 0
        const skip = Math.max(best[pos + width], best[pos + 1])
        if (match > skip) {
          best[pos] = match
          take[pos] = 1
        } else best[pos] = skip
      }
    for (let r = 0, c = 0; r < n && c < m;) {
      const pos = r * width + c
      if (take[pos]) {
        fill(r, c)
        fill(++r, ++c)
      } else if (best[pos + 1] >= best[pos + width]) c++
      else r++
    }
  }
  fill(n, m)
  return pairs
}
export function makeRows(
  before: string,
  after: string,
  split: boolean,
  full: boolean,
  opened?: ReadonlySet<number>,
) {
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
        if (!full && parts.length > 1 && same.length > top + bottom + 5 && k === top && !opened?.has(old)) {
          const gap = same.length - top - bottom
          rows.push({ gap, start: old })
          old += gap
          next += gap
          k += gap - 1
          continue
        }
        rows.push({ left: { v: same[k], n: old++ }, right: { v: same[k], n: next++ } })
      }
      continue
    }
    const rm = (p.removed ? lines(p.value) : []).map((v) => ({ v, n: old++ }))
    const add = (p.added ? lines(p.value) : parts[i + 1]?.added ? lines(parts[++i].value) : []).map((v) => ({
      v,
      n: next++,
    }))
    added += add.length
    removed += rm.length
    const paired = align(rm, add)
    if (split) rows.push(...paired)
    else {
      for (const { left, right } of paired) if (left) rows.push({ changed: true, left, peer: right })
      for (const { left, right } of paired) if (right) rows.push({ changed: true, right, peer: left })
    }
  }
  if (
    rows.length > 3500 ||
    rows.some((r) => (r.left?.v.length || 0) > 5000 || (r.right?.v.length || 0) > 5000)
  )
    throw Error('单行或差异过长')
  return { rows, added, removed }
}

// Mark the smallest changed span without running a second diff for each line.
// Use code points so a common surrogate cannot split two different emoji.
export function changedSpan(a: string, b: string) {
  if (a === b || a.length + b.length > 900) return
  const l = Array.from(a),
    r = Array.from(b)
  let start = 0,
    suffix = 0
  while (start < Math.min(l.length, r.length) && l[start] === r[start]) start++
  while (suffix < Math.min(l.length, r.length) - start && l.at(-1 - suffix) === r.at(-1 - suffix)) suffix++
  if (start + suffix < 2 || start + suffix < Math.max(l.length, r.length) / 4) return
  return [
    l.slice(0, start).join(''),
    l.slice(start, l.length - suffix).join(''),
    l.slice(l.length - suffix).join(''),
  ]
}

export function matchingRows(rows: Row[], text: string, exact: boolean) {
  if (!text) return []
  const q = exact ? text : text.toLowerCase()
  const contains = (s?: Side) => s && (exact ? s.v : s.v.toLowerCase()).includes(q)
  const found: number[] = []
  rows.forEach((r, i) => {
    if (contains(r.left) || contains(r.right)) found.push(i)
  })
  return found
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
