import { present } from './ToastHost'
import { useLayoutEffect, useRef, type MouseEvent, type KeyboardEvent } from 'react'
import {
  GitCommitHorizontal,
  GitPullRequest,
  Pin,
  PinOff,
  Upload,
  TerminalSquare,
  SquarePlay,
  Blocks,
} from 'lucide-react'
import { name, type Review, type Item } from './model'
import type { ToolAction } from './projectTools'
import { candidateId, type GitEntry } from './git'

export type MenuTarget = { repo: Review; item?: Item; x: number; y: number; anchor: HTMLButtonElement }
export function menuTrigger(repo: Review, show: (target: MenuTarget) => void, item?: Item) {
  const open = (e: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
    e.preventDefault()
    const anchor = e.currentTarget,
      rect = anchor.getBoundingClientRect()
    const fromPointer = 'clientX' in e && !!(e.clientX || e.clientY)
    show({
      repo,
      item,
      anchor,
      x: fromPointer ? e.clientX : rect.left + 25,
      y: fromPointer ? e.clientY : rect.bottom,
    })
  }
  return {
    'aria-haspopup': 'menu' as const,
    onContextMenu: open,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) open(e)
    },
  }
}
export function RepoMenu({
  target,
  close,
  open,
  pinned,
  onPin,
  onTool,
}: {
  target: MenuTarget
  close: () => void
  open: (initial: GitEntry) => void
  pinned?: boolean
  onPin?: () => void
  onTool?: (action: ToolAction) => void
}) {
  const { x, y, anchor, item, repo } = target
  const box = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const menu = box.current!
    const dismissDialog = present(menu)
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px'
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      dismissDialog()
      anchor.focus({ preventScroll: true })
    }
  }, [target])
  const blocked = item && ((!item.file.staged && !item.file.unstaged) || !!item.file.issue)
  function choose(mode: GitEntry['mode']) {
    const file = mode === 'commit' && item ? candidateId(item) : undefined
    open({ path: repo.root, mode, file })
  }
  return (
    <dialog
      className="repo-menu"
      ref={box}
      aria-label="快捷 Git 操作"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (idx + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length
        ]?.focus()
      }}
    >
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
        <button role="menuitem" disabled={blocked || !!repo.error} onClick={() => choose('commit')}>
          <GitCommitHorizontal size={16} />
          {blocked ? (item?.file.issue ? '暂不可提交' : '已提交的文件') : item ? '提交此文件…' : '提交改动…'}
        </button>
        <div className="repo-caption scope" title={repo.branch}>
          {item ? name(repo.root) + ' · ' : ''}
          {repo.branch || '未连接'}
        </div>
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
      </div>
    </dialog>
  )
}
