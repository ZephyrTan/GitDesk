import { useState } from 'react'
import { Copy, GitPullRequest } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import type { Info, MrDraft } from './git'

export function MergeRequest({
  info,
  remote,
  setRemote,
  value,
  update,
  sample,
}: {
  info: Info
  remote: string
  setRemote: (n: string) => void
  value: MrDraft
  update: (d: Partial<MrDraft>) => void
  sample: boolean
}) {
  const prefix = 'refs/remotes/' + remote + '/'
  const targets = info.refs
    .filter((s) => s.startsWith(prefix))
    .map((s) => s.slice(prefix.length))
    .filter((s) => s !== info.branch)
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
        <label className="git-field">
          源分支
          <select aria-label="MR 远端和源分支" value={remote} onChange={(e) => setRemote(e.target.value)}>
            {info.remotes.map((n) => (
              <option key={n} value={n}>
                {n} / {info.branch}
              </option>
            ))}
          </select>
        </label>
        <label className="git-field">
          目标分支
          <input
            list="mr-targets"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="选择或输入远端分支名"
            value={value.target}
            onChange={(e) => update({ target: e.target.value })}
          />
          <datalist id="mr-targets">
            {targets.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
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
      <p>请先推送当前分支。预览会核对远端版本和已有 MR，确认后仅发起审批。未提交的文件不会上传。</p>
    </div>
  )
}
export function MrMessage({ text }: { text: string }) {
  const [state, setState] = useState('复制链接')
  const url = text.split(' ').at(-1) || ''
  if (!/^https:\/\/gitlab\.com\/[A-Za-z0-9_./-]+\/-\/merge_requests\/\d+$/.test(url))
    return <>{text}</>
  return (
    <div className="mr-message">
      <div>
        {text.slice(0, -url.length)}{' '}
        <button
          className="outline"
          onClick={async () => {
            try {
              await invoke('copy_notes', { text: url })
              setState('已复制')
            } catch {
              setState('请手动复制')
            }
          }}
        >
          <Copy size={13} />
          {state}
        </button>
      </div>
      <div>{url}</div>
    </div>
  )
}
