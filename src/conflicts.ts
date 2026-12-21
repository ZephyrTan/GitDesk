export type Conflict = {
  path: string
  base: string | null
  ours: string | null
  theirs: string | null
  merged: string
}
export type Resolution = { path: string; content: string | null }
export type Block = {
  before: string
  ours: string | null
  theirs: string | null
  base: string | null
}
export type Layout = { path: string; blocks: Block[]; tail: string }
export type Picked = { value: string | null; done: boolean; reason?: string }
export type Edits = Record<string, Picked>

const whole = (f: Conflict): Layout => ({
  path: f.path,
  blocks: [{ before: '', ours: f.ours, theirs: f.theirs, base: f.base }],
  tail: '',
})
// The diff3 result already includes non-conflicting edits from both branches.
// Split on complete marker lines only. Fall back to reviewing both full versions if ambiguous.
export function splitConflict(f: Conflict): Layout {
  if (f.ours === null || f.theirs === null) return whole(f)
  const rows = f.merged.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const blocks: Block[] = []
  let start = 0,
    at = -1,
    base = -1,
    mid = -1
  const segment = (a: number, b: number) => rows.slice(a, b).join('')
  const section = (a: number, b: number, end: boolean, raw: string) => {
    const value = segment(a, b)
    if (end && !raw.endsWith('\n') && value.endsWith('\n') && raw.endsWith(value.slice(0, -1)))
      return value.slice(0, -1)
    return value
  }
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i].replace(/\r?\n$/, '')
    if (/^<{7} /.test(line) && at < 0) at = i
    else if (/^\|{7} /.test(line) && at >= 0 && base < 0) base = i
    else if (line === '=======' && base >= 0 && mid < 0) mid = i
    else if (/^>{7} /.test(line) && mid >= 0) {
      const end = i === rows.length - 1
      blocks.push({
        before: segment(start, at),
        ours: section(at + 1, base, end, f.ours),
        theirs: section(mid + 1, i, end, f.theirs),
        base: f.base === null ? null : section(base + 1, mid, end, f.base),
      })
      start = i + 1
      at = base = mid = -1
    } else if (/^(?:<{7}|>{7}|\|{7}|={7}$)/.test(line)) return whole(f)
  }
  return at !== -1 || !blocks.length ? whole(f) : { path: f.path, blocks, tail: segment(start, rows.length) }
}
export const hasMarkers = (s: string) => /^(?:<{7}|>{7}|\|{7}|={7}\r?$)/m.test(s)
export function joinSides(a: string, b: string) {
  return a + (a && b && !a.endsWith('\n') ? (b.includes('\r\n') ? '\r\n' : '\n') : '') + b
}
export function finished(layout: Layout, edits: Edits, file: number): Resolution | undefined {
  let content = ''
  for (let i = 0; i < layout.blocks.length; i++) {
    const pick = edits[file + '-' + i]
    if (!pick?.done) return
    if (pick.value === null)
      return layout.blocks.length === 1 ? { path: layout.path, content: null } : undefined
    if (hasMarkers(pick.value)) return
    const { before, ours, theirs } = layout.blocks[i]
    const followed = i + 1 < layout.blocks.length || !!layout.tail
    const newline = [ours, theirs, before].find((s) => s?.includes('\n'))?.includes('\r\n') ? '\r\n' : '\n'
    content += before + pick.value
    if (followed && pick.value && !pick.value.endsWith('\n')) content += newline
  }
  return { path: layout.path, content: content + layout.tail }
}

const prefix = 'export function shippingFee(total: number) {\n  if (total < 0) return 0\n'
const suffix = '  return total >= limit ? 0 : 8\n}\n'
export const sampleConflict: Conflict = {
  path: 'src/orders/shipping.ts',
  ours: prefix + '  const limit = 199\n' + suffix,
  theirs: prefix + '  const limit = 209\n' + suffix,
  base: prefix + '  const limit = 189\n' + suffix,
  merged:
    prefix +
    '<<<<<<< HEAD\n  const limit = 199\n||||||| base\n  const limit = 189\n=======\n  const limit = 209\n>>>>>>> incoming\n' +
    suffix,
}
