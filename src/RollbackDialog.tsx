import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Undo2 } from 'lucide-react'
import { Modal } from './Modal'
import { BranchGuard } from './BranchPicker'
import { name, type Review } from './model'
import { notify } from './toast'
import type { Plan, Receipt } from './git'
import { failureOf } from './gitError'
import { rollbackRows, rollbackRequest, type RollbackScope } from './rollback'
import './rollback.css'

type Props = {
  repo: Review
  scope: RollbackScope
  saved: () => Promise<void>
  close: () => void
  refresh: () => void
  onApplied?: (paths: ReadonlySet<string>) => void
}
export function Rollback({ repo, scope, saved, close, refresh, onApplied }: Props) {
  const folder = 'folder' in scope
  const path = folder
    ? scope.folder
    : 'file' in scope
      ? scope.file
      : '已勾选的 ' + scope.paths.size + ' 个文件'
  const [head, setHead] = useState(false)
  const [limit, setLimit] = useState(120)
  const rows = useMemo(() => rollbackRows(repo, scope, head), [repo, scope, head])
  const [choices, setChoices] = useState(() => new Map<string, boolean>())
  const checked = (r: (typeof rows)[number]) => !r.disabled && (choices.get(r.file.path) ?? r.preselected)
  function switchMode(next: boolean) {
    if (head === next) return
    setHead(next)
    // Preserve exclusions but never carry consent to remove a file across modes.
    setChoices((prev) => new Map([...prev].filter(([, value]) => !value)))
    confirm('')
  }
  const selected = useMemo(() => rows.filter(checked), [rows, choices])
  const request = useMemo(() => rollbackRequest(repo, selected, head), [repo, selected, head])
  const [preview, setPreview] = useState<{ request: typeof request; plan?: Plan; error?: string }>()
  const [confirmation, confirm] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const queue = useRef(Promise.resolve())
  const plan = preview?.request === request ? preview.plan : undefined
  const error = preview?.request === request ? preview.error : ''
  const ready = !!plan && !plan.blocked && (!plan.protect || confirmation === plan.branch)
  const trash = selected.filter((r) => r.remove && r.file.mode).length
  useEffect(() => {
    if (!request.action.files.length) return
    let canceled = false
    const delay = setTimeout(() => {
      queue.current = queue.current.then(async () => {
        try {
          await saved()
          if (canceled) return
          const plan = await invoke<Plan>('git_preview', { request })
          if (!canceled) setPreview({ request, plan, error: plan.blocked })
        } catch (e) {
          if (!canceled) setPreview({ request, error: failureOf(e).message })
        }
      })
    }, 200)
    return () => {
      canceled = true
      clearTimeout(delay)
    }
  }, [request])
  async function execute() {
    if (!ready || lock.current || !plan) return
    lock.current = true
    setBusy(true)
    try {
      const result = await invoke<Receipt>('git_execute', { token: plan.token, confirmation })
      notify(result.message, 'success')
      onApplied?.(new Set(selected.map((r) => r.file.path)))
      close()
    } catch (e) {
      const error = failureOf(e).message
      setPreview({ request, error })
      notify(error, 'error')
    } finally {
      refresh()
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Modal
      title={folder ? '回滚文件夹改动' : 'paths' in scope ? '回滚所选文件' : '回滚文件改动'}
      close={() => {
        if (!lock.current) close()
      }}
    >
      <article className="rollback">
        <div className="rollback-target" title={repo.root}>
          {name(repo.root)} · {repo.branch} <span> / </span>
          <bdi>{path}</bdi>
        </div>
        <div className="rollback-modes">
          <button disabled={busy} aria-pressed={!head} onClick={() => switchMode(false)}>
            仅工作区
          </button>
          <button disabled={busy || !request.head} aria-pressed={head} onClick={() => switchMode(true)}>
            工作区和暂存区 → HEAD
          </button>
        </div>
        <p className="hint">
          {head ? '按当前提交还原，勾选项的暂存和未暂存改动都会丢失。' : '按暂存区版本还原，保留已有暂存。'}
          {folder && '包含目录内筛选隐藏的改动。'}
        </p>
        <div className="rollback-files" key={String(head)}>
          {!rows.length && <div className="project-empty">没有可回滚的本地改动</div>}
          {rows.slice(0, limit).map((row) => {
            const { file, remove, disabled, label } = row
            return (
              <label key={file.path} className={disabled ? 'unavailable' : ''}>
                <input
                  type="checkbox"
                  checked={checked(row)}
                  disabled={busy || !!disabled}
                  onChange={(e) => {
                    const value = e.currentTarget.checked
                    setChoices((prev) => new Map(prev).set(file.path, value))
                  }}
                />
                <bdi>{file.path}</bdi>
                <small className={(remove || row.partial) && !disabled ? 'remove-label' : ''}>
                  {row.partial && !disabled && '整文件回滚 · '}
                  {label}
                </small>
              </label>
            )
          })}
          {limit < rows.length && (
            <button className="more" onClick={() => setLimit(limit + 120)}>
              显示更多 · 剩余 {rows.length - limit} 项
            </button>
          )}
        </div>
        {!!selected.length && (
          <div className="warning">
            勾选文件的本地改动可能无法找回，请先暂停 AI 写入。
            {trash > 0 && <b>其中 {trash} 个文件将移到废纸篓。</b>}
          </div>
        )}
        {plan?.protect && <BranchGuard plan={plan} confirmation={confirmation} setConfirmation={confirm} />}
        {error && (
          <div className="warning" role="alert">
            {error} 请关闭后重新预览。
          </div>
        )}
      </article>
      <footer>
        <span className="hint" role="status">
          {busy
            ? '正在回滚…'
            : selected.length && !plan && !error
              ? '正在核对版本…'
              : '已选 ' + selected.length + ' / ' + rows.length + ' 个文件'}
        </span>
        <span className="grow" />
        <button className="outline" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary rollback-confirm" disabled={busy || !ready} onClick={execute}>
          <Undo2 size={15} />
          确认回滚
        </button>
      </footer>
    </Modal>
  )
}
