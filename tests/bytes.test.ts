import test from 'node:test'
import assert from 'node:assert/strict'
import { decodePage, guess, hexRows, unpack } from '../src/bytes.ts'

test('reads legacy Chinese and UTF-16 without changing the bytes', () => {
  const gb = Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4)
  const utf16 = Uint8Array.of(255, 254, 0x2d, 0x4e, 0x87, 0x65)
  const be = Uint8Array.of(254, 255, 0x4e, 0x2d, 0x65, 0x87)
  for (const raw of [gb, utf16, be]) {
    assert.equal(decodePage(raw, guess(raw, 8192), 0, 8192)?.replace(/^\uFEFF/, ''), '中文')
  }
  assert.equal(decodePage(gb, 'utf-8', 0, 8192), null)
  assert.equal(guess(unpack('AAI='), 8192), 'hex')
})
test('multibyte characters crossing UTF-8 and UTF-16 pages remain intact', () => {
  const src = new TextEncoder().encode('abc中🍜文')
  const all = [0, 4, 8].map((i) => decodePage(src.slice(i, i + 8), 'utf-8', i, 4)).join('')
  assert.equal(all, 'abc中🍜文')
  const pair = Uint8Array.of(0x41, 0, 0x3c, 0xd8, 0x5c, 0xdf, 0x42, 0)
  assert.equal(decodePage(pair, 'utf-16le', 0, 4), 'A🍜')
  assert.equal(decodePage(pair.slice(4), 'utf-16le', 4, 4), 'B')
})
test('hex view highlights byte changes at the correct offset and excludes lookahead', () => {
  const raw = Uint8Array.of(0, 0x41, 0x52, 255, 0x42)
  const row = hexRows(raw, Uint8Array.of(0, 0x41, 0x11), 8192, 4)[0]
  assert.deepEqual(row, {
    address: '00002000',
    groups: [
      { changed: false, text: '00 41 ' },
      { changed: true, text: '52 FF ' },
    ],
    chars: '·AR·',
  })
  assert.deepEqual(hexRows(new Uint8Array(), raw, 8192, 4), [])
})
