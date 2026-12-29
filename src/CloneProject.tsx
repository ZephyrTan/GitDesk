import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Download, FolderOpen, LoaderCircle } from 'lucide-react'
import { Modal } from './Modal'
import { cloneName, validFolder } from './clone'
import './clone.css'

type Props = { added: (root: string) => void; close: () => void }
export function CloneProject({ added, close }: Props) {
  const [address, setAddress] = useState('')
  const [parent, setParent] = useState('')
  const [custom, setCustom] = useState<string>()
  const [error, setError] = useState('')
  const [phase, setPhase] = useState<'idle' | 'choosing' | 'running' | 'stopping'>('idle')
  const lock = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
  }, [])
  const busy = phase !== 'idle'
  const proposed = cloneName(address)
  const name = custom ?? proposed
  const invalid =
    address.trim() && !proposed
      ? '请粘贴 HTTPS 或 SSH 仓库地址，不要包含密码、令牌或查询参数。'
      : name && !validFolder(name)
        ? '请输入单个文件夹名，不能以点开头或包含路径分隔符。'
        : ''
  const destination = parent && name && !invalid ? parent.replace(/\/$/, '') + '/' + name : ''

  async function choose() {
    if (lock.current) return
    lock.current = true
    setPhase('choosing')
    setError('')
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        title: '选择存放新仓库的父目录',
        defaultPath: parent || undefined,
      })
      if (folder) setParent(folder)
    } catch {
      setError('无法打开目录选择器，请检查文件夹访问权限。')
    } finally {
      lock.current = false
      setPhase('idle')
    }
  }
  async function start() {
    if (lock.current || !proposed || !destination) return
    lock.current = true
    setError('')
    setPhase('running')
    try {
      const root = await invoke<string>('clone_project', { address: address.trim(), parent, name })
      added(root)
    } catch (e) {
      setError(typeof e === 'string' ? e : '无法完成克隆，请检查目标目录后重试。')
    } finally {
      lock.current = false
      setPhase('idle')
    }
  }
  async function stop() {
    if (phase !== 'running') return
    setPhase('stopping')
    try {
      await invoke('cancel_clone')
    } catch {
      if (lock.current) {
        setPhase('running')
        setError('无法停止克隆，请等待操作返回。')
      }
    }
  }
  const running = phase === 'running' || phase === 'stopping'
  return (
    <Modal
      title="克隆仓库"
      close={() => {
        if (!lock.current) close()
      }}
    >
      <article className="clone-body" aria-busy={busy}>
        <label className="git-field">
          仓库地址
          <input
            ref={field}
            disabled={busy}
            value={address}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.com/team/project.git 或 git@host:team/project.git"
            onChange={(e) => {
              setAddress(e.target.value)
              setError('')
              if (!e.target.value) setCustom(undefined)
            }}
          />
        </label>
        <div className="git-field">
          存放位置
          <button
            className="outline clone-parent"
            disabled={busy}
            onClick={choose}
            title={parent || '选择父目录'}
          >
            <FolderOpen size={16} />
            <bdi>{parent || '选择父目录'}</bdi>
            {parent && <span>更改</span>}
          </button>
        </div>
        <label className="git-field">
          项目文件夹名
          <input
            disabled={busy}
            value={name}
            spellCheck={false}
            placeholder="根据仓库地址自动填写，可修改"
            onChange={(e) => {
              setCustom(e.target.value)
              setError('')
            }}
          />
        </label>
        <div className="clone-target">
          <span>克隆到</span>
          <bdi>{destination || '选择父目录后，将在此处显示完整路径'}</bdi>
        </div>
        {(invalid || error) && (
          <div role="alert" className="clone-alert">
            {invalid || error}
          </div>
        )}
        <small>使用系统 Git 的现有认证。请选择可信仓库，克隆成功后自动加入「工作中」。</small>
      </article>
      <footer className="clone-actions">
        <span className="hint" role="status">
          {phase === 'choosing' ? (
            '等待选择目录…'
          ) : running ? (
            <>
              <LoaderCircle className="spin" size={15} />
              {phase === 'stopping' ? '正在停止…' : '正在克隆，请保持应用打开…'}
            </>
          ) : (
            '已有同名文件夹时不会覆盖'
          )}
        </span>
        {running ? (
          <button className="outline" onClick={stop} disabled={phase === 'stopping'}>
            停止克隆
          </button>
        ) : (
          <>
            <button className="outline" disabled={busy} onClick={close}>
              取消
            </button>
            <button className="primary" disabled={busy || !proposed || !destination} onClick={start}>
              <Download size={15} />
              开始克隆
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
