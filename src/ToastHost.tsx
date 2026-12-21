import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import { duration, enqueue, listen, type Toast } from './toast'
import './toast.css'

// A modal makes everything outside it inert. Move a stable portal target
// with the native dialog stack so timers and the current notices survive.
const layer = document.createElement('div')
layer.className = 'toast-stack'
const dialogs = new Set<HTMLDialogElement>()
export function present(dialog: HTMLDialogElement) {
  dialog.showModal()
  dialogs.add(dialog)
  dialog.append(layer)
  return () => {
    dialogs.delete(dialog)
    if (layer.parentElement === dialog) {
      const parent = Array.from(dialogs).at(-1) ?? document.body
      parent.append(layer)
    }
    dialog.close()
  }
}

const icons = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert }
function Card({ item, dismiss }: { item: Toast; dismiss: (id: number) => void }) {
  const { id, tone, text, count } = item
  const Icon = icons[tone]
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const card = ref.current!
    let remaining = duration[tone],
      start = 0
    let timer: number | undefined
    function pause() {
      if (timer === undefined) return
      window.clearTimeout(timer)
      timer = undefined
      remaining -= performance.now() - start
    }
    function resume() {
      if (timer !== undefined || document.hidden || card.matches(':hover, :focus-within')) return
      start = performance.now()
      timer = window.setTimeout(() => dismiss(id), remaining)
    }
    const visibility = () => (document.hidden ? pause() : resume())
    card.addEventListener('mouseenter', pause)
    card.addEventListener('mouseleave', resume)
    card.addEventListener('focusin', pause)
    card.addEventListener('focusout', resume)
    document.addEventListener('visibilitychange', visibility)
    resume()
    return () => {
      pause()
      card.removeEventListener('mouseenter', pause)
      card.removeEventListener('mouseleave', resume)
      card.removeEventListener('focusin', pause)
      card.removeEventListener('focusout', resume)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [id, count, tone, dismiss])
  return (
    <div className={'toast toast-' + tone} ref={ref}>
      <Icon size={19} aria-hidden="true" />
      <div role={tone === 'error' ? 'alert' : 'status'} aria-atomic="true">
        <span>{text}</span>
        {count > 1 && <b>×{count}</b>}
      </div>
      <button type="button" aria-label="关闭提示" onClick={() => dismiss(id)}>
        <X size={15} />
      </button>
    </div>
  )
}
export function ToastHost() {
  const [items, setItems] = useState<Toast[]>([])
  const sequence = useRef(0)
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((item) => item.id !== id)), [])
  useLayoutEffect(() => {
    if (!layer.isConnected) document.body.append(layer)
    const off = listen((notice) => {
      const id = ++sequence.current
      setItems((prev) => enqueue(prev, notice, id))
    })
    return () => {
      off()
      layer.remove()
    }
  }, [])
  return createPortal(
    items.map((item) => <Card item={item} dismiss={dismiss} key={item.id} />),
    layer,
  )
}
