import { ContextMenu, contextTrigger, type MenuPosition } from './ContextMenu'
import {
  Archive,
  Undo2,
  GitCommitHorizontal,
  GitPullRequest,
  Pin,
  PinOff,
  Upload,
  Download,
  TerminalSquare,
  SquarePlay,
  Blocks,
  History,
  GitBranch,
  Copy,
  X,
  GitMerge,
  CloudDownload,
} from 'lucide-react'
import { copyFeedback } from './clipboard'
import { name, type Review, type Item } from './model'
import type { ToolAction } from './projectTools'
import { candidateId, type GitEntry } from './git'

export type MenuTarget = MenuPosition & { repo: Review; item?: Item; folder?: string }
export function RollbackMenu({
  target,
  path,
  close,
  open,
}: {
  target: MenuPosition
  path: string
  close: () => void
  open: () => void
}) {
  return (
    <ContextMenu target={target} close={close} label="回滚操作">
      <div role="menu" aria-label={path}>
        <div className="repo-caption" title={path}>
          {path}
        </div>
        <button role="menuitem" onClick={open}>
          <Undo2 size={15} />
          回滚…
        </button>
      </div>
    </ContextMenu>
  )
}
export function menuTrigger(repo: Review, show: (target: MenuTarget) => void, item?: Item) {
  return contextTrigger((position) => show({ ...position, repo, item }))
}
export function RepoMenu({
  target,
  close,
  open,
  pinned,
  onPin,
  onPark,
  onRollback,
  onTool,
  onRemove,
}: {
  target: MenuTarget
  close: () => void
  open: (initial: GitEntry) => void
  pinned?: boolean
  onPin?: () => void
  onPark?: () => void
  onRollback?: () => void
  onTool?: (action: ToolAction) => void
  onRemove?: () => void
}) {
  const { item, repo, folder } = target
  if (folder)
    return onRollback ? <RollbackMenu target={target} path={folder} close={close} open={onRollback} /> : null
  const blocked = item && ((!item.file.staged && !item.file.unstaged) || !!item.file.issue)
  const rollback = onRollback && item && (
    <button role="menuitem" disabled={blocked} onClick={onRollback}>
      <Undo2 size={15} />
      回滚…
    </button>
  )
  function choose(mode: GitEntry['mode']) {
    const file = mode === 'commit' && item ? candidateId(item) : undefined
    open({ path: repo.root, mode, file, historyPath: mode === 'history' ? item?.file.path : undefined })
  }
  return (
    <ContextMenu target={target} close={close} label="快捷 Git 操作">
      <div role="menu" aria-label={name(repo.root)}>
        <div className="repo-caption" title={item?.file.path || repo.root}>
          {item ? item.file.path : name(repo.root)}
        </div>
        {onPin && (
          <button role="menuitem" onClick={onPin}>
            {pinned ? <PinOff size={15} /> : <Pin size={15} />}
            {pinned ? '取消置顶' : '置顶项目'}
          </button>
        )}
        {onPark && (
          <button role="menuitem" onClick={onPark} title="暂停扫描，保留项目设置和终端">
            <Archive size={15} />
            移至暂放
          </button>
        )}
        <button role="menuitem" disabled={blocked || !!repo.error} onClick={() => choose('commit')}>
          <GitCommitHorizontal size={16} />
          {blocked ? (item?.file.issue ? '暂不可提交' : '已提交的文件') : item ? '提交此文件…' : '提交改动…'}
        </button>
        {rollback}
        <button role="menuitem" disabled={!!repo.error} onClick={() => choose('history')}>
          <History size={15} />
          {item ? '查看文件历史' : '查看提交历史'}
        </button>
        {item && (
          <button
            role="menuitem"
            onClick={() => {
              close()
              void copyFeedback(item.file.path, '已复制相对路径').catch(() => {})
            }}
          >
            <Copy size={15} />
            复制相对路径
          </button>
        )}
        <div className="repo-caption scope" title={repo.branch}>
          {item ? name(repo.root) + ' · ' : ''}
          {repo.branch || '未连接'}
        </div>
        {!item && (
          <>
            <button role="menuitem" disabled={!!repo.error} onClick={() => choose('branches')}>
              <GitBranch size={15} />
              管理分支…
            </button>
            <button role="menuitem" disabled={!!repo.error} onClick={() => choose('merge')}>
              <GitMerge size={15} />
              合并到当前分支…
            </button>
            <button role="menuitem" disabled={!!repo.error} onClick={() => choose('fetch')}>
              <CloudDownload size={15} />
              获取远端…
            </button>
            <button role="menuitem" disabled={!!repo.error} onClick={() => choose('pull')}>
              <Download size={15} />
              拉取当前分支…
            </button>
          </>
        )}
        <button role="menuitem" disabled={!!repo.error} onClick={() => choose('push')}>
          <Upload size={15} />
          推送当前分支…
        </button>
        <button role="menuitem" disabled={!!repo.error} onClick={() => choose('mr')}>
          <GitPullRequest size={15} />
          创建 GitLab MR…
        </button>
        {onTool && (
          <>
            <div className="repo-caption scope">项目工具</div>
            <button role="menuitem" onClick={() => onTool('terminal')}>
              <TerminalSquare size={15} />
              项目终端
            </button>
            <button role="menuitem" onClick={() => onTool('scripts')}>
              <SquarePlay size={15} />
              npm 脚本
            </button>
            <button role="menuitem" onClick={() => onTool('node')}>
              <Blocks size={15} />
              Node 版本
            </button>
          </>
        )}
        {onRemove && (
          <button role="menuitem" className="remove-workspace" onClick={onRemove}>
            <X size={15} />
            移出工作台…
          </button>
        )}
      </div>
    </ContextMenu>
  )
}
