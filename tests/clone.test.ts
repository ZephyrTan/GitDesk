import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cloneName, validFolder } from '../src/clone.ts'
import { appendClone, splitProjects } from '../src/projects.ts'
import { initial } from '../src/model.ts'

test('infer project folder from HTTPS, SSH, nested path and custom port', () => {
  for (const url of [
    'https://example.org/team/app.git',
    'https://example.org/team/sub/app/',
    'ssh://git@example.org:2222/team/app.git',
    'git@host:group/app.git',
    'host:app',
  ])
    assert.equal(cloneName(url), 'app')
  assert.equal(cloneName(' https://host/org/%E9%A1%B9%E7%9B%AE.git '), '项目')
  for (const url of [
    'https://user:pass@host/r',
    'https://host/r?x=1',
    'file:///a',
    'local',
    'https://host',
    'http://host/demo',
    'ssh://git:password@host/repo',
  ])
    assert.equal(cloneName(url), '')
  for (const n of ['.git', '..', 'bad/dir', 'dir\\sub', 'name:other', ' a', '项目'.repeat(45)])
    assert.equal(validFolder(n), false)
  assert.ok(validFolder('工作区 1'))
})

test('first clone removes demo status and keeps preferences', () => {
  const { next, source } = appendClone({ ...initial(), marks: { test: '1' }, pinned: ['demo'] }, '/code/app')
  assert.deepEqual(next.sources, [source])
  assert.deepEqual(next.marks, {})
  assert.equal(next.pinned, undefined)
  assert.equal(source.base, '')
})
test('a new clone preserves pinned and parked siblings, resolves restored projects exactly once', () => {
  const memory = {
    ...initial(),
    sources: [
      { root: '/old/app', base: 'HEAD', node: 'v22' },
      { root: '/old/lib', base: '' },
    ],
    parked: { '/old/app': '/old/app' },
    pinned: ['/old/app'],
    marks: { k: 'v' },
  }
  const { next, source } = appendClone(memory, '/code/app')
  assert.deepEqual(next.sources, [...memory.sources, source])
  assert.equal(splitProjects(next.sources, next.parked).paused.length, 1)
  assert.equal(next.marks, memory.marks)
  assert.equal(next.pinned, memory.pinned)
  const again = appendClone(next, '/old/app')
  assert.equal(again.source, memory.sources[0])
  assert.equal(again.next.sources.length, 3)
  assert.equal(splitProjects(again.next.sources, again.next.parked).paused.length, 0)
})
