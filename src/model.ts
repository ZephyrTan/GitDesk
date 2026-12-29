export type FileChange = {
  index?: string
  head?: string
  old?: string
  path: string
  kind: string
  staged: boolean
  unstaged: boolean
  committed: boolean
  oldMode: string
  headMode: string
  indexMode: string
  mode: string
  version: string
  stageVersion: string
  issue: string
  digest: string
}
export type Review = {
  important?: boolean
  sync?: { remote: string; counts: [number, number] | null } | null
  headCommit?: string
  originCommit?: string
  root: string
  branch: string
  base: string
  refs: string[]
  files: FileChange[]
  error?: string
}
export type Source = { root: string; base: string; node?: string }
export type BytePage = {
  offset: number
  step: number
  beforeSize: number
  afterSize: number
  prevChange: number | null
  nextChange: number | null
  beforeImage?: string | null
  afterImage?: string | null
}
export type Detail = {
  before: string
  after: string
  identical: boolean
  localOnly?: boolean
  bytes?: BytePage
}
export type Note = {
  resolved?: boolean
  version?: string
  key: string
  root: string
  branch: string
  path: string
  location: string
  body: string
  id: string
}
export type CommitAi = { enabled: boolean; endpoint: string; model: string }
export type Editor = 'vscode' | 'webstorm'
export type Memory = {
  editor?: Editor
  sources: Source[]
  pinned?: string[]
  branchFavorites?: Record<string, string[]>
  // Configured folder -> Git root. They may differ for aliases and subdirectories.
  parked?: Record<string, string>
  parkedOpen?: boolean
  marks: Record<string, string>
  notes: Note[]
  commitAi?: CommitAi
}
export const initial = (): Memory => ({ sources: [], marks: {}, notes: [] })
// Keep the configured path paired with its scan before sorting. Git may have
// canonicalized a symlink, and display names are not unique across workspaces.
export function projectRows(reviews: Review[], sources: Source[], pinned: string[] = []) {
  const order = new Map(pinned.map((root, index) => [root, index]))
  const rows = reviews.map((repo, index) => {
    const source = sources[index] ?? { root: repo.root, base: '' }
    const rank = order.get(source.root)
    return { repo, source, index, pinned: rank !== undefined, rank: rank ?? pinned.length }
  })
  return pinned.length ? rows.sort((a, b) => a.rank - b.rank) : rows
}

export function togglePin(pinned: string[] = [], root: string) {
  return pinned.includes(root) ? pinned.filter((p) => p !== root) : [root, ...pinned]
}

export const name = (path: string) => path.split('/').at(-1) || path
export const labels: Record<string, string> = { U: '未跟踪', A: '新增', M: '修改', D: '删除', '!': '冲突' }
export function items(reviews: Review[], marks: Memory['marks']) {
  return reviews.flatMap((repo) =>
    repo.files.map((file) => {
      const key = JSON.stringify([repo.root, repo.branch, repo.base, file.path])
      const approved = !file.issue && marks[key] === file.version
      const indexOk = !file.issue && !!file.staged && marks[key + '#'] === file.stageVersion
      const complete = approved && (!file.staged || indexOk)
      const changed =
        !complete && !!((marks[key] && !approved) || (file.staged && marks[key + '#'] && !indexOk))
      return { repo, file, key, approved, indexOk, complete, changed }
    }),
  )
}
export type Item = ReturnType<typeof items>[number]
export function assess(all: Item[], reviews: Review[], notes: Note[]) {
  const staged = all.filter((x) => x.file.staged)
  const unchecked = staged.filter((x) => !x.indexOk)
  const other = all.filter((x) => x.file.unstaged || x.file.kind === 'U')
  const errors = reviews.filter((x) => x.error)
  const pending = all.filter((x) => !x.complete)
  const sensitive = reviews.filter(
    (r) =>
      r.branch === '(detached)' ||
      (r.important ?? ['master', 'pre', 'test', 'develop-all', 'main'].includes(r.branch)),
  )
  return {
    staged,
    unchecked,
    other,
    errors,
    pending,
    sensitive,
    clear:
      !!staged.length &&
      !pending.length &&
      !errors.length &&
      !other.length &&
      !sensitive.length &&
      !notes.length,
  }
}
export function matches(x: Item, filter: string, q: string) {
  return (
    (filter === 'all' ||
      (filter === 'pending' && !x.complete) ||
      (filter === 'changed' && x.changed) ||
      (filter === 'new' && x.file.kind === 'U')) &&
    (!q || (x.file.path + ' ' + name(x.repo.root)).toLowerCase().includes(q.trim().toLowerCase()))
  )
}
export const exportNotes = (notes: Note[]) =>
  [
    '请逐项核对下面的代码审阅意见，只处理相关范围，修改后列出验证结果。',
    ...notes
      .filter((n) => !n.resolved)
      .map((n, i) =>
        [i + 1 + '. ' + name(n.root) + ' · ' + n.branch, n.path + ' ' + n.location, n.body].join('\n'),
      ),
  ].join('\n\n')
