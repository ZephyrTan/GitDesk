import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feedbackText, sampleFeedback } from '../src/feedbackText.ts'

const example = sampleFeedback({
  path: '/local-only/path',
  branch: 'topic',
  head: 'internal-only',
  source: 'refs/heads/incoming',
  original: 'preview-only',
})
test('copy text describes merge direction, three versions and a non-writing answer', () => {
  const text = feedbackText(example, true)
  for (const marker of [
    '模拟示例',
    'incoming（来源） → topic（当前）',
    '不要改文件',
    '替换代码',
    '冲突 1',
    'src/orders/shipping.ts',
    '189',
    '199',
    '209',
    '【前文】',
    '【后文】',
  ])
    assert.ok(text.includes(marker), marker)
  assert.doesNotMatch(text, /local-only|internal-only|preview-only|<<<<<<<|>>>>>>>/)
})
test('empty feedback is not copyable, summaries and skipped blocks are explicit', () => {
  assert.equal(feedbackText({ ...example, text: '', snippets: 0, skipped: 1 }), '')
  const text = feedbackText({
    ...example,
    text: '文件  example.bin',
    summaries: 1,
    snippets: 0,
    skipped: 1,
    overflow: 2,
  })
  assert.match(text, /仅有摘要/)
  assert.match(text, /另有 3 处未提供/)
  assert.doesNotMatch(text, /替换代码|模拟示例/)
})
