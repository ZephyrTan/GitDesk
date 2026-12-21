import { useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import { copyFeedback } from './clipboard'
import { cutNotice, gitErrorFeedback, issueText, locationOf, type Failure } from './gitError'

export function GitFailure({ error }: { error: Failure }) {
  const [state, setState] = useState<'复制错误' | '复制中' | '已复制' | '重试复制'>('复制错误')
  const [expanded, expand] = useState(false)
  const { issues, message, truncated } = error
  async function copy() {
    setState('复制中')
    try {
      await copyFeedback(gitErrorFeedback(error), '报错信息已复制，可以粘贴给 AI')
      setState('已复制')
    } catch {
      setState('重试复制')
    }
  }
  return (
    <div className="git-error git-failure" role="alert">
      <div className="failure-summary">
        <AlertTriangle size={16} />
        <span>{message}</span>
        <button
          className="outline"
          title="复制全部已解析的脱敏诊断，供你粘贴给 AI"
          disabled={state === '复制中'}
          onClick={copy}
        >
          {state === '已复制' ? <Check size={14} /> : <Copy size={14} />}
          {state}
        </button>
      </div>
      {issues.length > 0 && (
        <>
          <button className="failure-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            报错详情 · {issues.length} 条{truncated && '（已截断）'}
          </button>
          <ol className={'failure-list' + (expanded ? ' expanded' : '')} tabIndex={expanded ? 0 : undefined}>
            {(expanded ? issues : issues.slice(0, 1)).map((item, idx) => (
              <li key={idx}>
                <strong>{locationOf(item)}</strong>
                <span>{issueText(item)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {truncated && !issues.length && <span>{cutNotice}</span>}
    </div>
  )
}
