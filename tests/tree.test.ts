import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileTree, reveal, unfolded, rowWindow, type Folder } from '../src/tree.ts'
import { candidates, bulkEligible, folderSelection, selectedFiles } from '../src/git.ts'
import { items } from '../src/model.ts'
import { demo } from '../src/demo.ts'

function changes(paths: string[]) {
  const repo = demo(0).reviews[0]
  repo.files = paths.map((path) => ({ ...repo.files[0], path, version: path }))
  return candidates(items([repo], {}), repo.root, [])
}
test('folders preserve path boundaries, exact case, first occurrence order and file/directory replacements', () => {
  const list = ['a/file', 'a2/file', 'root', 'a/b/c', 'a', 'A/file', '__proto__/x']
  const tree = fileTree(
    list,
    (x) => x,
    () => true,
  )
  assert.deepEqual(tree.files, ['a/file', 'a/b/c', 'a2/file', 'root', 'a', 'A/file', '__proto__/x'])
  const folded = new Set(['a', 'a/b', 'a2'])
  assert.deepEqual(
    unfolded(tree, folded).map((x) => x.path),
    ['a', 'a2', 'root', 'a', 'A', 'A/file', '__proto__', '__proto__/x'],
  )
  assert.deepEqual([...reveal(folded, 'a/b/c')], ['a2'])
  assert.equal(reveal(folded, 'root'), folded)
  assert.equal(unfolded(tree, new Set()).length, 12)
})
test('selecting a folded folder includes unrendered descendants, but not locked files, siblings or stale ids', () => {
  const list = changes([...Array.from({ length: 220 }, (_, i) => 'src/a/f' + i), 'src/b/x', 'src2/x', 'root'])
  list[0].hasNote = true
  list[1].reason = '冲突'
  const tree = fileTree(list, (f) => f.item.file.path, bulkEligible)
  const dir = (p: string) => tree.rows.find((r) => r.kind === 'folder' && r.path === p) as Folder
  const choice = (selected: Set<string>, p: string) => folderSelection(tree.files, selected)(dir(p))
  const selected = choice(new Set(), 'src/a').toggle()
  assert.equal(selected.size, 218)
  assert.ok(!selected.has(list[0].id) && !selected.has(list[1].id))
  assert.equal(choice(selected, 'src').mixed, true)
  const sibling = choice(selected, 'src/b').toggle()
  assert.equal(sibling.size, 219)
  assert.ok(!sibling.has(list[221].id))
  const one = choice(sibling, 'src/a').toggle()
  assert.equal(one.size, 1)
  assert.equal(selectedFiles(list, one)[0].path, 'src/b/x')
  assert.equal(
    selectedFiles(
      list.map((x) => ({ ...x, id: x.id + 'v2' })),
      one,
    ).length,
    0,
  )
})
test('individual file toggles produce a mixed parent and can restore full selection', () => {
  const list = changes(['app/x.ts', 'app/sub/y.ts', 'app/sub/z.ts', 'doc.txt'])
  const tree = fileTree(list, (f) => f.item.file.path, bulkEligible)
  const group = tree.rows[0] as Folder
  const get = (s: Set<string>) => folderSelection(tree.files, s)(group)
  const chosen = get(new Set()).toggle()
  assert.equal(chosen.size, 3)
  assert.equal(get(chosen).checked, true)
  chosen.delete(list[1].id)
  assert.equal(get(chosen).mixed, true)
  const full = get(chosen).toggle()
  assert.equal(get(full).total, 3)
  assert.equal(get(full).toggle().size, 0)
  assert.ok(list.every((f) => !f.item.approved))
})
test('file tree keeps the viewport bounded when revealing the last of 10,000 files', () => {
  for (const y of [0, 100, 50000, 150000, 299490]) {
    const { start, end } = rowWindow(10000, -y, 510, 30, 120)
    assert.ok(start * 30 <= y && end * 30 >= y + 510)
    assert.ok(end - start <= 120)
  }
  assert.deepEqual(rowWindow(2, 800, 510, 30, 120), { start: 0, end: 2 })
})
