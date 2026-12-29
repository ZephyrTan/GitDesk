import { useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, X } from 'lucide-react'
import { dayPeriod, periodDays, recentDays, type Period } from './commitTime'

type Props = { period?: Period; change: (next?: Period) => void }
export function HistoryDates({ period, change }: Props) {
  const [open, show] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const values = period && periodDays(period)
  const summary = values && (values.start === values.end ? values.start : values.start + ' 至 ' + values.end)
  const sameYear =
    values && values.start.slice(0, 4) === values.end.slice(0, 4) && values.start !== values.end
  useLayoutEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) show(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])
  function close() {
    show(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function apply(next?: Period) {
    change(next)
    close()
  }
  return (
    <div
      className="history-dates"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        className="period-toggle"
        title={summary || '按提交日期筛选所有历史'}
        aria-label="筛选提交日期"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-active={!!period}
        ref={trigger}
        onClick={() => show(!open)}
      >
        <CalendarDays size={15} />
        <span>{summary || '日期'}</span>
        {sameYear && (
          <span className="short-period">
            {values.start.slice(5)} – {values.end.slice(5)}
          </span>
        )}
      </button>
      {period && (
        <button className="clear-period" title="清除日期筛选" onClick={() => apply()}>
          <X size={13} />
        </button>
      )}
      {open && <DateEditor period={period} change={apply} close={close} />}
    </div>
  )
}
function DateEditor({ period, change, close }: Props & { close: () => void }) {
  const [days, set] = useState(() => (period ? periodDays(period) : recentDays(7)))
  const next = dayPeriod(days.start, days.end)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('.period-options button')?.focus({ preventScroll: true })
  }, [])
  return (
    <div ref={box} className="period-menu" role="dialog" aria-label="按提交时间筛选">
      <strong>提交日期</strong>
      <p>按本机时间筛选所选范围的所有提交，含首尾两天。</p>
      <div className="period-options">
        {(
          [
            ['今天', 1],
            ['近 7 天', 7],
            ['近 30 天', 30],
            ['近 90 天', 90],
          ] as const
        ).map(([label, n]) => {
          const range = recentDays(n)
          return (
            <button
              key={n}
              aria-pressed={range.start === days.start && range.end === days.end}
              onClick={() => set(range)}
            >
              {label}
            </button>
          )
        })}
      </div>
      <div className="period-inputs">
        {(['start', 'end'] as const).map((key) => (
          <label key={key}>
            {key === 'start' ? '开始日期' : '结束日期'}
            <input
              type="date"
              min="1970-01-01"
              max="9998-12-31"
              value={days[key]}
              onChange={(e) => set({ ...days, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      {!next && (
        <p role="alert">
          {days.start && days.end && days.start > days.end
            ? '结束日期不能早于开始日期'
            : '请填写有效的开始和结束日期'}
        </p>
      )}
      <div className="period-actions">
        <button onClick={() => change()}>不限日期</button>
        <span className="grow" />
        <button data-panel-back onClick={close}>
          取消
        </button>
        <button className="primary" disabled={!next} onClick={() => change(next)}>
          应用
        </button>
      </div>
    </div>
  )
}
