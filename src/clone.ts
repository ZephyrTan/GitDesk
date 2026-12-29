// Suggest a folder locally. The Rust command independently validates the transport and destination.
export function cloneName(address: string) {
  const raw = address.trim()
  if (!raw || /[\s\\?#]/.test(raw)) return ''
  let path: string
  if (/^(https|ssh):\/\//.test(raw)) {
    try {
      const url = new URL(raw)
      if (url.password || (url.protocol === 'https:' && url.username)) return ''
      path = url.pathname
    } catch {
      return ''
    }
  } else {
    const match = /^(?:[\w][\w.-]*@)?[\w][\w.-]*:([^:/].*)$/.exec(raw)
    if (!match || /^(file|http):/i.test(raw)) return ''
    path = match[1]
  }
  const last = path.replace(/\/+$/, '').split('/').pop() || ''
  try {
    return decodeURIComponent(last).replace(/\.git$/i, '')
  } catch {
    return ''
  }
}
export function validFolder(name: string) {
  return (
    !!name &&
    !name.startsWith('.') &&
    name.trim() === name &&
    !/[\x00-\x1f\x7f/\\:]/.test(name) &&
    new TextEncoder().encode(name).length <= 255
  )
}
