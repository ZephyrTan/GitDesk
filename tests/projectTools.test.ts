import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  restartPlan,
  runnableScript,
  runtime,
  scriptSteps,
  findScripts,
  neighbourAfterClose,
  projectGroups,
  resumeProject,
  resumeTab,
} from '../src/projectTools.ts'

const tools = {
  versions: ['v22.23.4', 'v20.20.2'],
  recommended: 'v22.23.4',
  scripts: { dev: 'vite', predev: 'prepare', postdev: 'check', 'dev:mini': 'build' },
  manifest: 'sample',
  notice: '',
}

test('project preference overrides only its own recommendation and missing versions stay unavailable', () => {
  assert.equal(runtime(tools, 'v20.20.2').node, 'v20.20.2')
  assert.equal(runtime(tools).node, 'v22.23.4')
  assert.deepEqual(runtime(tools, 'v16.0.0'), { node: 'v16.0.0', missing: true, canRun: false })
  assert.equal(runtime({ ...tools, versions: [], recommended: null }).canRun, false)
})

test('script previews show exact pre and post hooks and keep names with colons', () => {
  assert.deepEqual(
    scriptSteps(tools.scripts, 'dev').map((x) => x.command),
    ['prepare', 'vite', 'check'],
  )
  assert.deepEqual(scriptSteps(tools.scripts, 'dev:mini'), [{ name: 'dev:mini', command: 'build' }])
  assert.deepEqual(scriptSteps(tools.scripts, 'constructor'), [])
})

test('direct launch and restart reject option-like and control character script names', () => {
  assert.equal(runnableScript('dev:mini'), true)
  for (const key of ['', '-bad', 'dev\n', 'a\x7f', 'a\x85']) assert.equal(runnableScript(key), false)
})

const tab = { id: 1, root: '/demo', source: '/demo', node: 'v22.23.4', script: 'dev', manifest: 'sample' }
test('running and exited tabs use the current project runtime on restart', () => {
  for (const exit of [undefined, '已退出 · 1']) {
    assert.deepEqual(restartPlan({ ...tab, exit }, tools, 'v20.20.2'), {
      review: false,
      node: 'v20.20.2',
      script: 'dev',
      manifest: 'sample',
    })
  }
  assert.throws(() => restartPlan(tab, tools, 'v16.0.0'), /Node/)
})

test('check manifest, script and hooks before stopping a process', () => {
  const updated = { ...tools, manifest: 'changed', scripts: { ...tools.scripts, predev: 'new' } }
  assert.deepEqual(restartPlan(tab, updated), { review: true })
  assert.equal(restartPlan({ ...tab, manifest: updated.manifest }, updated).review, false)
  assert.deepEqual(restartPlan({ ...tab, manifest: undefined }, tools), { review: true })
  for (const script of [undefined, '-bad', 'missing', 'constructor']) {
    assert.throws(() => restartPlan({ ...tab, script }, tools))
  }
})

test('script search includes far results, handles case and returns no phantom entries', () => {
  const keys = Array.from({ length: 2000 }, (_, i) => 'spec:unit-' + i)
  assert.deepEqual(findScripts(keys, ' UNIT-1999 '), ['spec:unit-1999'])
  assert.equal(findScripts(keys, '').length, 2000)
  assert.deepEqual(findScripts(keys, 'nothing'), [])
})

test('closing a terminal only picks a neighbour when the visible tab closes', () => {
  const tabs = [1, 2, 3].map((id) => ({ id, root: '/example/' + id, source: '/example/' + id }))
  assert.equal(neighbourAfterClose(tabs, 2, 1), undefined)
  assert.equal(neighbourAfterClose(tabs, undefined, 2), undefined)
  assert.equal(neighbourAfterClose(tabs, 2, 2), tabs[2])
  assert.equal(neighbourAfterClose(tabs, 3, 3), tabs[1])
  assert.equal(neighbourAfterClose(tabs.slice(0, 1), 1, 1), undefined)
  assert.equal(neighbourAfterClose(tabs, 4, 4), undefined)
})

test('project choices follow pinned order, distinguish names and exclude exited tabs from counts', () => {
  const a = { root: '/one/web', source: '/alias/web' }
  const b = { root: '/two/web', source: '/two/web' }
  const c = { root: '/one/api', source: '/one/api' }
  const tabs = [
    { ...a, id: 1 },
    { ...b, id: 2, script: 'start' },
    { ...b, id: 3, exit: '已退出' },
    { ...a, id: 4 },
  ]
  const groups = projectGroups([b, c, a], tabs)
  assert.deepEqual(
    groups.map((g) => g.label),
    ['/two/web', 'api', '/alias/web'],
  )
  assert.deepEqual(
    groups.map((g) => g.running),
    [1, 0, 2],
  )
  assert.deepEqual(
    groups[0].tabs.map((t) => t.id),
    [2, 3],
  )
  assert.equal(neighbourAfterClose(groups[2].tabs, 1, 1)?.id, 4)
  assert.equal(neighbourAfterClose(groups[0].tabs.slice(0, 1), 2, 2), undefined)
})

test('switching projects restores the project tab without starting a process', () => {
  const p = { source: '/work/a', root: '/work/a' }
  const tabs = [
    { ...p, id: 1 },
    { ...p, id: 2 },
    { ...p, id: 3, exit: 'done' },
  ]
  assert.equal(resumeTab(tabs, 1)?.id, 1)
  assert.equal(resumeTab(tabs, 9)?.id, 2)
  assert.equal(resumeTab(tabs.slice(2), undefined)?.id, 3)
  assert.equal(resumeTab([], 1), undefined)
})

test('all sessions prefer the same configured project, then the nearest other tab', () => {
  const a = { source: '/alias/web', root: '/one/web' }
  const b = { source: '/one/web', root: '/one/web' }
  const tabs = [
    { ...a, id: 1 },
    { ...b, id: 2 },
    { ...a, id: 3 },
    { ...b, id: 4 },
  ]
  assert.equal(neighbourAfterClose(tabs, 1, 1), tabs[2])
  assert.equal(neighbourAfterClose(tabs, 3, 3), tabs[0])
  assert.equal(neighbourAfterClose(tabs, 1, 2), undefined)
  assert.equal(neighbourAfterClose(tabs.slice(0, 2), 1, 1), tabs[1])
  assert.deepEqual(resumeProject(tabs[1], [a, b]), { ...b, action: 'terminal', resume: true })
  assert.deepEqual(resumeProject(tabs[0], [b]), { ...a, unavailable: true, action: 'terminal', resume: true })
  assert.equal(resumeProject(tabs[0], [{ ...a, root: '/other/web' }]).unavailable, true)
  assert.equal(resumeProject(tabs[0], [{ ...a, unavailable: true }]).unavailable, true)
})
