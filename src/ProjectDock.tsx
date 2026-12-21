import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, ChevronUp, Plus, RefreshCw, Square, TerminalSquare, X } from 'lucide-react'
import { name, type Source } from './model'
import { runtime, type Session, type ToolRequest, type Tools, type Project } from './projectTools'
import { ScriptList } from './ScriptList'
import './projectDock.css'

const TerminalView = lazy(() => import('./TerminalView'))
type Props = {
  request: ToolRequest
  sources: Source[]
  setNode: (source: string, version: string) => void
  running: Map<number, string>
  saved: () => Promise<void>
  dismiss: () => void
}

export function ProjectDock({ request, sources, setNode, running, saved, dismiss }: Props) {
  const [target, setTarget] = useState<Project>(request)
  const [pane, show] = useState<'terminal' | 'scripts' | 'node'>(request.action)
  const [tools, setTools] = useState<Tools>()
  const [error, setError] = useState('')
  const [sessions, setSessions] = useState<Session[]>([])
  const [active, activate] = useState<number>()
  const [ending, end] = useState<number>()
  const [collapsed, collapse] = useState(false)
  const [busy, working] = useState(false)
  const ticket = useRef(0)
  const starting = useRef(false)
  const source = sources.find((s) => s.root === target.source)
  const current = sessions.find((s) => s.id === active)
  const visible = source && pane === 'terminal' && current?.root === target.root ? current : undefined
  const { node, missing, canRun } = tools
    ? runtime(tools, source?.node)
    : { node: undefined, missing: false, canRun: false }
  const launch = async (project: Project, info: Tools, selected?: string, script?: string) => {
    if (starting.current) return
    if (sessions.length >= 8) {
      setError('最多保留 8 个会话，请先关闭一个。')
      return
    }
    starting.current = true
    working(true)
    setError('')
    const sequence = ticket.current
    try {
      await saved()
      const id = await invoke<number>('terminal_start', {
        request: { path: project.root, node: selected, script, manifest: script ? info.manifest : undefined },
      })
      if (ticket.current !== sequence) {
        await invoke('terminal_close', { id })
        return
      }
      running.set(id, project.source)
      setSessions((prev) => [
        ...prev,
        { id, root: project.root, source: project.source, node: selected, script },
      ])
      activate(id)
      show('terminal')
      end(undefined)
      collapse(false)
    } catch (e) {
      setError(String(e))
    } finally {
      starting.current = false
      working(false)
    }
  }
  async function open(project: Project, action: ToolRequest['action'], start = false) {
    if (starting.current) {
      setError('会话正在启动，请稍后再打开其他项目工具。')
      return
    }
    const seq = ++ticket.current
    setTarget(project)
    show(action)
    end(undefined)
    collapse(false)
    setError('')
    setTools(undefined)
    try {
      await saved()
      const data = await invoke<Tools>('project_tools', { path: project.root })
      if (ticket.current !== seq) return
      setTools(data)
      const version = runtime(data, sources.find((s) => s.root === project.source)?.node)
      if (start && !version.missing) await launch(project, data, version.node)
    } catch (e) {
      if (ticket.current === seq) setError(String(e))
    }
  }
  useEffect(() => {
    void open(request, request.action, request.action === 'terminal')
  }, [request])
  useEffect(
    () => () => {
      ++ticket.current
    },
    [],
  )
  useEffect(() => {
    setSessions((prev) => prev.filter((tab) => sources.some((s) => s.root === tab.source)))
  }, [sources])
  const select = (tab: Session) => {
    end(undefined)
    activate(tab.id)
    collapse(false)
    show('terminal')
    setError('')
    if (tab.root !== target.root) void open(tab, 'terminal')
  }
  async function closeTab(tab: Session) {
    if (!tab.exit && ending !== tab.id) {
      end(tab.id)
      return
    }
    try {
      if (!tab.exit) await invoke('terminal_close', { id: tab.id })
      running.delete(tab.id)
      end(undefined)
      const rest = sessions.filter((s) => s.id !== tab.id)
      setSessions((prev) => prev.filter((s) => s.id !== tab.id))
      if (rest.length) select(rest.at(-1)!)
      else {
        activate(undefined)
        show('node')
      }
    } catch (e) {
      setError(String(e))
    }
  }
  const closePanel = () => {
    if (sessions.length) collapse(!collapsed)
    else dismiss()
  }
  return (
    <section
      className={'project-dock' + (collapsed ? ' compact' : '')}
      aria-label="项目终端"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dock-header">
        <TerminalSquare size={16} />
        <strong title={target.root}>{name(target.root)}</strong>
        {source && (
          <>
            <label>
              Node · nvm
              <select
                aria-label="项目 Node 版本"
                disabled={busy || !tools}
                value={source.node || ''}
                onChange={(e) => setNode(target.source, e.target.value)}
              >
                <option value="">自动{tools?.recommended ? ' · ' + tools.recommended : ''}</option>
                {missing && source.node && (
                  <option disabled value={source.node}>
                    {source.node}（不可用）
                  </option>
                )}
                {tools?.versions.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <button disabled={busy || !tools || missing} onClick={() => tools && launch(target, tools, node)}>
              <Plus size={14} />
              新终端
            </button>
            <button
              aria-pressed={!collapsed && pane === 'scripts'}
              disabled={busy}
              onClick={() => void open(target, 'scripts')}
            >
              npm 脚本
            </button>
            <button
              className="icon"
              title="刷新版本与脚本"
              disabled={busy}
              onClick={() => void open(target, pane)}
            >
              <RefreshCw size={14} />
            </button>
          </>
        )}
        <span className="grow" />
        {busy && <small role="status">启动中…</small>}
        {visible && !collapsed && !busy && (
          <>
            {ending === visible.id && !visible.exit ? (
              <>
                <button onClick={() => end(undefined)}>取消</button>
                <button className="stop-job" onClick={() => closeTab(visible)}>
                  结束并关闭
                </button>
              </>
            ) : (
              <>
                {!visible.exit && (
                  <button
                    title="向当前终端发送 Ctrl+C"
                    onClick={() =>
                      invoke('terminal_write', { id: visible.id, data: '\x03' }).catch((e) =>
                        setError(String(e)),
                      )
                    }
                  >
                    <Square size={12} />
                    中断
                  </button>
                )}
                <button onClick={() => closeTab(visible)}>关闭会话</button>
              </>
            )}
          </>
        )}
        {!!sessions.length && <small>{sessions.length} 个会话</small>}
        <button
          className="icon"
          disabled={busy}
          title={!sessions.length ? '关闭项目工具' : collapsed ? '展开终端' : '折叠终端'}
          onClick={closePanel}
        >
          {!sessions.length ? (
            <X size={16} />
          ) : collapsed ? (
            <ChevronUp size={16} />
          ) : (
            <ChevronDown size={16} />
          )}
        </button>
      </div>
      {!collapsed && error && (
        <div role="alert" className="tool-error">
          {error}
        </div>
      )}
      {!collapsed && missing && (
        <div className="tool-error">nvm 中未安装 {node}，请选择其他版本或安装后刷新。</div>
      )}
      {!collapsed && sessions.length > 0 && (
        <div className="session-tabs">
          {sessions.map((s) => (
            <button
              key={s.id}
              title={s.root + ' · ' + (s.script || 'zsh') + ' · ' + (s.node || '系统环境')}
              disabled={busy}
              aria-pressed={visible?.id === s.id}
              onClick={() => select(s)}
            >
              <span>
                {name(s.root)} · {s.script || 'zsh'} #{s.id}
              </span>
              <small>
                {s.node}
                {s.exit && ' · ' + s.exit}
              </small>
            </button>
          ))}
        </div>
      )}
      <div className="dock-work" hidden={collapsed}>
        <Suspense fallback={<div className="tool-empty">正在连接终端…</div>}>
          {sessions.map((s) => (
            <TerminalView
              key={s.id}
              id={s.id}
              active={!collapsed && visible?.id === s.id}
              onExit={(exit) => {
                running.delete(s.id)
                setSessions((prev) => prev.map((t) => (t.id === s.id ? { ...t, exit } : t)))
              }}
              onError={(reason) => setError(name(s.root) + ' · ' + reason)}
            />
          ))}
        </Suspense>
        {!visible &&
          (!source ? (
            <div className="tool-empty">项目已移出工作台</div>
          ) : !tools ? (
            <div className="tool-empty">{error ? '请刷新重试' : '正在读取项目配置…'}</div>
          ) : pane === 'scripts' ? (
            <ScriptList
              key={target.root + tools.manifest}
              tools={tools}
              node={node}
              disabled={!canRun || busy}
              run={(script) => launch(target, tools, node, script)}
            />
          ) : (
            <div className="tool-empty">
              <b>
                {busy
                  ? '正在启动终端…'
                  : missing
                    ? '请选择可用的 nvm 版本'
                    : node
                      ? '新会话使用 Node ' + node
                      : '未发现 nvm 安装的 Node，可使用普通终端'}
              </b>
              <span>版本取自 nvm，仅对当前项目新开的终端和脚本生效。已运行的会话保持原版本。</span>
              <small title={target.root}>{target.root}</small>
            </div>
          ))}
      </div>
    </section>
  )
}
