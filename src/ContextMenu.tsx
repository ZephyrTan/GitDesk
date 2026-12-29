import { present } from './ToastHost'
import { useLayoutEffect, useRef, type ReactNode, type MouseEvent, type KeyboardEvent } from 'react'

export type MenuPosition = { x: number; y: number; anchor: HTMLElement }
export function contextTrigger(show: (position: MenuPosition) => void) {
  const open = (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    e.preventDefault()
    const anchor = e.currentTarget,
      rect = anchor.getBoundingClientRect()
    const fromPointer = 'clientX' in e && !!(e.clientX || e.clientY)
    show({
      anchor,
      x: fromPointer ? e.clientX : rect.left + 25,
      y: fromPointer ? e.clientY : rect.bottom,
    })
  }
  return {
    'aria-haspopup': 'menu' as const,
    onContextMenu: open,
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) open(e)
    },
  }
}

export function ContextMenu({
  target,
  close,
  label,
  children,
}: {
  target: MenuPosition
  close: () => void
  label: string
  children: ReactNode
}) {
  const { x, y, anchor } = target
  const box = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const menu = box.current!
    const dismissDialog = present(menu)
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px'
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      dismissDialog()
      anchor.focus({ preventScroll: true })
    }
  }, [target])
  return (
    <dialog
      className="repo-menu"
      ref={box}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (idx + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length
        ]?.focus()
      }}
    >
      {children}
    </dialog>
  )
}
