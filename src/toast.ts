export const duration = { success: 3000, info: 5000, warning: 5000, error: 8000 }
export type Tone = keyof typeof duration
export type Notice = { text: string; tone: Tone; group?: string }
export type Toast = Notice & { id: number; count: number }

const events = new EventTarget()
export function notify(text: string, tone: Tone = 'info', group?: string) {
  events.dispatchEvent(new CustomEvent<Notice>('notice', { detail: { text, tone, group } }))
}
export function listen(receive: (notice: Notice) => void) {
  const listener = (e: Event) => receive((e as CustomEvent<Notice>).detail)
  events.addEventListener('notice', listener)
  return () => events.removeEventListener('notice', listener)
}

// Keep the latest result and at most one earlier notice. Prefer an outstanding
// error over a previous routine acknowledgement when several actions finish.
export function enqueue(previous: Toast[], notice: Notice, id: number): Toast[] {
  const same = previous.find(
    (t) => t.text === notice.text && t.tone === notice.tone && t.group === notice.group,
  )
  if (same) return previous.map((t) => (t === same ? { ...t, count: t.count + 1 } : t))
  const others = notice.group ? previous.filter((t) => t.group !== notice.group) : previous
  const keep = others.find((t) => t.tone === 'error') ?? others[0]
  const next = { ...notice, count: 1, id }
  return keep ? [next, keep] : [next]
}

export function gitResult(action: string, receipt: string, pushError: string | null): Notice {
  if (pushError) return { text: '已提交到本地，推送未确认。请核对远端，勿重复提交', tone: 'error' }
  if (receipt.includes('未核实')) return { text: 'MR 已创建，源提交未核实，请检查', tone: 'warning' }
  return { text: action + '成功', tone: 'success' }
}
