import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clamp, conflictWidths, parkedBounds } from '../src/paneSizes.ts'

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

test('parked height fits the project stack without overwriting the preferred height', () => {
  const preferred = 380
  const height = (space: number, px = space / 2) => {
    const { min, max } = parkedBounds(space)
    return clamp(px, min, max)
  }
  assert.equal(height(600), 300)
  assert.equal(height(600, preferred), 380)
  assert.equal(height(600, 800), 548)
  assert.equal(height(260, preferred), 208)
  assert.equal(height(124, preferred), 90)
  assert.equal(height(162), 90)
  assert.equal(height(162, preferred), 110)
  assert.equal(height(600, preferred), 380)
  for (let space = 34; space <= 900; space++) {
    const { min, max } = parkedBounds(space)
    assert.ok(0 <= min && min <= max && max <= space - 34)
  }
})
