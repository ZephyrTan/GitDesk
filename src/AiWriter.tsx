import { notify } from './toast'
import { present } from './ToastHost'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Sparkles, ScanSearch, X } from 'lucide-react'
import type { Choice, PushRoute } from './git'
import type { CommitAi } from './model'

import { ReviewReport } from './ReviewReport'
import type { Finding } from './reviewFeedback'

export type Input = {
  model?: CommitAi
  token: string
  payload: string
  hidden: number
  excluded?: number
  conventional?: boolean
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
      | { kind: 'review'; files: Choice[] }
      | { kind: 'suggest'; push?: PushRoute; file: string; index: number; source: string; original: string }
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
  const reviewing = request.action.kind === 'review'
  const [report, setReport] = useState<Finding[]>()
  const title = reviewing ? 'AI 审阅' : conflict ? 'AI 解决当前冲突' : 'AI 生成提交说明'
  const modal = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState<Input>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState<{ code: string; reason?: string }>()
  const lock = useRef(false)
  useEffect(() => {
    let canceled = false
    const box = modal.current!
    const dismissDialog = present(box)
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
        if (!canceled) {
          setError(String(e))
          notify(title + '预览失败，请查看提示', 'error', 'ai')
        }
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })
    return () => {
      canceled = true
      dismissDialog()
    }
  }, [])
  function fill(code: string, reason?: string) {
    apply(code, reason)
    notify(
      (sample ? '示例 · ' : '') +
        (conflict ? '合并建议已填入中栏，请审阅' : '已填入 AI 提交说明，可继续编辑'),
      'success',
      'ai',
    )
  }
  async function send() {
    if (!input || loading || lock.current) return
    lock.current = true
    setError('')
    setLoading(true)
    try {
      const text = sample ? '' : await invoke<string>('git_ai_generate', { request, token: input.token })
      if (!modal.current?.open) return
      if (reviewing) {
        const parsed = JSON.parse(text) as { findings: Finding[] }
        if (!Array.isArray(parsed.findings)) throw Error('审阅结果无法读取，请重试。')
        setReport(parsed.findings)
        const count = parsed.findings.length
        notify(
          count ? 'AI 审阅完成，发现 ' + count + ' 个问题' : 'AI 审阅完成，未报告问题',
          count ? 'warning' : 'success',
          'ai',
        )
        return
      }
      const result =
        sample ??
        (conflict
          ? (JSON.parse(text) as { code: string; reason: string })
          : { code: text, reason: undefined })
      if (conflict ? hasEdit : existing.trim()) {
        setAnswer(result)
        notify('建议已生成，确认后再替换原内容', 'success', 'ai')
      } else fill(result.code, result.reason)
    } catch (e) {
      if (!modal.current?.open) return
      setError(String(e))
      notify(title + '失败，请查看提示', 'error', 'ai')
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
        {reviewing ? <ScanSearch size={17} /> : <Sparkles size={17} />}
        <h2>{answer ? (conflict ? '核对替换内容' : '核对提交说明') : title}</h2>
        <span className="grow" />
        <button className="icon" title={reviewing ? '关闭 AI 审阅' : '关闭生成窗口'} onClick={close}>
          <X size={17} />
        </button>
      </header>
      <article>
        {report && input ? (
          <ReviewReport findings={report} input={input} />
        ) : answer ? (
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
                {request.action.kind !== 'suggest' && (
                  <p>
                    将发送 {request.action.files.length - (input.excluded || 0)} 个文件的差异 · 已隐藏{' '}
                    {input.hidden} 处
                    {input.excluded ? ' · 已排除 ' + input.excluded + ' 个仅本机处理的文件' : ''}
                    {input.conventional ? ' · 已识别 Conventional Commits' : ''}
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
          {report
            ? '建议仅供核对，不会自动标记已审或修改文件。'
            : loading
              ? input
                ? reviewing
                  ? '正在审阅，关闭后将丢弃结果…'
                  : '正在生成，关闭后不再填入…'
                : '核对内容…'
              : reviewing
                ? '只审阅预览中的变更，不修改文件或提交。'
                : conflict
                  ? '建议只填入中栏，仍需你确认。'
                  : '只填写草稿，不执行提交。'}
        </span>
        <span className="grow" />
        {report ? (
          <button className="primary" onClick={close}>
            返回提交
          </button>
        ) : (
          <>
            <button className="outline" onClick={close}>
              {loading && input ? '关闭' : '取消'}
            </button>
            <button
              className="primary"
              disabled={!input || loading}
              onClick={answer ? () => fill(answer.code, answer.reason) : send}
            >
              {reviewing
                ? '发送并审阅'
                : answer
                  ? conflict
                    ? '替换中栏内容'
                    : '使用此说明'
                  : sample
                    ? '模拟生成'
                    : '发送并生成'}
            </button>
          </>
        )}
      </footer>
    </dialog>
  )
}
