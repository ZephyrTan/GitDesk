import type { BranchRow, Info, Revision } from './git'
import type { Detail } from './model'
import { localTime, originalTime, type Period } from './commitTime.ts'

export type Direction = 'all' | 'incoming' | 'outgoing'
export type HistoryMode = 'all' | 'merges' | 'firstParent'
export type HistoryFilter = {
  source: string
  side: Direction
  file?: string
  mode?: HistoryMode
  period?: Period
  allBranches?: boolean
}
export type HistoryPage = { commits: Revision[]; more: boolean }
export type Coverage = { branches: Record<string, string>; shallow: boolean }
export type RevisionContext = Coverage & { tags: string[]; parents: Revision[] }
export type Introduced = HistoryPage & { total: number }
export type Integration = { kind: 'direct' } | { kind: 'merge'; commit: Revision; sources: number[] }
export type RevisionFile = { path: string; kind: string; oldMode: string; mode: string }
export type RevisionSummary = { body: string; truncated: boolean; parents: string[]; files: RevisionFile[] }
export type Pair = Pick<Detail, 'before' | 'after' | 'bytes' | 'localOnly'>
export type Edge = { start: number; end: number; lane: number }
export type Track = { lane: number; input: boolean; through: number[]; edges: Edge[] }

export type Relation = 'all' | 'included' | 'new'
export function branchRelation(rows: BranchRow[], relation: Relation, coverage?: Coverage) {
  if (relation === 'all') return rows
  if (!coverage) return []
  return rows.filter((r) => {
    if (r.current || !r.tip) return false
    const merged = coverage.branches[r.ref]
    return relation === 'included' ? merged === r.tip : !merged
  })
}
export function relationLabel(incoming: number, outgoing: number, shallow = false) {
  if (!incoming) return outgoing ? '当前分支已包含全部提交' : '两边指向同一提交'
  if (shallow) return '浅克隆 · 仅比较可见记录'
  return outgoing ? '分支已分叉，双方都有新提交' : '当前分支可以快进'
}
// Commit messages are editable. A clue never drives a Git command, resolves
// a branch, or substitutes for the actual parent graph.
export function mergeClue(c: Revision) {
  if ((c.parents?.length ?? 0) < 2) return
  const text = c.subject.trim().slice(0, 255)
  const standard = text.match(
    /^Merge (?:remote-tracking )?branch '([^']+)'(?: (?:of \S+ )?into (?:'([^']+)'|([^\s']+)))?$/i,
  )
  if (standard) return { source: standard[1], target: standard[2] || standard[3] }
  const request = text.match(/^Merge pull request #(\d+) from (\S+)$/i)
  if (request) return { source: request[2], request: '#' + request[1] }
}

export function branchLinks(tips?: Record<string, string>) {
  const result = new Map<string, string[]>()
  if (!tips) return result
  for (const ref of Object.keys(tips).sort()) {
    const id = tips[ref]
    const group = result.get(id)
    if (group) group.push(ref)
    else result.set(id, [ref])
  }
  return result
}

// The clipboard action only uses metadata already available to the inspector.
export type ReportDetail = RevisionSummary | { side: number; total: number }
export function revisionReport(c: Revision, context: RevisionContext, detail: ReportDetail) {
  const parents = c.parents ?? []
  const lines = [c.subject || '无标题提交', '提交号  ' + c.id]
  for (const [label, person, value] of [
    ['作者', c.author, c.authorDate],
    ['提交者', c.committer, c.date],
  ]) {
    const stamp = originalTime(value)
    lines.push(
      label +
        '  ' +
        (person || '未知') +
        ' · ' +
        localTime(value) +
        '（本机）' +
        (value && value !== stamp ? ' · 原记录 ' + stamp : ''),
    )
  }
  if ('files' in detail) {
    if (detail.body) lines.push('', detail.body + (detail.truncated ? '…（正文已截断）' : ''), '')
    lines.push('变更文件  ' + detail.files.length + (parents.length > 1 ? '（相对第一父提交）' : ''))
  } else {
    const clue = mergeClue(c)
    if (clue)
      lines.push(
        '标题线索  ' +
          clue.source +
          (clue.target ? ' → ' + clue.target : '') +
          (clue.request ? ' · ' + clue.request : '') +
          '（分支名可能已变化）',
      )
    lines.push(
      '来源 ' +
        detail.side +
        ' 相对第一父提交带入 ' +
        detail.total +
        ' 条提交' +
        (parents.length > 2 ? '（各来源可能重叠）' : ''),
    )
  }
  for (const [i, id] of parents.entries()) {
    const parent = context.parents.find((p) => p.id === id)
    const label = parents.length === 1 ? '父提交' : i === 0 ? '合入前的基线' : '来源 ' + i
    lines.push(
      label +
        '  ' +
        id +
        (parent ? ' · ' + localTime(parent.date) + ' · ' + (parent.subject || '无标题提交') : ''),
    )
  }
  function addList(label: string, values: string[]) {
    lines.push(
      label +
        '（' +
        values.length +
        '）  ' +
        values.slice(0, 12).join('、') +
        (values.length > 12 ? '…（仅列前 12 项）' : ''),
    )
  }
  const names = Object.keys(context.branches).sort()
  for (const [label, prefix] of [
    ['包含此提交的本地分支', 'refs/heads/'],
    ['包含此提交的远端跟踪分支', 'refs/remotes/'],
  ]) {
    addList(
      label,
      names.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)),
    )
  }
  if (context.tags.length) addList('直接标签', context.tags)
  lines.push('分支按本机现有引用判断，包含该提交不代表发生过合并。')
  if (context.shallow) lines.push('浅克隆的记录可能不完整。')
  return lines.join('\n')
}

export function historyMatches(list: Revision[], text: string) {
  if (!text.trim()) return list
  const terms = text.toLowerCase().trim().split(/\s+/)
  return list.filter((c) => {
    const searchable = [
      c.subject,
      c.id,
      c.author,
      c.committer,
      c.date,
      c.authorDate,
      localTime(c.date),
      localTime(c.authorDate),
    ]
      .join(' ')
      .toLowerCase()
    return terms.every((s) => searchable.includes(s))
  })
}

// Keep a lane only while an actual parent is present later in this result.
// Missing parents (path filters, page boundaries, shallow clones) get no invented links.
export function tracks(list: Revision[]) {
  const future = new Set(list.map((c) => c.id))
  const lanes: (string | undefined)[] = []
  const result: Track[] = []
  let width = 1
  const free = () => {
    const i = lanes.indexOf(undefined)
    return i < 0 ? lanes.length : i
  }
  for (const item of list) {
    future.delete(item.id)
    const input = lanes.indexOf(item.id)
    const lane = input < 0 ? free() : input
    lanes[lane] = undefined
    // Avoid quadratic work and unusable graphs on very wide merge histories.
    if (lane > 5) return undefined
    const through = lanes.flatMap((v, i) => (v ? [i] : []))
    const edges: Edge[] = []
    for (const id of item.parents ?? []) {
      if (!future.has(id)) continue
      let end = lanes.indexOf(id)
      if (end < 0) end = lanes[lane] === undefined ? lane : free()
      if (end > 5) return undefined
      lanes[end] = id
      edges.push({ start: lane, end, lane: end })
    }
    result.push({ lane, input: input >= 0, through, edges })
    width = Math.max(width, lanes.length)
  }
  return { rows: result, width }
}
export function referenceOptions(info: Info) {
  return [
    { label: '当前分支 · ' + info.branch, value: '', hint: 'HEAD' },
    ...info.refs
      .filter((r) => r !== 'refs/heads/' + info.branch)
      .map((value) => {
        const remote = value.startsWith('refs/remotes/')
        return {
          value,
          label: value.replace(/^refs\/(heads|remotes)\//, ''),
          hint: remote ? '远端' : '本地',
          remote,
        }
      }),
  ]
}

export function eligibleForPick(c: Revision, head: string) {
  if (c.id === head) return '已是当前提交'
  return c.parents?.length === 1 ? '' : c.parents?.length ? '合并提交不能直接挑选' : '初始提交不能直接挑选'
}
