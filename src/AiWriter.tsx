import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Sparkles, X } from 'lucide-react'
import type { Choice } from './git'
import type { CommitAi } from './model'

type Input = {
  model?: CommitAi
  token: string
  payload: string
  hidden: number
  excluded?: number
  shortened: boolean
}
type Props = {
  model?: CommitAi
  request: {
    path: string
    branch: string
    head: string
    action:
      | { kind: 'commit'; files: Choice[]; message: '' }
      | { kind: 'suggest'; file: string; index: number; source: string; original: string }
  }
  saved: () => Promise<void>
  close: () => void
  apply: (value: string, reason?: string) => void
  sample?: { payload: string; code: string; reason: string }
  hasEdit?: boolean
  existing: string
}
export function AiWriter({ request, model, saved, close, apply, existing, sample, hasEdit }: Props) {
  const conflict = request.action.kind === 'suggest'
  const title = conflict ? 'AI 解决当前冲突' : 'AI 生成提交说明'
  const modal = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState<Input>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState<{ code: string; reason?: string }>()
  const lock = useRef(false)
  useEffect(() => {
    let canceled = false
    const box = modal.current!
    box.showModal()
    saved()
      .then(() =>
        sample
          ? { payload: sample.payload, token: '', hidden: 0, shortened: false }
          : invoke<Input>('git_ai_preview', { request }),
      )
      .then((data) => {
        if (canceled) return
        const actual = (data as Input).model
        if (actual?.endpoint !== model?.endpoint || actual?.model !== model?.model) {
          throw new Error('模型配置尚未保存或已变化，请关闭后重新核对。')
        }
        setInput(data)
      })
      .catch((e) => {
        if (!canceled) setError(String(e))
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })
    return () => {
      canceled = true
      box.close()
    }
  }, [])
  async function send() {
    if (!input || loading || lock.current) return
    lock.current = true
    setError('')
    setLoading(true)
    try {
      const text = sample ? '' : await invoke<string>('git_ai_generate', { request, token: input.token })
      if (!modal.current?.open) return
      const result =
        sample ??
        (conflict
          ? (JSON.parse(text) as { code: string; reason: string })
          : { code: text, reason: undefined })
      if (conflict ? hasEdit : existing.trim()) setAnswer(result)
      else apply(result.code, result.reason)
    } catch (e) {
      setError(String(e))
    } finally {
      lock.current = false
      setLoading(false)
    }
  }
  return (
    <dialog
      className="ai-sheet"
      ref={modal}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <Sparkles size={17} />
        <h2>{answer ? (conflict ? '核对替换内容' : '核对提交说明') : title}</h2>
        <span className="grow" />
        <button className="icon" title="关闭生成窗口" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <article>
        {answer ? (
          <>
            <b>{sample ? '示例建议' : model ? model.model + ' 建议' : 'Codex 建议'}</b>
            <pre className="ai-diff">{answer.code}</pre>
            {answer.reason && <p>{answer.reason}</p>}
            <p>将替换下面的原稿，填入后可以编辑。</p>
            <pre className="ai-diff">{existing}</pre>
          </>
        ) : (
          <>
            <p>
              {sample
                ? '示例演练，使用预置建议，不会连接 Codex。'
                : conflict
                  ? '仅将下方相对路径、当前冲突双方、共同版本及前后最多各 4 行交给 Codex，使用当前账号额度。请确认没有敏感信息。'
                  : model
                    ? '仅将下方勾选文件的相对路径和脱敏变更行发送至此服务。请核对接收方和内容，服务商可能计费。'
                    : '仅发送下方勾选文件的相对路径和变更行至 Codex，使用当前账号额度。请确认没有敏感信息。'}
            </p>
            {model && (
              <div className="ai-destination">
                <b>{model.model}</b>
                <br />
                {model.endpoint}
              </div>
            )}
            {input && (
              <>
                {request.action.kind === 'commit' && (
                  <p>
                    将发送 {request.action.files.length - (input.excluded || 0)} 个文件的差异 · 已隐藏{' '}
                    {input.hidden} 处
                    {input.excluded ? ' · 已排除 ' + input.excluded + ' 个仅本机处理的文件' : ''}
                    {input.shortened ? ' · 较长差异已截短' : ''}
                  </p>
                )}
                <pre className="ai-diff">
                  {conflict
                    ? input.payload.split(/^(【(?:当前分支|来源分支|共同版本)】)$/gm).map((part, i) =>
                        i % 2 ? (
                          <b key={i} className="ai-section">
                            {part}
                          </b>
                        ) : (
                          part
                        ),
                      )
                    : input.payload.trim()}
                </pre>
              </>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="git-error">
            {error}
          </div>
        )}
      </article>
      <footer>
        <span role="status" className="hint">
          {loading
            ? input
              ? '正在生成，关闭后不再填入…'
              : '核对内容…'
            : conflict
              ? '建议只填入中栏，仍需你确认。'
              : '只填写草稿，不执行提交。'}
        </span>
        <span className="grow" />
        <button className="outline" onClick={close}>
          {loading && input ? '关闭' : '取消'}
        </button>
        <button
          className="primary"
          disabled={!input || loading}
          onClick={answer ? () => apply(answer.code, answer.reason) : send}
        >
          {answer ? (conflict ? '替换中栏内容' : '使用此说明') : sample ? '模拟生成' : '发送并生成'}
        </button>
      </footer>
    </dialog>
  )
}
