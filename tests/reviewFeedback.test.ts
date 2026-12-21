import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewFeedback, reviewRows, type Finding } from '../src/reviewFeedback.ts'

const findings: Finding[] = [
  { file: 2, path: 'wrong', line: '+4', severity: 'high', issue: '有空值', fix: '先判断' },
  { file: 1, path: 'wrong', line: '-4', severity: 'medium', issue: '删除了校验', fix: '恢复校验' },
]
const payload =
  '\n文件 1  src/cart.ts\n-4 validate()\n+4 calculate()\n\n文件 2  [隐藏路径 2]\n+40 unrelated()\n+4 [已隐藏]\n'
test('feedback uses only the matching redacted preview row and keeps side and file identity', () => {
  const rows = reviewRows(findings, payload)
  assert.equal(rows[0].snippet, '+4 [已隐藏]')
  const one = reviewFeedback([rows[0]])
  assert.match(one, /隐藏路径 2.*拟提交版本.*第 4 行/)
  assert.ok(!/wrong|unrelated|calculate|validate|恢复校验|src\/cart/.test(one))
  const all = reviewFeedback(rows)
  assert.ok(
    all.includes('src/cart.ts · HEAD 原文 · 第 4 行') &&
      all.includes('validate()') &&
      all.includes('先判断') &&
      all.includes('恢复校验'),
  )
  assert.ok(!all.includes('calculate()') && !all.includes('unrelated()'))
  assert.equal(reviewFeedback([]), '')
})
test('missing rows do not substitute any path or source text from the model', () => {
  const one = reviewFeedback(reviewRows([findings[0]], ''))
  assert.ok(!one.includes('wrong') && !one.includes('变更行'))
})
