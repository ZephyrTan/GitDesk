import { invoke, isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useRef } from 'react'
import { clamp, conflictWidths, defaultSide, mergeMin, parkedBounds, resultMin } from './paneSizes'
import './sidebar.css'

const labels = {
  files: '文件栏宽度',
  operations: '操作栏宽度',
  scripts: '脚本列表宽度',
  dock: '项目工具高度',
  parked: '暂放区高度',
  diff: '左侧差异宽度',
  ours: '当前分支宽度',
  theirs: '来源分支宽度',
  gitWidth: 'Git 操作窗口宽度',
  gitHeight: 'Git 操作窗口高度',
  mergeWidth: '冲突窗口宽度',
  mergeHeight: '冲突窗口高度',
}
type Pane = keyof typeof labels
// Split columns use ratios. Other panes use logical pixels. Never persist
// a temporary clamp caused by a narrower window or a smaller display.
type Sizes = Partial<Record<Pane, number>>
let manual: Sizes = {}
let reportError: (message: string) => void
let saving = Promise.resolve()

export async function loadPaneSizes(report: (message: string) => void) {
  reportError = report
  try {
    manual = await invoke<Sizes>('load_layout')
  } catch {
    report('布局读取失败，已使用默认尺寸')
  }
}

export function savePaneSizes() {
  if (!isTauri()) return
  const panes = { ...manual }
  saving = saving
    .then(() => invoke<void>('save_layout', { panes }))
    .catch(() => reportError('布局未保存，请检查本机存储空间'))
}

export function ResizeHandle({ pane }: { pane: Pane }) {
  const handle = useRef<HTMLDivElement>(null)
  const topEdge = pane === 'dock' || pane === 'parked'
  const vertical = !topEdge && !pane.endsWith('Height')
  const dialog = pane.endsWith('Width') || pane.endsWith('Height')
  const reverse = topEdge || pane === 'theirs'
  const axis = vertical ? 'width' : 'height'
  useLayoutEffect(() => {
    const bar = handle.current!
    const box = bar.parentElement!
    const shell = pane === 'files' ? box.closest<HTMLElement>('.shell') : null
    const stack = pane === 'parked' ? box.parentElement : null
    const opposite = pane === 'ours' ? 'theirs' : pane === 'theirs' ? 'ours' : undefined
    const split = !!opposite || pane === 'diff'
    const sidebar = pane === 'files' || pane === 'operations'
    let start: { pos: number; size: number; id: number } | undefined
    let dragged = false
    let min = 0,
      max = 0,
      size = 0
    function sync() {
      if (!split) size = vertical ? box.offsetWidth : box.offsetHeight
      if (!size) return
      shell?.style.setProperty('--side', size + 'px')
      bar.setAttribute('aria-valuenow', String(size))
      bar.setAttribute('aria-valuetext', (manual[pane] === undefined ? '自动，' : '') + size + ' 像素')
    }
    function layout() {
      const w = box.clientWidth
      if (split && !w) return
      switch (pane) {
        case 'parked': {
          if (!stack) return
          const bounds = parkedBounds(stack.clientHeight)
          min = bounds.min
          max = bounds.max
          break
        }
        case 'files':
          min = 278
          max = Math.min(620, Math.floor(innerWidth * 0.45), innerWidth - 660)
          break
        case 'operations':
          min = 148
          max = 220
          break
        case 'dock':
          min = 184
          max = innerHeight - 330
          break
        case 'scripts':
          min = 175
          max = Math.floor(innerWidth * 0.55)
          break
        case 'gitWidth':
          min = 780
          max = innerWidth - 36
          break
        case 'gitHeight':
          min = 500
          max = innerHeight - 36
          break
        case 'mergeWidth':
          min = 900
          max = innerWidth - 26
          break
        case 'mergeHeight':
          min = 530
          max = innerHeight - 26
          break
        case 'diff':
          min = 200
          max = w - 220
          size = clamp(w * (manual.diff ?? 0.5), min, max)
          box.style.setProperty('--diff-left', size + 'px')
          break
        case 'ours':
        case 'theirs': {
          const { left, right, available } = conflictWidths(w, manual.ours, manual.theirs)
          min = mergeMin
          max = available - (pane === 'ours' ? right : left)
          size = pane === 'ours' ? left : right
          box.style.setProperty('--ours', left + 'px')
          box.style.setProperty('--theirs', right + 'px')
          break
        }
      }
      max = Math.max(min, max)
      if (sidebar) {
        box.style.setProperty('--pane-min', min + 'px')
        box.style.setProperty('--pane-max', max + 'px')
        box.classList.toggle('manual-width', manual[pane] !== undefined)
      }
      if (!split) {
        const value = manual[pane] ?? (stack ? stack.clientHeight / 2 : undefined)
        const pixels = value === undefined ? undefined : clamp(value, min, max)
        box.style[axis] = pixels === undefined ? '' : pixels + 'px'
        if (stack) box.classList.toggle('compact', pixels !== undefined && pixels < 120)
      }
      bar.setAttribute('aria-valuemin', String(min))
      bar.setAttribute('aria-valuemax', String(max))
      sync()
    }
    function change(next?: number) {
      if (next === undefined) delete manual[pane]
      else {
        const value = clamp(next, min, max)
        // A smaller window may have constrained both ratios. A drag should
        // keep the opposite edge where the user sees it, even in that case.
        if (opposite) {
          const w = box.clientWidth
          const other = w - resultMin - max
          if (Math.round((manual[opposite] ?? defaultSide) * w) !== other) manual[opposite] = other / w
        }
        manual[pane] = split ? value / box.clientWidth : value
      }
      layout()
    }
    const position = (e: PointerEvent) => (vertical ? e.clientX : e.clientY)
    function down(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return
      if (opposite) layout()
      start = { id: e.pointerId, pos: position(e), size }
      bar.setPointerCapture(e.pointerId)
    }
    function move(e: PointerEvent) {
      if (start?.id !== e.pointerId || e.buttons !== 1) return
      // Native dialogs stay centred, so both edges move by the same distance.
      dragged = true
      change(start.size + (position(e) - start.pos) * (reverse ? -1 : dialog ? 2 : 1))
    }
    function stop() {
      start = undefined
      if (dragged) savePaneSizes()
      dragged = false
    }
    function reset() {
      change()
      savePaneSizes()
    }
    function key(e: KeyboardEvent) {
      if (opposite) layout()
      const less = vertical ? 'ArrowLeft' : 'ArrowUp'
      const more = vertical ? 'ArrowRight' : 'ArrowDown'
      if (e.key === less || e.key === more)
        change(size + (e.key === less ? -1 : 1) * (reverse ? -1 : 1) * (e.shiftKey ? 32 : 8))
      else if (e.key === 'Enter') change()
      else if (e.key === 'Home') change(min)
      else if (e.key === 'End') change(max)
      else return
      savePaneSizes()
      e.preventDefault()
      e.stopPropagation()
    }
    layout()
    const observer = new ResizeObserver(split || stack ? layout : sync)
    observer.observe(stack ?? box)
    // Moving one divider changes the other divider's available range.
    if (opposite) box.querySelectorAll('.rc-side').forEach((side) => observer.observe(side))
    window.addEventListener('resize', layout)
    bar.addEventListener('pointerdown', down)
    bar.addEventListener('pointermove', move)
    bar.addEventListener('lostpointercapture', stop)
    bar.addEventListener('dblclick', reset)
    bar.addEventListener('keydown', key)
    return () => {
      stop()
      observer.disconnect()
      window.removeEventListener('resize', layout)
      bar.removeEventListener('pointerdown', down)
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('lostpointercapture', stop)
      bar.removeEventListener('dblclick', reset)
      bar.removeEventListener('keydown', key)
      if (!split) box.style[axis] = ''
      if (stack) box.classList.remove('compact')
    }
  }, [pane, vertical, reverse, axis, dialog])
  return (
    <div
      className={'resize-handle handle-' + pane}
      ref={handle}
      role="separator"
      aria-label={labels[pane]}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      tabIndex={0}
      title={'拖动调整' + labels[pane] + '，双击恢复自动。方向键微调，回车复位。'}
    />
  )
}
