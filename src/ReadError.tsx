type Props = {
  message: string
  retry: () => void
  target: () => HTMLElement | null | undefined
}

export function ReadError({ message, retry, target }: Props) {
  return (
    <div className="read-error" role="alert">
      <span>{message}</span>
      <button
        className="outline"
        onClick={(e) => {
          // This button unmounts on retry. Move focus before starting the read
          // so a late response cannot take it back from the user's next task.
          target()?.focus({ preventScroll: e.detail !== 0 })
          retry()
        }}
      >
        重试
      </button>
    </div>
  )
}
