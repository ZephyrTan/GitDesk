import type { changeMarks, Row } from './diff'
const names = { add: '新增', remove: '删除', edit: '修改' }

export function ChangeRail({
  rows,
  data,
  jump,
}: {
  rows: Row[]
  data: ReturnType<typeof changeMarks>
  jump: (index: number) => void
}) {
  const { marks, total } = data
  if (!marks.length) return null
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
            onClick={() => jump(i)}
          />
        )
      })}
    </div>
  )
}
