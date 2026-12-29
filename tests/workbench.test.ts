import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { items, name, assess } from '../src/model.ts'
import { entryFor, findFiles, operations } from '../src/workbench.ts'
import { candidates, choiceFor, selectVisible, selectedFiles, visibleCandidates } from '../src/git.ts'
import { makeRows, changedSpan, changeMarks, matchingRows } from '../src/diff.ts'

test('preflight follows the local Git service branch warning and keeps detached warnings', () => {
  const repo = demo(0).reviews[0]
  const release = { ...repo, branch: 'release/v1', important: true }
  const other = { ...repo, branch: 'topic', important: false }
  const detached = { ...repo, branch: '(detached)', important: false }
  assert.deepEqual(assess([], [release, other, detached], []).sensitive, [release, detached])
})

test('quick open ranks filenames and combines project and path words without limiting the total', () => {
  const { reviews } = demo(0)
  const [first, second] = items(reviews, {})
  const matches = Array.from({ length: 10_000 }, (_, i) => ({
    ...first,
    file: { ...first.file, path: 'src/item-' + i + '.vue' },
  }))
  const exact = { ...second, repo: reviews[1], file: { ...second.file, path: 'src/item.vue' } }
  const prefix = { ...first, file: { ...first.file, path: 'item.vue.ts' } }
  const list = [...matches, prefix, exact]
  const result = findFiles(list, 'ITEM.VUE', reviews[0].root)
  assert.deepEqual(result.items, [exact, prefix])
  assert.equal(findFiles(list, ' item ', reviews[0].root).count, 10002)
  assert.equal(findFiles(list, '', reviews[0].root).items.length, 80)
  assert.deepEqual(findFiles(list, 'src ' + name(reviews[1].root), reviews[0].root).items, [exact])
  assert.deepEqual(findFiles(list, 'absent', reviews[0].root), { items: [], count: 0 })
  assert.equal(new Set(operations.map((op) => op[0])).size, operations.length)
  assert.deepEqual(entryFor('r', 'fileHistory', 'a.ts'), { path: 'r', mode: 'history', historyPath: 'a.ts' })
  assert.deepEqual(entryFor('r', 'create'), { path: 'r', mode: 'branches', create: true })
})

test('bulk selection leaves hidden choices intact, skips open notes and preserves individual blocks', () => {
  const { reviews } = demo(0)
  const [a, b, c] = candidates(items(reviews, {}), reviews[0].root, [])
  const note = { ...b, hasNote: true }
  const unavailable = { ...c, reason: 'conflict', id: 'blocked' }
  const visible = [a, note, unavailable]
  const initial = new Set([c.id])
  const checked = selectVisible(visible, initial, false)
  assert.deepEqual(initial, new Set([c.id]))
  assert.deepEqual(checked, new Set([c.id, a.id]))
  assert.deepEqual(visibleCandidates([...visible, c], '', true, checked), [a, c])
  assert.deepEqual(visibleCandidates([...visible, c], 'CHECKOUT.TS', false, checked), [a])
  const part = { token: 'fragment', total: 3, ids: [2] }
  const choice = choiceFor(c, part)
  assert.deepEqual(choice.blocks, { token: 'fragment', ids: [2] })
  assert.equal(choice.stageVersion, c.item.file.stageVersion)
  assert.deepEqual(selectedFiles([a, b, c], checked, new Map([[c.id, part]])), [choiceFor(a), choice])
  assert.deepEqual(selectVisible(visible, checked, true), initial)
})

test('aligned split and unified views reconstruct both files even for CRLFs, emoji and a missing final newline', () => {
  const before = 'head\r\n  const price = 32\r\n  return price / 5\r\nend'
  const after = 'head\r\n// 🚚\r\n  const price = 120\r\n  return price / 3\r\nend\n'
  for (const split of [false, true]) {
    const { rows } = makeRows(before, after, split, true)
    for (const key of ['left', 'right'] as const) {
      const lines = rows.flatMap((r) => (r[key] ? [r[key]!] : []))
      assert.equal(lines.map((l) => l.v).join(''), key === 'left' ? before : after)
      assert.deepEqual(
        lines.map((l) => l.n),
        lines.map((_, i) => i + 1),
      )
    }
    const price = rows.find((r) => r.left?.v.includes('32'))!
    assert.equal((split ? price.right : price.peer)?.n, 3)
    assert.equal(matchingRows(rows, 'PRICE', true).length, 0)
    assert.equal(matchingRows(rows, 'PRICE', false).length, split ? 2 : 4)
    assert.deepEqual(
      changeMarks(rows).marks.map((m) => m.kind),
      ['edit'],
    )
  }
  assert.deepEqual(changedSpan('send 🚚 now', 'send 🚀 now'), ['send ', '🚚', ' now'])
  assert.equal(changedSpan('a'.repeat(500), 'a'.repeat(500) + 'b'), undefined)
  assert.deepEqual(changedSpan('done', 'done!'), ['done', '', ''])
})

test('independent context expansion keeps the other folds and rail offsets stable', () => {
  const lines = Array.from({ length: 100 }, (_, i) => 'item-' + i + '\n')
  const after = lines.slice()
  after[20] = 'red\n'
  after[75] = 'blue\n'
  const render = (expanded?: Set<number>) =>
    makeRows(lines.join(''), after.join(''), true, false, expanded).rows
  const rows = render()
  const gaps = rows.filter((r) => r.gap)
  assert.equal(gaps.length, 3)
  const unfolded = render(new Set([gaps[1].start!]))
  assert.equal(unfolded.filter((r) => r.gap).length, 2)
  assert.deepEqual(matchingRows(rows, 'item-49', true), [])
  assert.equal(matchingRows(unfolded, 'item-49', true).length, 1)
  for (const result of [rows, unfolded]) {
    assert.equal(changeMarks(result).total, 100)
    assert.deepEqual(
      changeMarks(result).marks.map((m) => m.offset),
      [20, 75],
    )
  }
})
