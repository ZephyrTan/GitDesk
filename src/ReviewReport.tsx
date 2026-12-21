import { notify } from './toast'
import { present } from './ToastHost'
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { Check, Copy, ChevronRight, FileCode2, LocateFixed, X } from 'lucide-react'
import { copyFeedback } from './clipboard'
import {
  locationLabel,
  reviewFeedback,
  reviewRows,
  risk,
  type Finding,
  type ReviewRow,
} from './reviewFeedback'
import type { Input } from './AiWriter'
import './reviewReport.css'

type Page = { first: number; target: number; lines: string[]; more: boolean }

function SourceView({
  token,
  index,
  item,
  close,
}: {
  token: string
  index: number
  item: ReviewRow
  close: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState<Page>()
  const [error, setError] = useState('')
  const [center, go] = useState<number>()
  useEffect(() => {
    const dialog = modal.current!
    const dismissDialog = present(dialog)
    return dismissDialog
  }, [])
  useEffect(() => {
    let active = true
    setPage(undefined)
    setError('')
    invoke<Page>('git_review_source', { token, index, center: center ?? null })
      .then((data) => {
        if (active) setPage(data)
      })
      .catch((e) => {
        if (active) {
          setError(String(e))
          notify('定位审阅代码失败，请查看提示', 'error')
        }
      })
    return () => {
      active = false
    }
  }, [token, index, center])
  useLayoutEffect(() => {
    const box = scroller.current
    if (!page || !box) return
    const row = box.querySelector<HTMLElement>('[data-line="' + (center ?? page.target) + '"]')
    if (row) box.scrollTop = row.offsetTop - Math.max(0, (box.clientHeight - row.offsetHeight) / 2)
  }, [page, center])
  return (
    <dialog
      ref={modal}
      className="ai-sheet review-source"
      aria-label="审阅代码定位"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <FileCode2 size={17} />
        <h2 title={item.path}>{item.path}</h2>
        <span className="grow" />
        <button className="icon" aria-label="关闭代码定位" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="source-summary">
        <strong>{locationLabel(item.line)}</strong>
        <span>{item.issue}</span>
      </div>
      {error ? (
        <div className="git-error" role="alert">
          {error}
        </div>
      ) : !page ? (
        <div className="git-empty" role="status">
          读取本地审阅快照…
        </div>
      ) : (
        <>
          <div
            key={page.first}
            ref={scroller}
            className="review-lines"
            tabIndex={0}
            role="region"
            aria-label="快照代码"
          >
            {page.lines.map((line, i) => {
              const n = page.first + i
              return (
                <div data-line={n} aria-current={n === page.target ? 'location' : undefined} key={n}>
                  <span>{n}</span>
                  <code>{line || ' '}</code>
                </div>
              )
            })}
          </div>
          <div className="source-nav">
            <button disabled={page.first <= 1} onClick={() => go(page.first - 1)}>
              向上查看更多
            </button>
            <button
              onClick={() => {
                if (center === undefined)
                  scroller.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' })
                else go(undefined)
              }}
            >
              <LocateFixed size={14} />
              回到问题行
            </button>
            <button disabled={!page.more} onClick={() => go(page.first + page.lines.length)}>
              向下查看更多
            </button>
          </div>
        </>
      )}
      <footer>
        <span className="hint">审阅时的快照 · 上下文仅在本机显示</span>
        <span className="grow" />
        <button className="primary" onClick={close}>
          返回报告
        </button>
      </footer>
    </dialog>
  )
}

export function ReviewReport({ findings, input }: { findings: Finding[]; input: Input }) {
  const rows = useMemo(() => reviewRows(findings, input.payload), [findings, input.payload])
  const [active, show] = useState<number>()
  const [copied, setCopied] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [fallback, setFallback] = useState('')
  const lock = useRef(false)
  useEffect(() => {
    if (copied === undefined) return
    const timer = setTimeout(() => setCopied(undefined), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  async function copy(index: number) {
    if (lock.current) return
    const text = reviewFeedback(index === -1 ? rows : [rows[index]])
    lock.current = true
    setBusy(true)
    setCopied(undefined)
    setFallback('')
    try {
      await copyFeedback(text, index === -1 ? '全部审阅反馈已复制' : '审阅反馈已复制')
      setCopied(index)
    } catch {
      setFallback(text)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function copyButton(i: number) {
    const label = i === -1 ? '复制全部反馈' : '复制'
    return (
      <button
        className="review-copy"
        disabled={busy}
        onClick={() => copy(i)}
        aria-label={i === -1 ? label : '复制第 ' + (i + 1) + ' 条反馈'}
        title="仅复制脱敏反馈，粘贴给 AI 后再处理"
      >
        {copied === i ? <Check size={14} /> : <Copy size={14} />}
        <span role="status">{copied === i ? '已复制' : label}</span>
      </button>
    )
  }
  return (
    <div className="review-report">
      <div className="report-heading">
        <strong>
          {rows.length ? '发现 ' + rows.length + ' 处需核对的问题' : '本次发送的差异中未发现明确问题'}
        </strong>
        <span title={input.model?.model}>{input.model?.model || 'Codex'}</span>
        {!!rows.length && copyButton(-1)}
      </div>
      <p>
        {!!rows.length && '点击问题定位代码。'}仅审阅已发送的变更行，未运行测试。
        {input.excluded ? '已跳过 ' + input.excluded + ' 个文件。' : ''}
        {input.hidden ? '已隐藏 ' + input.hidden + ' 处内容。' : ''}
        {input.shortened ? '较长差异已截短。' : ''}
      </p>
      {fallback && (
        <div className="review-fallback" role="alert">
          复制失败，请选中下方反馈后按 ⌘ C。
          <textarea
            readOnly
            autoFocus
            value={fallback}
            onFocus={(e) => e.target.select()}
            aria-label="待复制的审阅反馈"
          />
        </div>
      )}
      {rows.map((item, i) => (
        <section className="finding" key={i}>
          <div>
            <b className={item.severity}>{risk[item.severity]}</b>
            <strong title={item.path}>{item.path}</strong>
            <small>{locationLabel(item.line)}</small>
            {copyButton(i)}
          </div>
          {item.snippet && <pre className="ai-diff">{item.snippet}</pre>}
          <p>
            <button
              className="open-source"
              onClick={() => show(i)}
              title="查看审阅时的代码行"
              aria-label={'定位 ' + item.path + ' · ' + locationLabel(item.line)}
            >
              {item.issue}
              <ChevronRight size={15} />
            </button>
          </p>
          <p>
            <strong>建议　</strong>
            {item.fix}
          </p>
        </section>
      ))}
      <details>
        <summary>查看已发送的差异</summary>
        <pre className="ai-diff">{input.payload.trim()}</pre>
      </details>
      {active !== undefined &&
        createPortal(
          <SourceView token={input.token} index={active} item={rows[active]} close={() => show(undefined)} />,
          document.body,
        )}
    </div>
  )
}
