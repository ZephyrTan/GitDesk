import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { items, assess, matches, exportNotes, projectRows, togglePin } from '../src/model.ts'
import { changeMarks, makeRows } from '../src/diff.ts'
test('mark belongs to repository, branch, path and version', () => {
  const example = demo(0)
  const entries = items(example.reviews, {})
  const marks = { [entries[0].key]: entries[0].file.version }
  assert.equal(items(example.reviews, marks).filter((x) => x.complete).length, 1)
  assert.equal(items(demo(1).reviews, marks).filter((x) => x.changed).length, 1)
  for (const field of ['root', 'base', 'branch']) {
    const repo = { ...example.reviews[0], [field]: 'new' }
    assert.equal(items([repo], marks).filter((x) => x.complete).length, 0)
  }
  assert.equal(entries.filter((x) => matches(x, 'new', '')).length, 2)
  assert.equal(entries.filter((x) => matches(x, 'new', 'shipping.ts')).length, 1)
})
test('approval does not cover other staged contents', () => {
  const repo = demo(0).reviews[0]
  repo.files = [repo.files[2]]
  const x = items([repo], {})[0],
    marks = { [x.key]: x.file.version }
  const check = () => assess(items([repo], marks), [repo], [])
  assert.equal(check().clear, false)
  assert.equal(check().unchecked.length, 1)
  marks[x.key + '#'] = x.file.stageVersion
  assert.equal(check().clear, true)
  repo.branch = 'master'
  assert.equal(check().clear, false)
  repo.branch = 'feature/checkout'
  repo.files[0].stageVersion = 'next'
  assert.equal(check().clear, false)
  assert.equal(check().pending[0].changed, true)
})
test('CRLF, extra lines, empty files, folds and context', () => {
  for (const split of [true, false]) {
    const r = makeRows('甲\r\n乙\n', '甲\n乙\n丙', split, true)
    assert.deepEqual([r.removed, r.added], [1, 2])
    assert.equal(r.rows.at(-1)?.right.n, 3)
    assert.equal(makeRows('', '', split, false).rows.length, 0)
    assert.equal(makeRows('', '新文件\n', split, true).added, 1)
    const lines = 'x\n'.repeat(150)
    assert.equal(makeRows(lines, lines + 'x', split, false).rows.at(-1)?.right.n, 151)
  }
})
test('resolved feedback stays private', () => {
  const a = { root: '/path/demo', path: 'abc.ts', branch: 'feat', body: 'check here', location: 'L1' }
  const txt = exportNotes([a, { ...a, resolved: true, body: 'done already' }])
  assert.match(txt, /check here/)
  assert.doesNotMatch(txt, /done already|\/path\//)
})

test('pinning keeps source, base and review paired across aliases, reordering and reload', () => {
  const repos = ['/a/shop', '/b/shop', '/c/shop'].map((root) => ({ ...demo(0).reviews[0], root }))
  const sources = [
    { root: '/a/shop', base: '' },
    { root: '/alias/shop', base: 'HEAD' },
    { root: '/c/shop', base: 'main' },
  ]
  const original = projectRows(repos, sources)
  const first = togglePin(undefined, '/alias/shop')
  const both = togglePin(first, '/c/shop')
  const sorted = projectRows(repos, sources, JSON.parse(JSON.stringify(both)))
  assert.deepEqual(
    sorted.map((r) => [r.index, r.repo.root, r.source.base, r.pinned]),
    [
      [2, '/c/shop', 'main', true],
      [1, '/b/shop', 'HEAD', true],
      [0, '/a/shop', '', false],
    ],
  )
  const one = togglePin(both, '/c/shop')
  assert.deepEqual(one, first)
  assert.deepEqual(
    projectRows(repos, sources, one).map((r) => r.index),
    [1, 0, 2],
  )
  assert.deepEqual(projectRows(repos, sources, togglePin(one, '/alias/shop')), original)
  assert.deepEqual(both, ['/c/shop', '/alias/shop'])
})

test('change markers group unified replacements and span folded context', () => {
  const kept = Array.from({ length: 50 }, (_, i) => i + '\n').join('')
  for (const split of [true, false]) {
    const { rows } = makeRows(
      'old\n' + kept + 'removed\n' + kept,
      'new\n' + kept + kept + 'added\n',
      split,
      false,
    )
    const { marks, total } = changeMarks(rows)
    assert.deepEqual(
      marks.map((m) => m.kind),
      ['edit', 'remove', 'add'],
    )
    assert.equal(total, split ? 103 : 104)
    assert.ok(marks.every((m) => rows[m.row].changed))
    assert.equal(marks.at(-1)?.offset, total - 1)
  }
  assert.deepEqual(changeMarks([]), { marks: [], total: 0 })
})
