// History is read in Git's strict ISO format (%cI / %aI). Preserve the
// original offset for inspection and never fabricate seconds for old records.
const clock = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?(Z|[+-]\d\d:\d\d)$/
const pad = (value: number) => String(value).padStart(2, '0')
export function originalTime(value?: string) {
  const match = value?.match(clock)
  if (!match) return value || '时间未知'
  return match[1] + ' ' + match[2] + ' UTC' + (match[3] === 'Z' ? '+00:00' : match[3])
}
export function localTime(value?: string) {
  if (!value || !clock.test(value)) return value || '时间未知'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    ' ' +
    [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(':')
  )
}
export function timeHint(value?: string) {
  const formatted = localTime(value)
  return value && clock.test(value) ? formatted + '（本机）\n原记录 ' + originalTime(value) : formatted
}
export function unixTime(seconds: number) {
  const date = new Date(seconds * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

export type Period = { start: number; end: number }
export const dayLabel = (date: Date) =>
  [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
export function recentDays(count: number, today = new Date()) {
  const first = new Date(today)
  first.setDate(first.getDate() - count + 1)
  return { start: dayLabel(first), end: dayLabel(today) }
}
// Use local calendar midnights. A day need not be 24 hours across DST.
export function dayPeriod(start: string, end: string): Period | undefined {
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= '1970-01-01' && s <= '9998-12-31'
  if (!valid(start) || !valid(end) || start > end) return
  const first = new Date(start + 'T00:00:00')
  const next = new Date(end + 'T00:00:00')
  if (dayLabel(first) !== start || dayLabel(next) !== end) return
  next.setDate(next.getDate() + 1)
  next.setHours(0, 0, 0, 0)
  return {
    start: Math.max(0, Math.floor(first.getTime() / 1000)),
    end: Math.floor(next.getTime() / 1000) - 1,
  }
}
export function periodDays(period: Period) {
  return { start: dayLabel(new Date(period.start * 1000)), end: dayLabel(new Date(period.end * 1000)) }
}
