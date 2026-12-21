import { sampleConflict, type Conflict, type Resolution } from './conflicts.ts'
import type { Item, Note, Review } from './model'

export type Revision = { id: string; subject: string; date: string }
export type Info = {
  head: string
  branch: string
  refs: string[]
  remotes: string[]
  history: Revision[]
  busy: boolean
}
export type Receipt = { message: string; pushError: string | null }
export type MrDraft = { target: string; title: string; description: string }
// Derive untouched fields from this branch only. A user-cleared field stays empty.
export function mrDraft(info: Info | undefined, edits: Partial<MrDraft>): MrDraft {
  const current = info?.history[0]
  const title =
    current && current.id === info?.head ? current.subject.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  return { target: 'prod', title, description: '', ...edits }
}
export type Choice = { path: string; version: string; stageVersion: string }
export type GitEntry = { path: string; mode: 'commit' | 'push' | 'mr' | 'branches'; file?: string }
export const candidateId = ({ key, file }: Item) => JSON.stringify([key, file.version, file.stageVersion])
export type Action =
  | { kind: 'mergeRequest'; remote: string; target: string; title: string; description: string }
  | { kind: 'commit'; files: Choice[]; message: string }
  | { kind: 'commitAndPush'; files: Choice[]; message: string; remote: string }
  | { kind: 'push' | 'fetch'; remote: string }
  | { kind: 'switch' | 'merge'; source: string }
  | { kind: 'resolve'; source: string; original: string; files: Resolution[] }
  | { kind: 'create'; name: string }
  | { kind: 'cherryPick'; sha: string }
export type Plan = {
  head: string
  branch: string
  target: string
  summary: string
  blocked: string
  files: string[]
  commits: Revision[]
  protect: boolean
  conflicts?: Conflict[]
  token: string
}
export type Candidate = { item: Item; hasNote: boolean; reason: string; label: string; id: string }
export const names = {
  mergeRequest: '创建 MR',
  commit: '提交',
  commitAndPush: '提交并推送',
  push: '推送',
  fetch: '获取远端',
  merge: '合并',
  resolve: '合并',
  switch: '切换分支',
  create: '新建分支',
  cherryPick: '挑选提交',
}
export const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')
export function candidates(entries: Item[], root: string, notes: Note[]): Candidate[] {
  const unresolved = new Set(
    notes.filter((n) => n.root === root && !n.resolved).map((n) => JSON.stringify([n.branch, n.path])),
  )
  return entries
    .filter((x) => x.repo.root === root && (x.file.staged || x.file.unstaged || x.file.issue))
    .map((item) => {
      const f = item.file
      const reason = f.issue
      const hasNote = unresolved.has(JSON.stringify([item.repo.branch, f.path]))
      return {
        item,
        reason,
        hasNote,
        label: f.staged
          ? f.unstaged
            ? '仅暂存版本'
            : '已暂存'
          : f.kind === 'U'
            ? '未跟踪'
            : f.kind === 'D'
              ? '删除'
              : '工作区',
        id: candidateId(item),
      }
    })
}
export function selectedFiles(choices: Candidate[], selected: Set<string>) {
  return choices
    .filter((x) => !x.reason && selected.has(x.id))
    .map(({ item: { file: f } }) => ({ path: f.path, version: f.version, stageVersion: f.stageVersion }))
}
export function mockInfo(repo: Review): Info {
  return {
    branch: repo.branch,
    head: '4b15e92d70',
    refs: [
      'refs/heads/' + repo.branch,
      'refs/heads/main',
      'refs/heads/feature/shipping',
      'refs/remotes/origin/main',
      'refs/remotes/origin/feature/delivery',
    ],
    remotes: ['origin'],
    busy: false,
    history: [
      { subject: '增加订单金额的折扣边界测试', id: '4b15e92d70', date: '示例' },
      { subject: '调整结算逻辑', id: '63fc21e134', date: '示例' },
    ],
  }
}
export function mockPlan(info: Info, action: Action): Plan {
  const { branch, head } = info
  const conflict = action.kind === 'merge' && action.source === 'refs/heads/feature/shipping'
  const target =
    action.kind === 'mergeRequest'
      ? action.target
      : action.kind === 'push' || action.kind === 'commitAndPush'
        ? action.remote + '/' + branch
        : action.kind === 'fetch'
          ? action.remote + '/*'
          : action.kind === 'switch'
            ? switchName(action.source)
            : action.kind === 'create'
              ? action.name
              : branch
  const summary =
    action.kind === 'mergeRequest'
      ? '示例项目 · ' + branch + ' → ' + action.target
      : action.kind === 'switch'
        ? '示例 · 从 ' +
          branch +
          ' 切换到 ' +
          target +
          (action.source.startsWith('refs/remotes/') ? '，新建并跟踪 ' + shortRef(action.source) : '')
        : action.kind === 'merge'
          ? '将 ' + shortRef(action.source) + ' 合入 ' + branch
          : action.kind === 'commitAndPush'
            ? '在 ' + branch + ' 提交勾选的 ' + action.files.length + ' 个文件，再推送到 ' + target + '。'
            : action.kind === 'commit'
              ? '将勾选的 ' + action.files.length + ' 个文件提交到本地分支 ' + branch
              : names[action.kind] + ' · ' + target
  return {
    head,
    branch,
    target,
    conflicts: conflict ? [sampleConflict] : [],
    files: conflict
      ? [sampleConflict.path]
      : action.kind === 'commit' || action.kind === 'commitAndPush' || action.kind === 'resolve'
        ? action.files.map((f) => f.path)
        : [],
    commits: ['merge', 'push', 'commitAndPush', 'mergeRequest', 'cherryPick'].includes(action.kind)
      ? info.history.slice(0, action.kind === 'cherryPick' ? 1 : 2)
      : [],
    summary,
    protect: false,
    token: '',
    blocked: conflict ? '模拟冲突，可试用三栏编辑器。' : '这是示例预览。添加自己的仓库后可确认操作。',
  }
}

export const bulkEligible = (f: Candidate) => !f.reason && !f.hasNote
export function folderSelection(files: Candidate[], selected: Set<string>) {
  const counts = [0],
    totals = [0]
  for (const f of files) {
    const chosen = !f.reason && selected.has(f.id)
    counts.push(counts[counts.length - 1] + Number(chosen && !f.hasNote))
    totals.push(totals[totals.length - 1] + Number(chosen))
  }
  return (dir: { start: number; end: number; ready: number }) => {
    const picked = counts[dir.end] - counts[dir.start]
    const total = totals[dir.end] - totals[dir.start]
    const checked = dir.ready > 0 && picked === dir.ready
    return {
      total,
      checked,
      mixed: total > 0 && total < dir.end - dir.start,
      toggle: () => {
        const next = new Set(selected)
        for (let i = dir.start; i < dir.end; i++) {
          const f = files[i]
          if (checked) next.delete(f.id)
          else if (bulkEligible(f)) next.add(f.id)
        }
        return next
      },
    }
  }
}

function switchName(ref: string) {
  return ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, '')
}

export type SwitchChoice = { ref: string; label: string; source: string; remote: boolean }

// Remote rows with a local counterpart open that local branch without moving
// its tip or changing its upstream. A remote-only choice stays fully qualified.
export function switchChoices({ refs, branch, remotes }: Info): SwitchChoice[] {
  const known = new Set(remotes)
  const locals = new Set(refs.filter((r) => r.startsWith('refs/heads/')))
  const choices: SwitchChoice[] = []
  for (const ref of refs) {
    const remote = ref.startsWith('refs/remotes/')
    if ((!remote && !locals.has(ref)) || ref.endsWith('/HEAD')) continue
    const label = shortRef(ref)
    const slash = label.indexOf('/')
    if (remote && (slash <= 0 || !known.has(label.slice(0, slash)))) continue
    const target = switchName(ref)
    if (!target || target === branch || target.startsWith('-')) continue
    const local = 'refs/heads/' + target
    choices.push({ ref, label, source: locals.has(local) ? local : ref, remote })
  }
  return choices
}

export function matchingBranches(choices: SwitchChoice[], query: string) {
  const q = query.trim().toLowerCase()
  return q ? choices.filter((c) => c.label.toLowerCase().includes(q)) : choices
}
