import { sampleConflict, type Conflict, type Resolution } from './conflicts.ts'
import { sampleRefs, sampleRevisions, sampleCommit } from './sampleHistory.ts'
import type { Item, Note, Review } from './model'

export type Revision = {
  author?: string
  committer?: string
  id: string
  subject: string
  date: string
  authorDate?: string
  parents?: string[]
}
export type Info = {
  head: string
  branch: string
  refs: string[]
  refTips?: Record<string, string>
  refVersion?: string
  remotes: string[]
  upstream?: { remote: string; branch: string } | null
  history: Revision[]
  historyMore?: boolean
  busy: boolean
}
export type PushRoute = {
  remote: string
  source: string
  target: string
  local: string
  upstream: string
  branch: string
  head: string
}
export type Receipt = {
  pushConflict?: { route: PushRoute; plan: Plan } | null
  message: string
  pushError: string | null
  merge?: { source: string; plan: Plan } | null
}

export function pullFrom(info: Info | undefined, selected = '') {
  const remotes = info?.remotes ?? []
  const remote =
    [selected, info?.upstream?.remote, 'origin'].find((n) => n && remotes.includes(n)) || remotes[0] || ''
  const branch = info?.upstream?.remote === remote ? info.upstream.branch : info?.branch || ''
  return { remote, branch }
}
// Only read the local ref cache here. The actual remote tip is checked during preview.
export function pushChoices(info: Info, remote: string) {
  const prefix = 'refs/remotes/' + remote + '/'
  const local: { label: string; value: string; hint?: string }[] = []
  const targets: { label: string; value: string; remote: boolean }[] = []
  for (const ref of info.refs) {
    if (ref.startsWith('refs/heads/')) {
      const value = ref.slice('refs/heads/'.length)
      local.push({ value, label: value, hint: value === info.branch ? '当前分支' : undefined })
    } else if (remote && ref.startsWith(prefix)) {
      const value = ref.slice(prefix.length)
      if (value && value !== 'HEAD') targets.push({ value, label: value, remote: true })
    }
  }
  return { local, targets }
}
export type MrDraft = { target: string; title: string; description: string }
// Derive untouched fields from this branch only. A user-cleared field stays empty.
export function mrDraft(info: Info | undefined, edits: Partial<MrDraft>): MrDraft {
  const current = info?.history[0]
  const title =
    current && current.id === info?.head ? current.subject.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  return { target: 'prod', title, description: '', ...edits }
}
export type BlockSelection = { token: string; ids: number[]; total: number }
export type Choice = {
  path: string
  version: string
  stageVersion: string
  blocks?: Pick<BlockSelection, 'ids' | 'token'>
}
export type GitEntry = {
  path: string
  mode: 'commit' | 'pull' | 'push' | 'mr' | 'branches' | 'merge' | 'history' | 'fetch'
  file?: string
  focus?: string
  historyPath?: string
  create?: boolean
}
export const candidateId = ({ key, file }: Item) => JSON.stringify([key, file.version, file.stageVersion])
export type Action =
  | { kind: 'mergeRequest'; remote: string; target: string; title: string; description: string }
  | { kind: 'commit'; files: Choice[]; message: string }
  | { kind: 'commitAndPush'; files: Choice[]; message: string; remote: string; target: string }
  | { kind: 'pull'; remote: string; source: string }
  | { kind: 'push'; remote: string; source: string; target: string }
  | { kind: 'pushMerge'; route: PushRoute; resolution?: { original: string; files: Resolution[] } }
  | { kind: 'fetch'; remote: string }
  | { kind: 'switch' | 'merge'; source: string }
  | { kind: 'resolve'; source: string; original: string; files: Resolution[] }
  | { kind: 'create'; name: string; source?: string }
  | { kind: 'cherryPick'; sha: string }
export type DraftStamp = { key: string; fingerprint: string }
// A backend token protects the Git snapshot, not the session draft the user
// is currently editing. Check both before allowing a commit to proceed.
export function matchesCommitDraft(
  { action, draft }: { action: Action; draft?: DraftStamp },
  current: DraftStamp & { message: string; remote: string; target: string },
) {
  if (action.kind !== 'commit' && action.kind !== 'commitAndPush') return true
  return (
    draft?.key === current.key &&
    draft.fingerprint === current.fingerprint &&
    action.message === current.message.trim() &&
    (action.kind === 'commit' || (action.remote === current.remote && action.target === current.target))
  )
}
export type Plan = {
  head: string
  branch: string
  target: string
  summary: string
  blocked: string
  files: string[]
  commits: Revision[]
  protect: boolean
  guard?: string
  sync?: boolean
  conflicts?: Conflict[]
  token: string
}
// MR approval is a click on the previewed destination. Direct Git writes
// on protected branches require the branch designated by the preview.
export function confirmationFor(action: Action, plan: Plan, typed: string): string | null {
  if (plan.blocked) return null
  if (action.kind === 'mergeRequest') {
    return plan.target && plan.target === action.target && plan.target !== plan.branch ? plan.target : null
  }
  return !plan.protect || typed === (plan.guard ?? plan.branch) ? typed : null
}
export type Candidate = { item: Item; hasNote: boolean; reason: string; label: string; id: string }
export const names = {
  mergeRequest: '创建 MR',
  commit: '提交',
  commitAndPush: '提交并推送',
  push: '推送',
  pushMerge: '合并并推送',
  fetch: '获取远端',
  pull: '拉取',
  merge: '合并',
  resolve: '合并',
  switch: '切换分支',
  create: '新建分支',
  cherryPick: '挑选提交',
}
export function pushLabel(action: Action, plan: Plan) {
  if (plan.sync && action.kind === 'push') return '先拉取再推送'
  if (plan.sync && action.kind === 'commitAndPush') return '提交、拉取并推送'
  return names[action.kind]
}
export function pushSides(route: PushRoute) {
  const tracking = route.remote + '/' + route.target
  return route.source === route.target
    ? { left: route.source, right: tracking }
    : { left: tracking, right: route.source }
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
export function selectedFiles(
  choices: Candidate[],
  selected: Set<string>,
  parts?: Map<string, BlockSelection>,
): Choice[] {
  return choices
    .filter((x) => !x.reason && selected.has(x.id))
    .map((candidate) => choiceFor(candidate, parts?.get(candidate.id)))
}
export function choiceFor({ item: { file: f } }: Candidate, part?: BlockSelection): Choice {
  const pick = { path: f.path, version: f.version, stageVersion: f.stageVersion }
  return part ? { ...pick, blocks: { token: part.token, ids: part.ids } } : pick
}
export function visibleCandidates(
  files: Candidate[],
  query: string,
  onlyPicked: boolean,
  picked: Set<string>,
) {
  const q = query.trim().toLowerCase()
  if (!q && !onlyPicked) return files
  return files.filter(
    (c) =>
      (!onlyPicked || (!c.reason && picked.has(c.id))) && (!q || c.item.file.path.toLowerCase().includes(q)),
  )
}
export function selectVisible(files: Candidate[], selected: Set<string>, clear: boolean) {
  const next = new Set(selected)
  for (const f of files) {
    if (clear) next.delete(f.id)
    else if (bulkEligible(f)) next.add(f.id)
  }
  return next
}
export function mockInfo(repo: Review): Info {
  return {
    branch: repo.branch,
    head: sampleRevisions[0].id,
    refTips: sampleRefs(repo.branch),
    refs: [
      'refs/heads/' + repo.branch,
      'refs/heads/main',
      'refs/heads/feature/shipping',
      'refs/remotes/origin/main',
      'refs/remotes/origin/feature/delivery',
    ],
    remotes: ['origin'],
    busy: false,
    history: sampleRevisions,
  }
}
export function mockPlan(info: Info, action: Action): Plan {
  const branch = action.kind === 'push' ? action.source : info.branch
  const head = info.head
  const conflict = action.kind === 'merge' && action.source === 'refs/heads/feature/shipping'
  const target =
    action.kind === 'pull'
      ? action.remote + '/' + action.source
      : action.kind === 'mergeRequest'
        ? action.target
        : action.kind === 'push' || action.kind === 'commitAndPush'
          ? action.remote + '/' + action.target
          : action.kind === 'fetch'
            ? action.remote + '/*'
            : action.kind === 'switch'
              ? switchName(action.source)
              : action.kind === 'create'
                ? action.name
                : branch
  const summary =
    action.kind === 'pull'
      ? '从 ' + target + ' 拉取最新提交到 ' + branch
      : action.kind === 'mergeRequest'
        ? '示例项目 · ' + branch + ' → ' + action.target
        : action.kind === 'switch'
          ? '示例 · 从 ' +
            branch +
            ' 切换到 ' +
            target +
            (action.source.startsWith('refs/remotes/') ? '，新建并跟踪 ' + shortRef(action.source) : '')
          : action.kind === 'create'
            ? '从 ' + (action.source ? shortRef(action.source) : branch) + ' 新建并切换到 ' + action.name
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
    commits:
      action.kind === 'cherryPick'
        ? sampleCommit(action.sha)
        : ['merge', 'push', 'commitAndPush', 'mergeRequest'].includes(action.kind)
          ? info.history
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

// Never replace a default or custom name merely because focus passed through.
export function branchCompletion(matches: readonly { value: string }[], query: string, index: number) {
  if (index >= 0 && index < matches.length) return index
  return query.trim() && matches.length === 1 && matches[0].value ? 0 : -1
}

export function matchingBranches<T extends { label: string }>(choices: T[], query: string) {
  const q = query.trim().toLowerCase()
  return q ? choices.filter((c) => c.label.toLowerCase().includes(q)) : choices
}

export type BranchRow = {
  ref: string
  label: string
  remote: boolean
  current: boolean
  favorite: boolean
  source?: string
  tip?: string
}
export function branchDirectory(info: Info, favorites: readonly string[]): BranchRow[] {
  const switches = new Map(switchChoices(info).map((c) => [c.ref, c.source]))
  const pinned = new Set(favorites)
  const current: BranchRow[] = [],
    stars: BranchRow[] = [],
    local: BranchRow[] = [],
    remote: BranchRow[] = []
  for (const ref of info.refs) {
    const isRemote = ref.startsWith('refs/remotes/')
    if (!isRemote && !ref.startsWith('refs/heads/')) continue
    if (isRemote && ref.endsWith('/HEAD')) continue
    const row = {
      ref,
      label: shortRef(ref),
      remote: isRemote,
      current: ref === 'refs/heads/' + info.branch,
      favorite: pinned.has(ref),
      source: switches.get(ref),
      tip: info.refTips?.[ref],
    }
    const into = row.current ? current : row.favorite ? stars : isRemote ? remote : local
    into.push(row)
  }
  return current.concat(stars, local, remote)
}
