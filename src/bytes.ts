export function unpack(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
}
export function guess(bytes: Uint8Array, step: number) {
  if (!bytes.length) return ''
  if (bytes[0] === 255 && bytes[1] === 254) return 'utf-16le'
  if (bytes[0] === 254 && bytes[1] === 255) return 'utf-16be'
  if (bytes.some((n) => n < 32 && ![9, 10, 13].includes(n))) return 'hex'
  for (const label of ['utf-8', 'gb18030']) {
    try {
      new TextDecoder(label, { fatal: true }).decode(bytes.subarray(0, step), { stream: bytes.length > step })
      return label
    } catch {
      /* Try the next encoding. */
    }
  }
  return 'hex'
}

// Finish a character that starts on this page using up to four bytes of lookahead.
export function decodePage(bytes: Uint8Array, encoding: string, offset: number, step: number) {
  if (!bytes.length) return ''
  let skip = 0
  if (offset && encoding === 'utf-8') {
    while (skip < 3 && (bytes[skip] & 192) === 128) skip++
  } else if (offset && encoding.startsWith('utf-16')) {
    const high = bytes[encoding === 'utf-16le' ? 1 : 0]
    if (high >= 220 && high <= 223) skip = 2
  }
  const end = Math.min(bytes.length, step)
  for (let extra = 0; end + extra <= bytes.length && extra < 4; extra++) {
    try {
      return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(skip, end + extra),
      )
    } catch {
      /* An incomplete character may need additional bytes. */
    }
  }
  return null
}
const digits = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, '0').toUpperCase())
export function hexRows(bytes: Uint8Array, other: Uint8Array, offset: number, step: number) {
  const rows = []
  const end = Math.min(step, bytes.length)
  for (let i = 0; i < end; i += 8) {
    const row = bytes.subarray(i, Math.min(i + 8, end))
    const groups: { changed: boolean; text: string }[] = []
    let chars = ''
    row.forEach((n, k) => {
      const changed = n !== other[i + k]
      if (groups.at(-1)?.changed !== changed) groups.push({ changed, text: '' })
      groups[groups.length - 1].text += digits[n] + ' '
      chars += n >= 32 && n <= 126 ? String.fromCharCode(n) : '·'
    })
    rows.push({ address: (offset + i).toString(16).padStart(8, '0').toUpperCase(), groups, chars })
  }
  return rows
}
