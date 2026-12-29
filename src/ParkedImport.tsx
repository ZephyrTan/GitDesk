import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { ChevronRight, FolderGit2, FolderTree } from 'lucide-react'
import { Modal } from './Modal'
import { configuredRoots, type Discovery } from './projects'
import type { Memory } from './model'

type Props = { memory: Memory; apply: (report: Discovery) => void; close: () => void }
export function ParkedImport({ memory, apply, close }: Props) {
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const busy = useRef(false)
  const canceled = useRef(false)
  async function choose(children: boolean) {
    if (busy.current) return
    busy.current = true
    setError('')
    setStatus('等待选择目录…')
    try {
      const result = await open({
        directory: true,
        multiple: !children,
        title: children ? '选择父目录，仅导入直属 Git 仓库' : '选择 Git 仓库根目录（可多选）',
      })
      const paths = typeof result === 'string' ? [result] : result
      if (!paths?.length || canceled.current) return
      setStatus('正在识别仓库并跳过重复项目…')
      const existing = [...configuredRoots(memory)]
      const report = await invoke<Discovery>('discover_projects', { paths, children, existing })
      if (!canceled.current) apply(report)
    } catch (e) {
      if (!canceled.current) setError(typeof e === 'string' ? e : '无法识别仓库，请检查目录权限后重试。')
    } finally {
      busy.current = false
      if (!canceled.current) setStatus('')
    }
  }
  return (
    <Modal
      title="批量导入到暂放"
      close={() => {
        canceled.current = true
        close()
      }}
    >
      <article className="import-choices">
        <button disabled={!!status} onClick={() => void choose(false)} aria-label="多选仓库">
          <FolderGit2 size={20} />
          <span>
            <strong>多选仓库</strong>
            <small>按住 ⌘ 选择多个仓库根目录</small>
          </span>
          <ChevronRight size={15} />
        </button>
        <button disabled={!!status} onClick={() => void choose(true)} aria-label="选择父目录">
          <FolderTree size={20} />
          <span>
            <strong>选择父目录</strong>
            <small>只导入下一层的 Git 仓库，跳过目录链接</small>
          </span>
          <ChevronRight size={15} />
        </button>
        <p role="status" className="hint">
          {status || '自动跳过工作中和暂放里的已有项目。新项目移回工作中后才扫描改动。'}
        </p>
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
      </article>
    </Modal>
  )
}
