import { notify } from './toast'
import { present } from './ToastHost'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { SlidersHorizontal, X } from 'lucide-react'
import type { CommitAi } from './model'
import './modelSettings.css'

type Props = {
  value?: CommitAi
  onSave: (value: CommitAi | undefined) => void
  disabled: boolean
}

export function ModelSettings({ value, onSave, disabled }: Props) {
  const [open, setOpen] = useState(false)
  const label = value?.enabled ? value.model : 'Codex'
  return (
    <>
      <button
        className="model-button"
        type="button"
        disabled={disabled}
        title={'配置提交与审阅模型 · ' + label}
        aria-label="配置提交与审阅模型"
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal size={14} />
        模型<span>{label}</span>
      </button>
      {open && <Editor value={value} onSave={onSave} close={() => setOpen(false)} />}
    </>
  )
}

function Editor({ value, onSave, close }: Omit<Props, 'disabled'> & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const key = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const [external, setExternal] = useState(value?.enabled ?? false)
  const [endpoint, setEndpoint] = useState(value?.endpoint ?? '')
  const [model, setModel] = useState(value?.model ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const local = endpoint.trim().startsWith('http://')
  useEffect(() => {
    const box = modal.current!
    const dismissDialog = present(box)
    return dismissDialog
  }, [])
  function dismiss() {
    if (!lock.current) close()
  }
  async function save() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const next = external
        ? await invoke<CommitAi>('git_ai_configure', {
            endpoint: endpoint.trim(),
            model: model.trim(),
            key: key.current?.value ?? '',
          })
        : value
          ? { ...value, enabled: false }
          : undefined
      if (modal.current?.open) {
        onSave(next)
        close()
      }
    } catch (e) {
      setError(String(e))
      notify('模型配置失败，请检查设置', 'error')
    } finally {
      if (key.current) key.current.value = ''
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={modal}
      className="model-editor"
      aria-label="提交与审阅模型"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        dismiss()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <header>
          <h2>提交与审阅模型</h2>
          <button type="button" className="icon" title="关闭模型设置" disabled={busy} onClick={dismiss}>
            <X size={17} />
          </button>
        </header>
        <article>
          <label className="git-field">
            服务
            <select
              disabled={busy}
              value={external ? 'external' : 'codex'}
              onChange={(e) => {
                setExternal(e.target.value === 'external')
                setError('')
              }}
            >
              <option value="external">第三方 · OpenAI 兼容</option>
              <option value="codex">Codex · 已有账号</option>
            </select>
          </label>
          {external ? (
            <>
              <label className="git-field">
                接口地址（Base URL）
                <input
                  type="url"
                  required
                  disabled={busy}
                  maxLength={1024}
                  autoComplete="off"
                  spellCheck={false}
                  value={endpoint}
                  onChange={(e) => {
                    setEndpoint(e.target.value)
                    if (key.current) key.current.value = ''
                  }}
                  placeholder="https://api.example.com/v1"
                />
                <small>也可填写完整的 /chat/completions 地址。请勿在地址中填写密钥。</small>
              </label>
              <label className="git-field">
                模型 ID
                <input
                  required
                  disabled={busy}
                  value={model}
                  maxLength={160}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="填写服务商提供的模型名称"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              {local ? (
                <small>HTTP 仅支持本机 127.0.0.1 或 [::1] 上的免密服务。</small>
              ) : (
                <label className="git-field">
                  API Key
                  <input
                    ref={key}
                    type="password"
                    disabled={busy}
                    maxLength={4096}
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={
                      value?.endpoint === endpoint ? '留空沿用当前接口的密钥' : '首次使用此地址时填写'
                    }
                  />
                  <small>仅存入 macOS 钥匙串。换地址后需单独配置。</small>
                </label>
              )}
              <small>保存时不联网。AI 审阅和生成提交说明前可核对内容与接收地址，服务商可能计费。</small>
            </>
          ) : (
            <small>使用本机已有的 Codex 账号与额度。用于 AI 审阅和生成提交说明。</small>
          )}
          {error && (
            <div className="git-error" role="alert">
              {error}
            </div>
          )}
        </article>
        <footer>
          <button type="button" className="outline" disabled={busy} onClick={dismiss}>
            取消
          </button>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? '正在保存…' : '保存设置'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
