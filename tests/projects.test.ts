import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initial, projectRows } from '../src/model.ts'
import { demo } from '../src/demo.ts'
import {
  appendParked,
  splitProjects,
  scanProjects,
  projectMatch,
  moveProject,
  workingNotes,
} from '../src/projects.ts'

test('project moves preserve source order, pins, aliases, resolved notes, Node and marks', () => {
  const [a, b] = demo(0).reviews
  const source = { root: '/East/shop', node: 'v22', base: 'HEAD' }
  const sources = [{ root: '/west/shop', base: '' }, source]
  const note = { root: a.root, path: 'demo', location: '', key: 'a', branch: 'main', id: '1', body: 'ok' }
  const other = { ...note, root: b.root, id: '2' }
  const m = {
    ...initial(),
    sources,
    notes: [note, { ...note, resolved: true }, other],
    marks: { a: 'ok' },
    pinned: [source.root],
  }
  assert.deepEqual(splitProjects(sources, undefined).working, sources)
  const next = moveProject(m, source, a.root)
  const { working, paused } = splitProjects(sources, JSON.parse(JSON.stringify(next)).parked)
  assert.deepEqual(working, [sources[0]])
  assert.deepEqual(workingNotes(m.notes, paused, [b]), [other])
  assert.equal(projectMatch(source, a.root, 'east/'), true)
  assert.equal(projectMatch(source, a.root, a.root.toLowerCase()), true)
  assert.equal(projectMatch(sources[0], b.root, 'east/'), false)
  const active = moveProject(next, source)
  assert.deepEqual(active, { ...m, parked: {} })
  assert.equal(projectRows([b, a], active.sources, active.pinned)[0].repo, a)
})

test('scan skips paused sources even between batches and drops stale results', async () => {
  const sources = Array.from({ length: 7 }, (_, i) => ({ root: '/repo/' + i, base: '' }))
  let m = moveProject({ ...initial(), sources }, sources[1], '/one')
  const calls: string[] = []
  const repo = demo(0).reviews[0]
  const results = await scanProjects(
    sources,
    () => true,
    () => m.parked,
    async (source) => {
      calls.push(source.root)
      if (source === sources[0]) {
        m = moveProject(m, source, repo.root)
        m = moveProject(m, sources[4], '/four')
      }
      return repo
    },
  )
  assert.deepEqual(
    calls,
    [0, 2, 3, 5, 6].map((i) => sources[i].root),
  )
  assert.deepEqual(
    [...results!.keys()],
    [2, 3, 5, 6].map((i) => sources[i].root),
  )
  assert.equal(
    await scanProjects(
      sources,
      () => false,
      () => undefined,
      async () => repo,
    ),
    undefined,
  )
  const none = await scanProjects(
    sources,
    () => true,
    () => Object.fromEntries(sources.map((s) => [s.root, s.root])),
    async () => assert.fail('paused repository scanned'),
  )
  assert.equal(none?.size, 0)
})

test('batch import skips both groups and duplicates without changing working projects or preferences', async () => {
  const a = { root: '/a/app', base: 'refs/heads/main', node: 'v22' }
  const b = { root: '/alias', base: 'HEAD' }
  const m = {
    ...initial(),
    sources: [a, b],
    pinned: [a.root, b.root],
    marks: { old: 'ok' },
    parkedOpen: false,
    parked: { '/alias': '/b/app' },
    notes: [{ root: a.root, path: 'demo', location: '', key: 'a', branch: 'main', id: '1', body: 'ok' }],
  }
  const original = structuredClone(m)
  const { next, message } = appendParked(m, {
    roots: ['/a/app', '/alias', '/b/app', '/c/app', '/d/app', '/d/app'],
    duplicates: 2,
    invalid: 1,
  })
  assert.deepEqual(m, original)
  assert.equal(message, '暂放新增 2 个 · 重复 6 个 · 无效 1 个')
  assert.deepEqual(next, {
    ...m,
    sources: [a, b, { root: '/c/app', base: '' }, { root: '/d/app', base: '' }],
    parked: { ...m.parked, '/c/app': '/c/app', '/d/app': '/d/app' },
  })
  const reopened = JSON.parse(JSON.stringify(next))
  assert.deepEqual(splitProjects(reopened.sources, reopened.parked).working, [a])
  const calls: string[] = []
  await scanProjects(
    reopened.sources,
    () => true,
    () => reopened.parked,
    async (source) => {
      calls.push(source.root)
      return demo(0).reviews[0]
    },
  )
  assert.deepEqual(calls, [a.root])
  assert.equal(appendParked(next, { roots: ['/c/app'], duplicates: 0, invalid: 0 }).next, next)
  assert.equal(appendParked(next, { roots: [], duplicates: 0, invalid: 3 }).next, next)
})

test('first import exits the demo without saving its marks and does not start a working list', () => {
  const demoState = { ...initial(), marks: { sample: 'done' }, pinned: ['sample'], editor: 'vscode' as const }
  const { next } = appendParked(demoState, { roots: ['/real/repo'], duplicates: 0, invalid: 0 })
  assert.deepEqual(next.marks, {})
  assert.equal(next.pinned, undefined)
  assert.equal(next.editor, 'vscode')
  assert.deepEqual(splitProjects(next.sources, next.parked).working, [])
  assert.equal(next.sources.length, 1)
})
