import { useMemo, type RefObject } from 'react'
import { changeMarks, type Row } from './diff'
const names = { add: '新增', remove: '删除', edit: '修改' }

export function ChangeRail({ rows, area }: { rows: Row[]; area: RefObject<HTMLDivElement | null> }) {
  const { marks, total } = useMemo(() => changeMarks(rows), [rows])
  if (!marks.length) return null
  function jump(row: number) {
    const target = area.current?.children[row] as HTMLElement | undefined
    if (!target) return
    target.scrollIntoView({ block: 'center', inline: 'nearest' })
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      target.animate(
        [{ boxShadow: 'inset 0 0 0 2px #215edb' }, { boxShadow: 'inset 0 0 0 2px transparent' }],
        { duration: 1100 },
      )
  }
  return (
    <div className="change-rail" role="group" aria-label="变更定位">
      {marks.map(({ row, offset, length, kind }, i) => {
        const first = rows[row]
        const label =
          names[kind] + ' · ' + (first.right ? '右侧第 ' + first.right.n : '左侧第 ' + first.left?.n) + ' 行'
        return (
          <button
            key={row}
            title={label}
            aria-label={label}
            className={kind}
            tabIndex={i === 0 ? 0 : -1}
            style={{
              top: 'min(calc(100% - 5px), ' + (offset / total) * 100 + '%)',
              height: (length / total) * 100 + '%',
            }}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              const next =
                e.key === 'ArrowDown'
                  ? e.currentTarget.nextElementSibling
                  : e.currentTarget.previousElementSibling
              if (next instanceof HTMLButtonElement) next.focus()
            }}
            onClick={() => jump(row)}
          />
        )
      })}
    </div>
  )
}
