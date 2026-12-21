import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runtime, scriptSteps, findScripts } from '../src/projectTools.ts'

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

test('script search includes far results, handles case and returns no phantom entries', () => {
  const keys = Array.from({ length: 2000 }, (_, i) => 'spec:unit-' + i)
  assert.deepEqual(findScripts(keys, ' UNIT-1999 '), ['spec:unit-1999'])
  assert.equal(findScripts(keys, '').length, 2000)
  assert.deepEqual(findScripts(keys, 'nothing'), [])
})
