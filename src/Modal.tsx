import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { present } from './ToastHost'

export function Modal({
  title,
  close,
  children,
  className,
}: {
  title: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = modal.current!
    const dismissDialog = present(d)
    d.querySelector('textarea')?.focus()
    return dismissDialog
  }, [])
  return (
    <dialog
      className={className}
      aria-label={title}
      ref={modal}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button title="关闭" className="icon" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  )
}
