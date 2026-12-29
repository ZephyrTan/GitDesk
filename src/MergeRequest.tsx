import { BranchCopy, BranchSelect } from './BranchPicker'
import { useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { notify } from './toast'
import { ChevronDown, Copy, ExternalLink, GitPullRequest } from 'lucide-react'
import { copyFeedback } from './clipboard'
import type { Info, MrDraft } from './git'

export function MergeRequest({
  info,
  remote,
  setRemote,
  editTarget,
  value,
  update,
  sample,
}: {
  info: Info
  remote: string
  setRemote: (n: string) => void
  editTarget: boolean
  value: MrDraft
  update: (d: Partial<MrDraft>) => void
  sample: boolean
}) {
  const prefix = 'refs/remotes/' + remote + '/'
  const targets = useMemo(
    () =>
      info.refs
        .filter((s) => s.startsWith(prefix))
        .map((s) => s.slice(prefix.length))
        .filter((s) => s !== info.branch && s !== 'HEAD')
        .map((n) => ({ label: n, value: n, remote: true })),
    [info, prefix],
  )
  const same = value.target.trim() === info.branch
  return (
    <div className="git-content mr-form">
      <div className="git-heading">
        <GitPullRequest size={17} />
        <h3>创建合并请求</h3>
        <span className="grow" />
        <small>{sample ? '示例项目' : 'gitlab.com'}</small>
      </div>
      <div className="mr-row">
        <div className="git-field">
          <div className="branch-field-title">
            <label htmlFor="mr-source">源分支</label>
            <BranchCopy name={info.branch} label="复制源分支名" />
          </div>
          <span className="branch-combo">
            <select
              id="mr-source"
              aria-label="MR 远端和源分支"
              value={remote}
              onChange={(e) => setRemote(e.target.value)}
            >
              {info.remotes.map((n) => (
                <option key={n} value={n}>
                  {n} / {info.branch}
                </option>
              ))}
            </select>
            <ChevronDown size={16} />
          </span>
        </div>
        <div className="git-field">
          <div className="branch-field-title">
            目标分支
            <BranchCopy name={value.target.trim()} label="复制目标分支名" />
          </div>
          <BranchSelect
            key={remote}
            label="MR 目标分支"
            placeholder="选择或输入远端分支名"
            autoOpen={editTarget}
            editable
            value={value.target}
            onChange={(target) => update({ target })}
            options={targets}
          />
        </div>
      </div>
      {same && <div className="warning">目标分支应与源分支不同。</div>}
      <label className="git-field">
        标题
        <input
          placeholder="简要说明本次合并的目的"
          maxLength={255}
          value={value.title}
          onChange={(e) => update({ title: e.target.value })}
        />
      </label>
      <label className="git-field">
        说明（可选）
        <textarea
          rows={3}
          maxLength={4000}
          placeholder="改动范围、验证结果和注意事项"
          value={value.description}
          onChange={(e) => update({ description: e.target.value })}
        />
      </label>
      <p>请先推送当前分支。预览会检查远端版本和已有 MR，未提交的文件不会上传。</p>
    </div>
  )
}
export function MrMessage({ text }: { text: string }) {
  const [state, setState] = useState('复制链接')
  const [opening, setOpening] = useState(false)
  const lock = useRef(false)
  const url = text.split(' ').at(-1) || ''
  if (
    !/^https:\/\/gitlab\.com\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/){2,}-\/merge_requests\/[1-9]\d*$/.test(
      url,
    )
  )
    return <>{text}</>
  async function open() {
    if (lock.current) return
    lock.current = true
    setOpening(true)
    try {
      await invoke('open_mr', { url })
      notify('MR 链接已交给默认浏览器', 'success', 'browser')
    } catch {
      notify('未能确认浏览器已打开，请检查浏览器或复制链接', 'error', 'browser')
    } finally {
      setOpening(false)
      lock.current = false
    }
  }
  return (
    <div className="mr-message">
      <div className="mr-actions">
        <span>{text.slice(0, -url.length).trim()}</span>
        <button
          className="outline"
          onClick={async () => {
            try {
              await copyFeedback(url, 'MR 链接已复制')
              setState('已复制')
            } catch {
              setState('请手动复制')
            }
          }}
        >
          <Copy size={13} />
          {state}
        </button>
        <button
          type="button"
          className="outline"
          title="在默认浏览器中打开 MR"
          disabled={opening}
          onClick={open}
        >
          <ExternalLink size={13} />
          {opening ? '正在打开…' : '浏览器打开'}
        </button>
      </div>
      <div>{url}</div>
    </div>
  )
}
