import { test } from 'node:test'
import assert from 'node:assert/strict'
import { finished, hasMarkers, joinSides, sampleConflict, splitConflict } from '../src/conflicts.ts'

test('manual selection keeps both automatic regions and a line boundary', () => {
  const l = splitConflict(sampleConflict)
  assert.equal(l.blocks.length, 1)
  assert.equal(finished(l, {}, 0), undefined)
  assert.equal(finished(l, { '0-0': { value: 'manual', done: false } }, 0), undefined)
  assert.equal(
    finished(l, { '0-0': { value: 'manual', done: true } }, 0)?.content,
    l.blocks[0].before + 'manual\n' + l.tail,
  )
  for (const side of ['ours', 'theirs', 'base'] as const) {
    assert.equal(
      finished(l, { '0-0': { value: l.blocks[0][side], done: true } }, 0)?.content,
      sampleConflict[side],
    )
  }
})
test('two hunks stay separate, unreviewed and marker-bearing results block confirmation', () => {
  const l = splitConflict({ ...sampleConflict, merged: sampleConflict.merged.repeat(2) })
  assert.equal(l.blocks.length, 2)
  const edits = { '0-0': { value: l.blocks[0].ours, done: true } }
  assert.equal(finished(l, edits, 0), undefined)
  assert.equal(finished(l, { ...edits, '0-1': { value: '=======\n', done: true } }, 0), undefined)
  assert.equal(
    finished(l, { ...edits, '0-1': { value: l.blocks[1].theirs, done: true } }, 0)?.content,
    sampleConflict.ours! + sampleConflict.theirs!,
  )
  assert.ok(hasMarkers('first\n>>>>>>> branch'))
})
test('deletion differs from an empty file, mixed line endings and missing trailing newline survive', () => {
  const l = splitConflict({ ...sampleConflict, ours: null })
  assert.deepEqual(finished(l, { '1-0': { value: null, done: true } }, 1), { path: l.path, content: null })
  assert.equal(finished(l, { '1-0': { value: '', done: true } }, 1)?.content, '')
  assert.equal(joinSides('a', 'b\n'), 'a\nb\n')
  const last = splitConflict({
    path: 'x',
    ours: 'a',
    theirs: 'b',
    base: null,
    merged: '<<<<<<< HEAD\na\n||||||| base\n=======\nb\n>>>>>>> other\n',
  })
  assert.equal(last.blocks[0].ours, 'a')
  const win = splitConflict({ ...sampleConflict, merged: sampleConflict.merged.replace(/\n/g, '\r\n') })
  assert.equal(win.blocks[0].theirs, '  const limit = 209\r\n')
  assert.equal(
    finished(win, { '0-0': { done: true, value: 'test' } }, 0)?.content,
    win.blocks[0].before + 'test\r\n' + win.tail,
  )
})
