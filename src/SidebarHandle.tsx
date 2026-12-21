import { useLayoutEffect, useRef } from 'react'
import './sidebar.css'

type Pane = 'files' | 'operations'
// Keep manual widths for this window, including when the Git panel reopens.
const manual: Partial<Record<Pane, number>> = {}

export function SidebarHandle({ pane }: { pane: Pane }) {
  const handle = useRef<HTMLDivElement>(null)
  const review = pane === 'files'
  const label = review ? '文件栏宽度' : '操作栏宽度'
  useLayoutEffect(() => {
    const bar = handle.current!
    const side = bar.parentElement!
    const shell = review ? side.closest<HTMLElement>('.shell') : null
    const min = review ? 278 : 148
    let max = min
    let start: { x: number; width: number; id: number } | undefined
    const sync = () => {
      const width = side.offsetWidth
      if (!width) return
      shell?.style.setProperty('--side', width + 'px')
      bar.setAttribute('aria-valuenow', String(width))
      bar.setAttribute('aria-valuetext', (manual[pane] === undefined ? '自动，' : '') + width + ' 像素')
    }
    function applyWidth() {
      side.classList.toggle('manual-width', manual[pane] !== undefined)
      side.style.width = manual[pane] === undefined ? '' : manual[pane] + 'px'
    }
    function layout() {
      max = review ? Math.max(min, Math.min(620, Math.floor(innerWidth * 0.45), innerWidth - 660)) : 220
      bar.setAttribute('aria-valuemin', String(min))
      bar.setAttribute('aria-valuemax', String(max))
      side.style.setProperty('--pane-min', min + 'px')
      side.style.setProperty('--pane-max', max + 'px')
      applyWidth()
    }
    function change(width?: number) {
      if (width === undefined) delete manual[pane]
      else manual[pane] = Math.max(min, Math.min(max, Math.round(width)))
      applyWidth()
      sync()
    }
    function down(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return
      start = { id: e.pointerId, x: e.clientX, width: side.offsetWidth }
      bar.setPointerCapture(e.pointerId)
    }
    function move(e: PointerEvent) {
      if (start?.id === e.pointerId && e.buttons === 1) change(start.width + e.clientX - start.x)
    }
    function stop() {
      start = undefined
    }
    function reset() {
      change()
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
        change(side.offsetWidth + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 32 : 8))
      else if (e.key === 'Enter') reset()
      else if (e.key === 'Home') change(min)
      else if (e.key === 'End') change(max)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    layout()
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(side)
    window.addEventListener('resize', layout)
    bar.addEventListener('pointerdown', down)
    bar.addEventListener('pointermove', move)
    bar.addEventListener('lostpointercapture', stop)
    bar.addEventListener('dblclick', reset)
    bar.addEventListener('keydown', key)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', layout)
      bar.removeEventListener('pointerdown', down)
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('lostpointercapture', stop)
      bar.removeEventListener('dblclick', reset)
      bar.removeEventListener('keydown', key)
    }
  }, [pane, review])
  return (
    <div
      className="sidebar-handle"
      ref={handle}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={0}
      title="拖动调整宽度，双击恢复自动。键盘可用左右键调整，回车恢复自动。"
    />
  )
}
