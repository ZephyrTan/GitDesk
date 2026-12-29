import { useEffect, useRef, useState } from 'react'

// One read at a time per inspector. Rapid arrow navigation replaces queued work;
// a response for an older file can never populate the new selection.
export function useLocalRead<T>(
  identity: string,
  read: () => Promise<T>,
  delay: number | 'navigation' = 'navigation',
) {
  const [version, bump] = useState(0)
  const [result, set] = useState<{ key: string; data?: T; error?: string }>()
  const queue = useRef(Promise.resolve())
  const previous = useRef(-Infinity)
  const key = identity + '#' + version
  useEffect(() => {
    if (!identity) return
    let disposed = false
    function enqueue() {
      queue.current = queue.current.then(async () => {
        if (disposed) return
        try {
          const data = await read()
          if (!disposed) set({ key, data })
        } catch (e) {
          if (!disposed) set({ key, error: String(e) || '读取失败，请重试。' })
        }
      })
    }
    // A single click and its first preview start immediately. Coalesce
    // repeated selection changes, including edits to an active filter.
    const now = performance.now()
    const wait = delay === 'navigation' ? (now - previous.current < 90 ? 70 : 0) : delay
    previous.current = now
    let timer: number | undefined
    if (wait) timer = window.setTimeout(enqueue, wait)
    else enqueue()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [key, delay])
  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    error: current?.error,
    pending: !!identity && !current,
    retry: () => bump((n) => n + 1),
  }
}
