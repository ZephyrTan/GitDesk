import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { rollbackRequest, rollbackRows } from '../src/rollback.ts'
test('rollback folder uses a path boundary, includes hidden changes, never selects removals by default', () => {
  const repo = demo(0).reviews[0]
  const change = { ...repo.files[0], head: 'head', index: 'index', path: 'src/sub/a' }
  repo.files = [
    change,
    { ...change, path: 'src2/b' },
    { ...change, path: 'src/c', staged: true, unstaged: false },
    { ...change, path: 'src/new', head: '', index: '' },
    { ...change, path: 'src/added', head: '', staged: true },
    { ...change, path: 'src/history', unstaged: false, committed: true },
  ]
  const work = rollbackRows(repo, { folder: 'src' }, false)
  assert.deepEqual(
    work.filter((r) => r.preselected).map((r) => r.file.path),
    ['src/sub/a'],
  )
  assert.deepEqual(
    work.map((r) => r.file.path),
    ['src/sub/a', 'src/c', 'src/new', 'src/added'],
  )
  assert.deepEqual(
    work.filter((r) => !r.disabled && !r.remove).map((r) => r.file.path),
    ['src/sub/a', 'src/added'],
  )
  const both = rollbackRows(repo, { folder: 'src' }, true)
  assert.deepEqual(
    both.filter((r) => !r.disabled && !r.remove).map((r) => r.file.path),
    ['src/sub/a', 'src/c'],
  )
  assert.deepEqual(rollbackRequest(repo, both, true).action.remove, ['src/new', 'src/added'])
  assert.equal(rollbackRows(repo, { file: 'src/sub/a' }, true).length, 1)
})

test('untracked replacements are opt-in before restoring HEAD', () => {
  const repo = demo(0).reviews[0]
  repo.files = [{ ...repo.files[0], kind: 'U', staged: true, unstaged: true, index: '', head: 'original' }]
  const [row] = rollbackRows(repo, { file: repo.files[0].path }, true)
  assert.ok(row.remove)
  assert.equal(row.label, '移到废纸篓后恢复 HEAD')
})

test('commit selection is exact across folders and never preselects partial or new files', () => {
  const repo = demo(0).reviews[0]
  const change = { ...repo.files[0], head: 'h', index: 'i' }
  repo.files = [
    { ...change, path: 'src/a' },
    { ...change, path: 'src/ab' },
    { ...change, path: 'lib/b' },
    { ...change, path: 'lib/c', kind: 'U', index: '', head: '' },
    { ...change, path: 'src/staged', staged: true, unstaged: false },
  ]
  const scope = { paths: new Set(['src/a', 'lib/b', 'lib/c', 'src/staged']), partial: new Set(['lib/b']) }
  for (const head of [false, true]) {
    const rows = rollbackRows(repo, scope, head)
    assert.deepEqual(
      rows.map((r) => r.file.path),
      [...scope.paths],
    )
    const selected = rows.filter((r) => r.preselected)
    const { action } = rollbackRequest(repo, selected, head)
    assert.deepEqual(
      action.files.map((f) => f.path),
      head ? ['src/a', 'src/staged'] : ['src/a'],
    )
    assert.deepEqual(action.remove, [])
    assert.equal(rows[1].partial, true)
  }
  const folder = rollbackRows(repo, { folder: 'lib', partial: scope.partial }, false)
  assert.equal(
    folder.some((r) => r.preselected),
    false,
  )
  assert.equal(rollbackRows(repo, { file: 'lib/b', partial: scope.partial }, true)[0].preselected, false)
})
