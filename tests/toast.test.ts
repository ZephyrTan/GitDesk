import { test } from 'node:test'
import assert from 'node:assert/strict'
import { duration, enqueue, gitResult, listen, notify, type Toast } from '../src/toast.ts'

test('notices share one listener, release subscriptions and merge repeats', () => {
  let items: Toast[] = []
  let id = 0
  const stop = listen((n) => {
    items = enqueue(items, n, ++id)
  })
  notify('检查', 'warning')
  notify('检查', 'warning')
  stop()
  notify('已完成', 'success')
  assert.equal(items.length, 1)
  assert.equal(items[0].count, 2)
  assert.equal(items[0].id, 1)
  assert.deepEqual(duration, { success: 3000, info: 5000, warning: 5000, error: 8000 })
})
test('keep errors in a bounded stack and replace a script start on exit', () => {
  const start = enqueue([], { text: '已启动', tone: 'success', group: 'session-1' }, 1)
  const failed = enqueue(start, { text: '退出 1', tone: 'error', group: 'session-1' }, 2)
  assert.deepEqual(
    failed.map((t) => t.id),
    [2],
  )
  const next = enqueue(failed, { text: '已复制', tone: 'success' }, 3)
  const latest = enqueue(next, { text: '已保存', tone: 'success' }, 4)
  assert.deepEqual(
    latest.map((t) => t.id),
    [4, 2],
  )
  const other = enqueue(failed, { text: '退出 1', tone: 'error', group: 'session-2' }, 5)
  assert.equal(other.length, 2)
})
test('partial receipts never announce complete success or expose a URL', () => {
  const partial = gitResult('提交并推送', '本地提交', '拒绝')
  assert.equal(partial.tone, 'error')
  assert.match(partial.text, /已提交到本地.*勿重复提交/)
  const mr = gitResult('创建 MR', 'MR 已创建，源提交未核实，请立即检查。 https://example.invalid', null)
  assert.equal(mr.tone, 'warning')
  assert.doesNotMatch(mr.text, /https/)
  assert.deepEqual(gitResult('推送', '已核对', null), { text: '推送成功', tone: 'success' })
})
