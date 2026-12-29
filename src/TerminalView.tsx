import { useEffect, useEffectEvent, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

type Frame = { data: string; exit: string | null }
type Props = {
  id: number
  active: boolean
  isClosing: () => boolean
  onExit: (exit: string) => void
  onError: (reason: string) => void
}

export default function TerminalView({ id, active, isClosing, onExit, onError }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<Terminal>(null)
  const closing = useEffectEvent(isClosing)
  const report = useEffectEvent(onError)
  const finish = useEffectEvent(onExit)
  useEffect(() => {
    const box = host.current!
    const style = getComputedStyle(box)
    const token = (name: string) => style.getPropertyValue(name).trim()
    const palette = () => ({
      background: style.backgroundColor,
      foreground: style.color,
      cursor: token('--blue'),
      cursorAccent: style.backgroundColor,
      brightBlack: token('--muted'),
      blue: token('--blue'),
      selectionBackground: token('--terminal-selection') || '#c9dfff',
      selectionForeground: style.color,
      scrollbarSliderBackground: token('--scroll-thumb'),
      scrollbarSliderHoverBackground: token('--scroll-hover'),
      scrollbarSliderActiveBackground: token('--scroll-active'),
    })
    const term = new Terminal({
      fontFamily: 'Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.13,
      scrollback: 2500,
      minimumContrastRatio: 4.5,
      theme: palette(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(box)
    const theme = new MutationObserver(() => {
      term.options.theme = palette()
    })
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    view.current = term
    let closed = false
    let stopped = false
    let queue = Promise.resolve()
    let pending = 0
    const input = term.onData((data) => {
      if (closed || stopped) return
      if (pending + data.length > 16000) {
        report('本次输入过长，请分段粘贴。')
        return
      }
      pending += data.length
      queue = queue.then(async () => {
        try {
          if (!closed && !stopped) await invoke('terminal_write', { id, data })
        } catch (e) {
          if (!closed && !stopped) report(String(e))
        } finally {
          pending -= data.length
        }
      })
    })
    const resize = term.onResize(({ cols, rows }) => {
      if (closed || stopped) return
      invoke('terminal_resize', { id, cols, rows }).catch((e) => {
        if (!closed && !stopped) report(String(e))
      })
    })
    const fitVisible = () => {
      if (!closed && box.clientWidth && box.clientHeight) fit.fit()
    }
    const observer = new ResizeObserver(fitVisible)
    observer.observe(box)
    fitVisible()
    async function pump() {
      try {
        while (!closed) {
          const frame = await invoke<Frame>('terminal_read', { id })
          if (closed) return
          if (frame.data) {
            const bytes = Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0))
            await new Promise<void>((resolve) => term.write(bytes, resolve))
          }
          if (frame.exit) {
            stopped = true
            term.options.disableStdin = true
            term.writeln('\r\n\x1b[90m' + frame.exit + '\x1b[0m')
            finish(frame.exit)
            return
          }
        }
      } catch (e) {
        if (!closed && !closing()) {
          report(String(e))
          try {
            await invoke('terminal_close', { id })
            if (!closed) finish('连接中断')
          } catch {
            if (!closed) report('连接已断开，请手动关闭会话。')
          }
        }
      }
    }
    void pump()
    return () => {
      closed = true
      observer.disconnect()
      theme.disconnect()
      input.dispose()
      resize.dispose()
      term.dispose()
      view.current = null
    }
  }, [id])
  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => view.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [active])
  return <div className="terminal-host" hidden={!active} ref={host} />
}
