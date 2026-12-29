import { notify } from './toast'
import { present } from './ToastHost'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { Check, Copy, X } from 'lucide-react'
import { copyFeedback } from './clipboard'
import { feedbackText, sampleFeedback, type Feedback, type MergeContext } from './feedbackText'

type Selection = { current: number; total: number; resolved: number[] }
type Props = {
  context: MergeContext
  sample: boolean
  disabled?: boolean
  selection?: () => Selection
}

export function ConflictFeedback({ context, sample, disabled, selection }: Props) {
  const [open, setOpen] = useState<{ editor?: Selection }>()
  return (
    <>
      <button
        className={selection ? 'ai-trigger' : 'outline'}
        disabled={disabled}
        title="先预览，再复制给 AI，不会自动发送"
        onClick={() => setOpen({ editor: selection?.() })}
      >
        <Copy size={15} />
        复制冲突反馈
      </button>
      {open &&
        createPortal(
          <FeedbackDialog
            context={context}
            sample={sample}
            editor={open.editor}
            close={() => setOpen(undefined)}
          />,
          document.body,
        )}
    </>
  )
}

type DialogProps = Pick<Props, 'context' | 'sample'> & { editor?: Selection; close: () => void }
function FeedbackDialog({ context, sample, editor, close }: DialogProps) {
  const box = useRef<HTMLDialogElement>(null)
  const [currentOnly, setCurrentOnly] = useState(!!editor)
  const [data, setData] = useState<Feedback>()
  const [error, setError] = useState('')
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const { path, branch, head, source, original, push } = context
  const pending = editor ? editor.total - editor.resolved.length : 0
  const loading = !data && !error
  const text = data ? feedbackText(data, sample) : ''
  useEffect(() => {
    const dialog = box.current!
    const dismissDialog = present(dialog)
    return dismissDialog
  }, [])
  useEffect(() => {
    let active = true
    const scope =
      currentOnly && editor
        ? { kind: 'current', current: editor.current, total: editor.total }
        : { kind: 'pending', resolved: editor?.resolved ?? [], total: editor?.total }
    const load = sample
      ? Promise.resolve(sampleFeedback({ path, branch, head, source, original }))
      : invoke<Feedback>('git_conflict_feedback', {
          request: {
            path,
            branch,
            head,
            action: push ? { kind: 'pushMerge', route: push } : { kind: 'merge', source },
          },
          original,
          scope,
        })
    load
      .then((result) => {
        if (active) setData(result)
      })
      .catch((e) => {
        if (active) {
          setError(String(e))
          notify('生成冲突反馈失败，请查看提示', 'error')
        }
      })
    return () => {
      active = false
    }
  }, [path, branch, head, source, original, push, sample, currentOnly, editor])
  function select(current: boolean) {
    if (currentOnly === current || copying) return
    setCopied(false)
    setError('')
    setData(undefined)
    setCurrentOnly(current)
  }
  async function copy() {
    if (!text || copying) return
    setCopying(true)
    setError('')
    setCopied(false)
    try {
      await copyFeedback(text, '冲突反馈已复制，可以粘贴给 AI')
      setCopied(true)
    } catch {
      setError('复制失败，请手动选中预览文字，按 ⌘ C 复制。')
    } finally {
      setCopying(false)
    }
  }
  return (
    <dialog
      ref={box}
      className="ai-sheet feedback-sheet"
      aria-label="冲突反馈预览"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <Copy size={17} />
        <h2>冲突反馈预览</h2>
        <span className="grow" />
        {editor && (
          <div className="segments" role="group" aria-label="复制范围">
            <button aria-pressed={currentOnly} disabled={copying || loading} onClick={() => select(true)}>
              当前第 {editor.current + 1} 处
            </button>
            <button
              aria-pressed={!currentOnly}
              disabled={!pending || copying || loading}
              onClick={() => select(false)}
            >
              全部未解决 · {pending} 处
            </button>
          </div>
        )}
        <button className="icon" aria-label="关闭冲突反馈" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <article key={String(currentOnly)} aria-busy={loading}>
        {loading && <p role="status">正在核对合并版本和冲突片段…</p>}
        {data && (
          <>
            <p>
              {sample ? '示例 · ' : ''}
              {data.snippets} 处代码{data.summaries > 0 && ' · ' + data.summaries + ' 处仅有摘要'}
              。不含中栏草稿，请在复制前核对敏感内容。
            </p>
            {data.skipped > 0 && (
              <div className="git-error" role="status">
                已跳过 {data.skipped} 处敏感、过长或无法安全提取的内容。
              </div>
            )}
            {data.overflow > 0 && (
              <div className="git-error" role="status">
                超出 48 KiB，另有 {data.overflow} 处未包含。可进入三栏时，请逐处复制。
              </div>
            )}
            {text ? (
              <pre className="ai-diff" tabIndex={0}>
                {text}
              </pre>
            ) : (
              <p>没有可复制的内容，请在本机处理。</p>
            )}
          </>
        )}
      </article>
      {error && (
        <div role="alert" className="git-error">
          {error}
        </div>
      )}
      <footer>
        <span className="hint" role="status">
          {copied ? '已复制，可以粘贴给 AI 了。' : '仅复制到剪贴板，不自动发送给 AI。'}
        </span>
        <span className="grow" />
        <button className="outline" onClick={close}>
          {copied ? '完成' : '取消'}
        </button>
        <button className="primary" disabled={!text || copying} onClick={copy}>
          {copied ? <Check size={15} /> : <Copy size={15} />}
          {copying ? '复制中…' : copied ? '再次复制' : '复制给 AI'}
        </button>
      </footer>
    </dialog>
  )
}
