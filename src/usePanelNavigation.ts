import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { activeDialog } from './ToastHost'

type Navigation = {
  search?: RefObject<HTMLInputElement | null>
  reveal?: () => void
  move?: (delta: number) => void
}

// Title clicks and retries can put focus on the dialog or the document.
// Only the visible view of the top modal may use a shortcut. Preserve native
// arrow handling on inputs, date pickers, diff lines and other controls.
export function usePanelNavigation(
  scope: RefObject<HTMLElement | null>,
  { search, reveal, move }: Navigation,
) {
  const frame = useRef<number | undefined>(undefined)
  const dispatch = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return
    const mod = e.ctrlKey || e.metaKey
    const find = mod && e.key.toLowerCase() === 'f' && search?.current
    const step = !mod && move && (e.key === 'ArrowUp' || e.key === 'ArrowDown')
    if (!find && !step) return
    const view = scope.current
    if (!view || view.closest('[inert]') || !view.getClientRects().length) return
    const panel = activeDialog(view)
    if (!panel) return
    if (find) {
      e.preventDefault()
      const focus = () => {
        if (activeDialog(find) !== panel || !find.getClientRects().length || find.matches(':disabled')) return
        find.focus({ preventScroll: true })
        find.select()
      }
      if (reveal && !find.getClientRects().length) {
        reveal()
        if (frame.current !== undefined) cancelAnimationFrame(frame.current)
        frame.current = requestAnimationFrame(focus)
      } else focus()
    } else if (
      move &&
      (e.target === document.body || e.target === panel) &&
      !panel.querySelector('[role=dialog]')
    ) {
      e.preventDefault()
      move(e.key === 'ArrowDown' ? 1 : -1)
    }
  })
  useEffect(() => {
    const key = (event: KeyboardEvent) => dispatch(event)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    }
  }, [])
}
