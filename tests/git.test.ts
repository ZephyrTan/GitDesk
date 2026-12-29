import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import {
  bulkEligible,
  mrDraft,
  confirmationFor,
  matchesCommitDraft,
  candidateId,
  candidates,
  selectedFiles,
  branchCompletion,
  matchingBranches,
  switchChoices,
  mockInfo,
  mockPlan,
  pullFrom,
  pushChoices,
  pushSides,
  pushLabel,
} from '../src/git.ts'
import { items } from '../src/model.ts'

test('a commit preview stays bound to the original draft, file versions, message and push destination', () => {
  const draft = { key: 'repo/branch/base/single', fingerprint: 'head/files/blocks' }
  const action = {
    kind: 'commitAndPush' as const,
    files: [],
    message: '提交说明',
    remote: 'origin',
    target: 'feature',
  }
  const current = { ...draft, message: ' 提交说明 ', remote: 'origin', target: 'feature' }
  assert.ok(matchesCommitDraft({ action, draft }, current))
  assert.ok(!matchesCommitDraft({ action }, current))
  for (const field of ['key', 'fingerprint', 'message', 'remote', 'target']) {
    assert.ok(!matchesCommitDraft({ action, draft }, { ...current, [field]: 'changed' }), field)
  }
  const local = { kind: 'commit' as const, files: [], message: action.message }
  assert.ok(matchesCommitDraft({ action: local, draft }, { ...current, remote: 'fork' }))
  assert.ok(!matchesCommitDraft({ action: local, draft }, { ...current, key: 'repo/branch/base/all' }))
  assert.ok(matchesCommitDraft({ action: { kind: 'fetch', remote: 'origin' } }, current))
})

test('commit only offers pending work in the chosen repository, including new files', () => {
  const { reviews } = demo(0)
  const root = reviews[0].root
  const list = candidates(items(reviews, {}), root, [])
  assert.deepEqual(
    list.map((x) => x.label),
    ['工作区', '未跟踪', '已暂存'],
  )
  assert.ok(list.every((x) => !x.reason && !x.item.complete))
  const selected = new Set(list.map((x) => x.id))
  assert.equal(selectedFiles(list, selected).length, 3)
  assert.ok(list.every((x) => !x.item.approved && !x.item.indexOk))
  const marks = Object.fromEntries(list.map(({ item }) => [item.key, item.file.version]))
  const choices = candidates(items(reviews, marks), root, [])
  assert.ok(!choices[2].reason && !choices[2].item.indexOk)
  assert.equal(selectedFiles(choices, selected).length, 3)
  const { item } = choices[2]
  item.file.unstaged = true
  marks[item.key + '#'] = item.file.stageVersion
  const partial = candidates(items(reviews, marks), root, [])
  assert.equal(partial[2].label, '仅暂存版本')
  assert.equal(selectedFiles(partial, selected)[2].stageVersion, item.file.stageVersion)
})

test('changed versions are deselected and notes require individual selection', () => {
  const { reviews } = demo(0)
  const { root, branch } = reviews[0]
  const { key, file } = items(reviews, {})[0]
  const selected = new Set([candidates(items(reviews, {}), root, [])[0].id])
  const note = { root, branch, key, path: file.path, body: '复核', location: '1', id: '1' }
  const marks = { [key]: file.version }
  const entries = items(reviews, marks)
  for (const n of [
    { ...note, resolved: true },
    { ...note, root: reviews[1].root },
    { ...note, branch: 'other' },
  ]) {
    assert.equal(selectedFiles(candidates(entries, root, [n]), selected).length, 1)
  }
  const annotated = candidates(entries, root, [note])
  assert.equal(annotated[0].hasNote, true)
  assert.equal(bulkEligible(annotated[0]), false)
  assert.equal(selectedFiles(annotated, selected).length, 1)
  const changed = demo(1).reviews
  marks[key] = changed[0].files[0].version
  assert.equal(selectedFiles(candidates(items(changed, marks), root, []), selected).length, 0)
})

test('demo push is preview-only and points at the current branch', () => {
  const repo = demo(0).reviews[0]
  const plan = mockPlan(mockInfo(repo), {
    kind: 'push',
    remote: 'origin',
    source: repo.branch,
    target: repo.branch,
  })
  assert.equal(plan.target, 'origin/' + repo.branch)
  assert.ok(plan.blocked)
  assert.equal(plan.token, '')
})

test('a context selection belongs to the exact repository, path and reviewed versions', () => {
  const { reviews } = demo(0)
  const all = items(reviews, {})
  const marks = Object.fromEntries(all.map((x) => [x.key, x.file.version]))
  const ready = items(reviews, marks)
  const single = ready.find((x) => x.file.kind === 'U')!
  const scope = new Set([candidateId(single)])
  assert.deepEqual(
    selectedFiles(candidates(ready, single.repo.root, []), scope).map((x) => x.path),
    [single.file.path],
  )
  assert.deepEqual(selectedFiles(candidates(ready, reviews[1].root, []), scope), [])
  const updated = { ...single, file: { ...single.file, stageVersion: 'new' } }
  assert.deepEqual(selectedFiles(candidates([updated], single.repo.root, []), scope), [])
})

test('MR preview in demo shows the source and target and stays non-executable', () => {
  const repo = demo(0).reviews[1]
  const plan = mockPlan(mockInfo(repo), {
    kind: 'mergeRequest',
    remote: 'origin',
    target: 'master',
    title: '示例',
    description: '',
  })
  assert.ok(plan.summary.includes(repo.branch + ' → master'))
  assert.ok(plan.blocked)
  assert.equal(plan.token, '')
})

test('MR starts at prod with the current HEAD subject and only updates untouched fields', () => {
  const info = mockInfo(demo(0).reviews[0])
  const subject = info.history[0].subject
  assert.deepEqual(mrDraft(info, {}), { target: 'prod', title: subject, description: '' })
  const changed = {
    ...info,
    head: 'abc',
    history: [{ id: 'abc', subject: '下一次提交', date: '示例' }, ...info.history],
  }
  assert.equal(mrDraft(changed, { description: '待验证' }).title, '下一次提交')
  assert.deepEqual(mrDraft(changed, { title: '手动编辑', target: 'qa' }), {
    title: '手动编辑',
    target: 'qa',
    description: '',
  })
  assert.equal(mrDraft(changed, { title: '' }).title, '')
  assert.equal(mrDraft({ ...info, history: [] }, {}).title, '')
  assert.equal(mrDraft({ ...info, head: 'different' }, {}).title, '')
  assert.equal(mrDraft(undefined, {}).title, '')
})
test('combined preview separates the selected paths from previous commits and cannot publish demo data', () => {
  const info = mockInfo(demo(0).reviews[0])
  const files = [{ path: 'one.txt', version: '1', stageVersion: '' }]
  const plan = mockPlan(info, {
    kind: 'commitAndPush',
    remote: 'review',
    target: info.branch,
    files,
    message: '只选一个文件',
  })
  assert.equal(plan.target, 'review/' + info.branch)
  assert.deepEqual(plan.files, ['one.txt'])
  assert.equal(plan.commits.length, info.history.length)
  assert.ok(plan.blocked)
})

test('branch search preserves the chosen remote and reuses same-name local branches', () => {
  const info = mockInfo(demo(0).reviews[0])
  info.remotes.push('backup')
  info.refs.push(
    'refs/heads/origin/feature/delivery',
    'refs/remotes/backup/feature/delivery',
    'refs/remotes/backup/' + info.branch,
    'refs/remotes/backup/HEAD',
    'refs/remotes/missing/topic',
    'refs/tags/v1',
  )
  const choices = switchChoices(info)
  assert.equal(choices.length, 6)
  const main = matchingBranches(choices, '  Origin/MAIN ')
  assert.deepEqual(
    main.map((r) => r.source),
    ['refs/heads/main'],
  )
  const delivery = matchingBranches(choices, 'delivery')
  assert.deepEqual(
    delivery.map((r) => r.source),
    [
      'refs/remotes/origin/feature/delivery',
      'refs/heads/origin/feature/delivery',
      'refs/remotes/backup/feature/delivery',
    ],
  )
  const plan = mockPlan(info, { kind: 'switch', source: delivery[2].source })
  assert.equal(plan.target, 'feature/delivery')
  assert.match(plan.summary, /跟踪 backup\/feature\/delivery/)
  assert.deepEqual(matchingBranches(choices, 'missing'), [])
})

test('search covers every branch before the first page is rendered', () => {
  const info = mockInfo(demo(0).reviews[0])
  info.refs = Array.from({ length: 4000 }, (_, i) => 'refs/remotes/origin/topic/' + i)
  const choices = switchChoices(info)
  assert.equal(matchingBranches(choices, '').length, 4000)
  assert.equal(matchingBranches(choices, 'topic/3999')[0].source, info.refs.at(-1))
})

test('partial choices are bound to one file version and never forward code to Git', () => {
  const { reviews } = demo(0)
  const list = candidates(items(reviews, {}), reviews[0].root, [])
  const first = list[0].id
  const ids = new Set([first, list[1].id])
  const selection = new Map([[first, { ids: [0, 2], total: 4, token: 'fixture' }]])
  const picks = selectedFiles(list, ids, selection)
  assert.deepEqual(picks[0].blocks, { ids: [0, 2], token: 'fixture' })
  assert.equal(picks[1].blocks, undefined)
  assert.equal(selectedFiles(list, new Set(), selection).length, 0)
  list[0].item.file.version = 'updated'
  assert.deepEqual(selectedFiles(candidates(items(reviews, {}), reviews[0].root, []), ids, selection), [
    picks[1],
  ])
})

test('MR confirms the exact preview target without retyping, other protected writes still require a branch', () => {
  const info = mockInfo(demo(0).reviews[0])
  const action = {
    kind: 'mergeRequest',
    remote: 'origin',
    target: 'pre',
    title: '示例',
    description: '',
  } as const
  const plan = { ...mockPlan(info, action), protect: true, blocked: '' }
  assert.equal(confirmationFor(action, plan, ''), 'pre')
  assert.equal(confirmationFor({ ...action, target: 'prod' }, plan, ''), null)
  assert.equal(confirmationFor(action, { ...plan, blocked: '已有 MR' }, ''), null)
  const push = { kind: 'push', remote: 'origin', source: plan.branch, target: plan.branch } as const
  assert.equal(confirmationFor(push, plan, ''), null)
  assert.equal(confirmationFor(push, plan, plan.branch), plan.branch)
  assert.equal(confirmationFor({ kind: 'merge', source: 'feature' }, plan, 'pre'), null)
})

test('pull selects the actual upstream without redirecting a different remote', () => {
  const info = {
    ...mockInfo(demo(0).reviews[0]),
    remotes: ['team', 'origin'],
    upstream: { remote: 'team', branch: 'feature/review' },
  }
  assert.deepEqual(pullFrom(info), info.upstream)
  assert.deepEqual(pullFrom(info, 'origin'), { remote: 'origin', branch: info.branch })
  assert.deepEqual(pullFrom({ ...info, upstream: null }), { remote: 'origin', branch: info.branch })
  assert.equal(pullFrom(undefined).remote, '')
})

test('Tab accepts only an explicit highlight or the sole filtered branch', () => {
  const options = ['prod', 'production', 'release/mobile'].map((value) => ({ label: value, value }))
  const many = matchingBranches(options, 'pro')
  assert.equal(branchCompletion(many, 'pro', -1), -1)
  assert.equal(branchCompletion(many, 'pro', 1), 1)
  assert.equal(branchCompletion(many, 'pro', 8), -1)
  const one = matchingBranches(options, 'MOBILE')
  assert.equal(branchCompletion(one, 'MOBILE', -1), 0)
  assert.equal(branchCompletion(one, '', -1), -1)
  assert.equal(branchCompletion(one, ' ', 0), 0)
  assert.equal(branchCompletion([], 'unknown', -1), -1)
  assert.equal(branchCompletion([{ value: '' }], '当前', -1), -1)
})

test('a protected pull still requires an exact branch and an unblocked preview', () => {
  const info = { ...mockInfo(demo(0).reviews[0]), branch: 'main' }
  const action = { kind: 'pull' as const, remote: 'origin', source: 'main' }
  const plan = { ...mockPlan(info, action), protect: true, blocked: '' }
  for (const input of ['', 'ma', 'origin/main', 'MAIN', 'main ']) {
    assert.equal(confirmationFor(action, plan, input), null)
  }
  assert.equal(confirmationFor(action, plan, 'main'), 'main')
  assert.equal(confirmationFor(action, { ...plan, blocked: 'stale' }, 'main'), null)
})

test('push choices only include local heads and branches of the exact selected remote', () => {
  const info = mockInfo(demo(0).reviews[0])
  info.refs.push('refs/remotes/origin/HEAD', 'refs/remotes/origin-2/release/v2', 'refs/tags/t1')
  const { local, targets } = pushChoices(info, 'origin')
  assert.deepEqual(
    local.map((x) => x.value),
    [info.branch, 'main', 'feature/shipping'],
  )
  assert.equal(local[0].hint, '当前分支')
  assert.deepEqual(
    targets.map((x) => x.value),
    ['main', 'feature/delivery'],
  )
  assert.deepEqual(
    pushChoices(info, 'origin-2').targets.map((x) => x.value),
    ['release/v2'],
  )
  assert.deepEqual(pushChoices(info, 'elsewhere').targets, [])
  assert.equal(branchCompletion(matchingBranches(local, 'shipp'), 'shipp', -1), 0)
})

test('push previews and protected confirmations use the exact selected destination', () => {
  const info = mockInfo(demo(0).reviews[0])
  const push = { kind: 'push', source: 'feature/shipping', target: 'main', remote: 'origin' } as const
  const plan = { ...mockPlan(info, push), guard: 'main', protect: true, blocked: '' }
  assert.equal(plan.branch, push.source)
  assert.equal(plan.target, 'origin/main')
  assert.equal(confirmationFor(push, plan, info.branch), null)
  assert.equal(confirmationFor(push, plan, push.source), null)
  assert.equal(confirmationFor(push, plan, 'main'), 'main')
  const combined = mockPlan(info, {
    kind: 'commitAndPush',
    remote: 'other',
    target: 'release/v2',
    message: 'fixture',
    files: [],
  })
  assert.equal(combined.branch, info.branch)
  assert.equal(combined.target, 'other/release/v2')
})

test('push sync keeps the actual destination on the correct side of the conflict editor', () => {
  const route = {
    branch: 'third',
    head: 'a',
    source: 'fix',
    target: 'develop-all',
    local: 'b',
    upstream: 'c',
    remote: 'team',
  }
  assert.deepEqual(pushSides(route), { left: 'team/develop-all', right: 'fix' })
  assert.deepEqual(pushSides({ ...route, target: 'fix' }), { left: 'fix', right: 'team/fix' })
  const action = { kind: 'push', remote: 'team', target: 'develop-all', source: 'fix' } as const
  const plan = {
    ...mockPlan(mockInfo(demo(0).reviews[0]), action),
    sync: true,
    protect: true,
    guard: 'develop-all',
    blocked: '',
  }
  assert.equal(pushLabel(action, plan), '先拉取再推送')
  assert.equal(
    pushLabel({ ...action, kind: 'commitAndPush', files: [], message: 'local' }, plan),
    '提交、拉取并推送',
  )
  assert.equal(pushLabel(action, { ...plan, sync: false }), '推送')
  assert.equal(confirmationFor({ kind: 'pushMerge', route }, plan, 'third'), null)
  assert.equal(confirmationFor({ kind: 'pushMerge', route }, plan, 'develop-all'), 'develop-all')
})
