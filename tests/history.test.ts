import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { branchDirectory, mockInfo, mockPlan } from '../src/git.ts'
import {
  tracks,
  referenceOptions,
  eligibleForPick,
  historyMatches,
  branchLinks,
  branchRelation,
  relationLabel,
  mergeClue,
  revisionReport,
} from '../src/history.ts'
import {
  sampleRevisions,
  samplePage,
  sampleRange,
  sampleContext,
  sampleCoverage,
  sampleTrace,
  sampleIntroduced,
} from '../src/sampleHistory.ts'
import {
  localTime,
  originalTime,
  timeHint,
  unixTime,
  dayPeriod,
  periodDays,
  recentDays,
} from '../src/commitTime.ts'

test('branch actions distinguish tracking a new remote, opening a local namesake, and the current branch', () => {
  const repo = demo(0).reviews[0]
  const info = mockInfo(repo)
  const remote = 'refs/remotes/origin/feature/delivery'
  const current = 'refs/heads/' + repo.branch
  const same = 'refs/remotes/origin/' + repo.branch
  info.refs.push(same, 'refs/remotes/origin/HEAD', 'refs/remotes/unknown/other')
  const entries = branchDirectory(info, [remote, 'refs/heads/stale'])
  assert.equal(entries[0].ref, current)
  assert.equal(entries[0].source, undefined)
  assert.equal(entries[1].ref, remote)
  assert.equal(entries[1].source, remote)
  assert.equal(entries[1].favorite, true)
  assert.equal(entries[1].tip, info.refTips![remote])
  assert.equal(entries.find((b) => b.ref === 'refs/remotes/origin/main')?.source, 'refs/heads/main')
  assert.equal(entries.find((b) => b.ref === same)?.source, undefined)
  assert.equal(entries.find((b) => b.ref === 'refs/remotes/unknown/other')?.source, undefined)
  assert.equal(
    entries.some((b) => b.label.endsWith('/HEAD')),
    false,
  )
  assert.equal(referenceOptions(info).filter((o) => o.value === current).length, 0)
})
test('the history graph follows actual parent IDs and does not link filtered or missing commits', () => {
  const { rows, width } = tracks(sampleRevisions)!
  assert.equal(width, 2)
  assert.equal(rows[1].edges.length, 2)
  assert.equal(rows[2].through.length, 1)
  assert.equal(rows[2].edges[0].end, rows[3].edges[0].end)
  assert.equal(rows.at(-1)?.edges.length, 0)
  const filtered = tracks([sampleRevisions[0], sampleRevisions[3]])!
  assert.equal(filtered.rows[0].edges.length, 0)
  assert.equal(filtered.rows[1].input, false)
  const parents = Array.from({ length: 7 }, (_, i) => String(i))
  const base = sampleRevisions[0]
  assert.equal(
    tracks([{ ...base, parents }, ...parents.map((id) => ({ ...base, id, parents: [] }))]),
    undefined,
  )
  assert.ok(eligibleForPick(sampleRevisions[0], base.id))
  assert.ok(eligibleForPick(sampleRevisions[1], base.id))
  assert.ok(eligibleForPick(sampleRevisions.at(-1)!, base.id))
  assert.equal(eligibleForPick(sampleRevisions[3], base.id), '')
  const cherry = mockPlan(mockInfo(demo(0).reviews[0]), { kind: 'cherryPick', sha: sampleRevisions[3].id })
  assert.deepEqual(cherry.commits, [sampleRevisions[3]])
  assert.ok(cherry.blocked)
  assert.deepEqual(historyMatches(sampleRevisions, '小林 4b15E 折扣'), [base])
  assert.deepEqual(historyMatches(sampleRevisions, '12-23'), [base])
})

test('sample range, file history and ahead/behind directions are reversible and consistent', () => {
  const repo = demo(0).reviews[0]
  const info = mockInfo(repo)
  const source = 'refs/remotes/origin/feature/delivery'
  const incoming = samplePage(info, { source, side: 'incoming' }, repo.root)
  const outgoing = samplePage(info, { source, side: 'outgoing' }, repo.root)
  assert.equal(incoming.commits.length, 1)
  assert.equal(outgoing.commits.length, 4)
  const all = samplePage(info, { allBranches: true, source: '', side: 'all' }, repo.root).commits
  assert.equal(all.length, 7)
  assert.equal(new Set(all.map((c) => c.id)).size, 7)
  assert.equal(all[0].id, incoming.commits[0].id)
  assert.deepEqual(
    samplePage(info, { allBranches: true, source: '', side: 'all', mode: 'merges' }, repo.root).commits,
    [sampleRevisions[1]],
  )
  assert.equal(samplePage(info, { source: '', side: 'all', file: 'unknown.ts' }, repo.root).commits.length, 0)
  const a = info.head,
    b = incoming.commits[0].id
  const forward = sampleRange(repo.root, a, b)
  const backward = sampleRange(repo.root, b, a)
  assert.ok(forward.files.length > 0)
  assert.equal(forward.files.length, backward.files.length)
  for (const { path, kind } of forward.files) {
    const pair = backward.pairs.get(path)!
    assert.deepEqual(forward.pairs.get(path), { before: pair.after, after: pair.before })
    assert.equal(
      backward.files.find((f) => f.path === path)?.kind,
      kind === 'M' ? 'M' : kind === 'D' ? 'A' : 'D',
    )
  }
  assert.deepEqual(sampleRange(repo.root, b, b).files, [])
})

test('copyable history reports attribute the selected source, timezone and current refs without claiming a historical branch', () => {
  const repo = demo(0).reviews[0],
    info = mockInfo(repo)
  const merge = sampleRevisions[1]
  const context = sampleContext(info, merge)
  const text = revisionReport(merge, { ...context, shallow: true, tags: ['cut-1'] }, { side: 1, total: 1 })
  assert.match(text, /标题线索 +feature\/shipping → feature\/checkout/)
  assert.match(text, /来源 1 相对第一父提交带入 1 条提交/)
  assert.match(text, /原记录 2026-12-22 17:24:31 UTC\+08:00/)
  assert.match(text, /提交者 +小夏/)
  assert.match(text, /浅克隆/)
  assert.match(text, /cut-1/)
  assert.ok(merge.parents!.every((p) => text.includes(p)))
  assert.ok(text.includes(repo.branch))
  const report = revisionReport(merge, context, {
    files: [],
    body: '说明',
    parents: merge.parents!,
    truncated: true,
  })
  assert.match(report, /说明…（正文已截断）/)
  assert.doesNotMatch(report, /带入/)
})

test('commit times retain original offsets, seconds, author and committer and tolerate legacy date labels', () => {
  const orig = '2026-12-26T17:16:03+05:30'
  assert.equal(originalTime(orig), '2026-12-26 17:16:03 UTC+05:30')
  assert.equal(originalTime('2026-01-02T22:33:55.000Z'), '2026-01-02 22:33:55 UTC+00:00')
  assert.equal(originalTime('2026-11-05T12:01:09-03:30'), '2026-11-05 12:01:09 UTC-03:30')
  assert.equal(localTime('2026-12-26'), '2026-12-26')
  assert.equal(localTime(orig), localTime(unixTime(Date.parse(orig) / 1000)))
  assert.match(localTime(orig), / [0-9]{2}:[0-9]{2}:03$/)
  assert.ok(timeHint(orig).includes('UTC+05:30'))
  assert.equal(unixTime(NaN), '')
  assert.deepEqual(historyMatches(sampleRevisions, '小夏 12-22'), [sampleRevisions[1]])
  assert.deepEqual(historyMatches(sampleRevisions, '17:24:31'), [sampleRevisions[1]])
})

test('time filtering works at local day boundaries, leap days, reverse and incomplete input', () => {
  assert.equal(dayPeriod('2026-02-29', '2026-03-01'), undefined)
  assert.equal(dayPeriod('2026-02-28', '2026-02-27'), undefined)
  assert.equal(dayPeriod('', '2026-02-24'), undefined)
  const days = { start: '2024-02-29', end: '2024-03-02' }
  assert.deepEqual(recentDays(3, new Date('2024-03-02T01:23:45')), days)
  const period = dayPeriod(days.start, days.end)!
  assert.deepEqual(periodDays(period), days)
  assert.equal(localTime(unixTime(period.start)), '2024-02-29 00:00:00')
  assert.equal(localTime(unixTime(period.end)), '2024-03-02 23:59:59')
})

test('merge clues from messages never assert reachability or infer a deleted target', () => {
  const base = sampleRevisions[1]
  assert.deepEqual(mergeClue(base), { source: 'feature/shipping', target: 'feature/checkout' })
  assert.deepEqual(
    mergeClue({ ...base, subject: "Merge remote-tracking branch 'origin/feature/shipping' into qa" }),
    { source: 'origin/feature/shipping', target: 'qa' },
  )
  assert.deepEqual(mergeClue({ ...base, subject: 'Merge pull request #42 from org/topic' }), {
    source: 'org/topic',
    request: '#42',
  })
  assert.equal(mergeClue({ ...base, subject: 'merge improvements' }), undefined)
  assert.equal(mergeClue({ ...base, parents: ['single'] }), undefined)
  assert.equal(mergeClue({ ...base, subject: "Merge branch 'feature/test'" })?.target, undefined)
  assert.equal(mergeClue({ ...base, subject: "Merge branch 'pr' into 'release' extra" }), undefined)
})

test('sample membership, branch filters, merge trace and per-side commits use opposite ancestry directions', () => {
  const repo = demo(0).reviews[0]
  const info = mockInfo(repo)
  const [latest, merge, baseline, side] = sampleRevisions
  const all = branchDirectory(info, [])
  const included = sampleCoverage(info)
  assert.equal(branchRelation(all, 'included', included).length, 3)
  assert.deepEqual(
    branchRelation(all, 'new', included).map((r) => r.label),
    ['origin/feature/delivery'],
  )
  assert.equal(branchRelation(all, 'new').length, 0)
  const stale = { ...included, branches: { ...included.branches, 'refs/heads/main': 'stale' } }
  assert.equal(branchRelation(all, 'included', stale).length, 2)
  assert.equal(branchRelation(all, 'new', stale).length, 1)
  assert.match(relationLabel(0, 2), /已包含/)
  assert.match(relationLabel(2, 0), /快进/)
  assert.match(relationLabel(2, 5), /分叉/)
  assert.match(relationLabel(1, 0, true), /浅克隆/)
  assert.deepEqual(sampleTrace(side.id, latest.id), { kind: 'merge', commit: merge, sources: [1] })
  assert.deepEqual(sampleTrace(baseline.id, latest.id), { kind: 'direct' })
  assert.throws(() => sampleTrace(latest.id, side.id))
  assert.deepEqual(sampleContext(info, merge).parents, [baseline, side])
  assert.deepEqual(branchLinks(info.refTips).get(side.id), ['refs/heads/feature/shipping'])
  assert.deepEqual(sampleIntroduced(merge, side.id).commits, [side])
  const query = { source: '', side: 'all' as const }
  const single = Date.parse(merge.date) / 1000
  assert.deepEqual(
    samplePage(info, { ...query, period: { start: single, end: single } }, repo.root).commits,
    [merge],
  )
  assert.deepEqual(samplePage(info, { ...query, mode: 'merges' }, repo.root).commits, [merge])
  assert.equal(samplePage(info, { ...query, mode: 'firstParent' }, repo.root).commits.length, 5)
})
