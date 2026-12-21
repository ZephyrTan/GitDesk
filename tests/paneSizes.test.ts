import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conflictWidths } from '../src/paneSizes.ts'

test('merge defaults leave extra room for the editor and clamp both outer columns on resize', () => {
  assert.deepEqual(conflictWidths(1260), { left: 400, right: 400, available: 990 })
  for (const width of [820, 930, 1260, 1720]) {
    for (const leftRatio of [0.1, 0.3, 0.6]) {
      for (const rightRatio of [0.1, 0.3, 0.6]) {
        const { left, right } = conflictWidths(width, leftRatio, rightRatio)
        assert.ok(Math.min(left, right) >= 184)
        assert.ok(width - left - right >= 270)
      }
    }
  }
})
