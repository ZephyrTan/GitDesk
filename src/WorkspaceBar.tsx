import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  Command as CommandIcon,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  History,
  PanelLeft,
  RefreshCw,
  TerminalSquare,
  Keyboard,
  FolderGit2,
} from 'lucide-react'
import { ThemePicker } from './ThemePicker'
import { name, type Review } from './model'
import type { Command, PaletteMode } from './workbench'

type Props = {
  sample: boolean
  checking: boolean
  hidden: boolean
  current?: Review
  open: (key: Command) => void
  palette: (mode: PaletteMode) => void
}
export function WorkspaceBar({ sample, current, checking, hidden, open, palette }: Props) {
  const unavailable = !current || !!current.error
  const counts = current?.sync?.counts
  return (
    <div className="topbar">
      <div className="brand">
        <span className="logo">
          <GitPullRequest size={19} />
        </span>
        GitDesk
        {sample && <small>示例</small>}
        <span className="grow" />
        <button
          className="icon"
          title="快速打开文件与操作  ⌘ P"
          aria-label="快速打开"
          onClick={() => palette('files')}
        >
          <CommandIcon size={16} />
        </button>
        <button
          className="icon"
          aria-label={hidden ? '显示文件栏' : '隐藏文件栏'}
          title={(hidden ? '显示文件栏' : '隐藏文件栏') + '  ⌘ B'}
          onClick={() => open('sidebar')}
        >
          <PanelLeft size={17} />
        </button>
      </div>
      <div className="topActions" role="group" aria-label="仓库操作">
        <button
          className="scope-picker"
          title={current?.root || '选择仓库'}
          aria-label="选择工作中仓库"
          onClick={() => palette('projects')}
        >
          <FolderGit2 size={16} />
          <strong>{current ? name(current.root) : '选择仓库'}</strong>
          <ChevronDown size={13} />
        </button>
        <button
          className="branch-chip"
          disabled={unavailable}
          title={'管理分支 · ' + (current?.branch || '未连接')}
          onClick={() => open('branches')}
        >
          <GitBranch size={15} />
          <span>{current?.branch || '未连接'}</span>
          <ChevronDown size={13} />
        </button>
        <span className="grow" />
        <div className="quick-actions">
          <button
            disabled={unavailable}
            title="拉取当前分支"
            aria-label={
              counts?.[1] ? '拉取当前分支，落后同名远端的本地记录 ' + counts[1] + ' 条提交' : '拉取当前分支'
            }
            onClick={() => open('pull')}
          >
            <ArrowDownToLine size={16} />
            <span>拉取</span>
            {!!counts?.[1] && <b title="落后同名远端的本地记录">{counts[1]}</b>}
          </button>
          <button
            disabled={unavailable}
            title="推送分支  ⌘⇧K"
            aria-label={
              counts?.[0] ? '推送分支，领先同名远端的本地记录 ' + counts[0] + ' 条提交' : '推送分支'
            }
            onClick={() => open('push')}
          >
            <ArrowUpFromLine size={16} />
            <span>推送</span>
            {!!counts?.[0] && <b title="领先同名远端的本地记录">{counts[0]}</b>}
          </button>
          <button
            disabled={unavailable}
            aria-label="查看提交历史"
            title="查看提交历史  ⌘ L"
            onClick={() => open('history')}
          >
            <History size={16} />
            <span>历史</span>
          </button>
          <button
            disabled={unavailable}
            className="git-entry"
            aria-label="提交与 Git 操作"
            title="提交、分支、合并与更多 Git 操作  ⌘ K"
            onClick={() => open('commit')}
          >
            <GitCommitHorizontal size={17} />
            提交…
          </button>
        </div>
        <span className="tool-rule" />
        {!sample && (
          <button
            className="icon"
            disabled={unavailable}
            aria-label="项目终端"
            title="打开项目终端"
            onClick={() => open('terminal')}
          >
            <TerminalSquare size={17} />
          </button>
        )}
        <button className="icon" title="刷新 ⌘R" disabled={checking} onClick={() => open('refresh')}>
          <RefreshCw size={16} className={checking ? 'spin' : ''} />
        </button>
        <ThemePicker />
        <button className="icon" title="快捷键与帮助" onClick={() => open('help')}>
          <Keyboard size={18} />
        </button>
      </div>
    </div>
  )
}
