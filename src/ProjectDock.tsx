import { notify } from './toast'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, ChevronUp, Plus, RefreshCw, Square, TerminalSquare, X } from 'lucide-react'
import { name, type Source } from './model'
import {
  neighbourAfterClose,
  projectGroups,
  resumeProject,
  resumeTab,
  runtime,
  type Session,
  type ToolRequest,
  type Tools,
  type Project,
} from './projectTools'
import { ScriptList } from './ScriptList'
import { ResizeHandle } from './ResizeHandle'
import './projectDock.css'

const TerminalView = lazy(() => import('./TerminalView'))
const sessionScopes = [
  { all: false, label: '本项目', title: '只显示当前项目的会话' },
  { all: true, label: '全部', title: '显示所有项目的会话' },
]
type Props = {
  request: ToolRequest
  projects: Project[]
  switchProject: (request: ToolRequest) => void
  sources: Source[]
  setNode: (source: string, version: string) => void
  running: Map<number, string>
  saved: () => Promise<void>
  dismiss: () => void
}

export function ProjectDock({
  request,
  projects,
  switchProject,
  sources,
  setNode,
  running,
  saved,
  dismiss,
}: Props) {
  const [target, setTarget] = useState<Project>(request)
  const [pane, show] = useState<'terminal' | 'scripts' | 'node'>(request.action)
  const [tools, setTools] = useState<Tools>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (error) notify(error, 'error')
  }, [error])
  const [sessions, setSessions] = useState<Session[]>([])
  const [allSessions, setAllSessions] = useState(false)
  const tabStrip = useRef<HTMLDivElement>(null)
  const [active, activate] = useState<number>()
  const [ending, end] = useState<number>()
  const [collapsed, collapse] = useState(false)
  const [activity, working] = useState<'launch' | 'close'>()
  const busy = !!activity
  const groups = useMemo(() => projectGroups(projects, sessions), [projects, sessions])
  const group = groups.find((g) => g.project.source === target.source)
  // The scan list is briefly empty when workspaces change. Keep mounted PTYs alive.
  const projectTabs = group?.tabs ?? sessions.filter((tab) => tab.source === target.source)
  const tabs = allSessions ? sessions : projectTabs
  const lastTab = useRef(new Map<string, number>())
  const pending = tabs.find((s) => s.id === ending && !s.exit)
  const ticket = useRef(0)
  const starting = useRef(false)
  const source = sources.find((s) => s.root === target.source)
  const current = projectTabs.find((s) => s.id === active)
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
    working('launch')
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
      notify(
        name(project.root) + ' · ' + (script ? 'npm ' + script + ' 已启动' : '终端已打开'),
        'success',
        'session-' + id,
      )
      setSessions((prev) => [
        ...prev,
        { id, root: project.root, source: project.source, node: selected, script },
      ])
      lastTab.current.set(project.source, id)
      activate(id)
      show('terminal')
      end(undefined)
      collapse(false)
    } catch (e) {
      setError(String(e))
    } finally {
      starting.current = false
      working(undefined)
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
      if (version.missing) notify('未找到所选 Node 版本，请重新选择', 'warning')
      else if (start) await launch(project, data, version.node)
    } catch (e) {
      if (ticket.current === seq) setError(String(e))
    }
  }
  useEffect(() => {
    if (request.resume) {
      const tab = resumeTab(
        sessions.filter((s) => s.source === request.source),
        lastTab.current.get(request.source),
      )
      activate(tab?.id)
      if (tab && (request.unavailable || tab.root !== request.root)) {
        ++ticket.current
        setTools(undefined)
        setTarget({ ...tab, unavailable: true })
        show('terminal')
        collapse(false)
        end(undefined)
        setError('项目暂时不可用，仍可查看和关闭已有会话。')
        return
      }
      void open(request, request.action === 'terminal' && !tab ? 'scripts' : request.action)
    } else {
      void open(request, request.action, request.action === 'terminal')
    }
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
  useEffect(() => {
    const strip = tabStrip.current
    if (!strip || !visible) return
    const reveal = () => {
      const tab = strip.querySelector('.session-tab:has([aria-pressed="true"])')
      if (!tab) return
      const bounds = strip.getBoundingClientRect()
      const rect = tab.getBoundingClientRect()
      if (rect.left < bounds.left) strip.scrollLeft += Math.floor(rect.left - bounds.left) - 8
      else if (rect.right > bounds.right) strip.scrollLeft += Math.ceil(rect.right - bounds.right) + 8
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [allSessions, collapsed, visible?.id])
  const select = (tab: Session) => {
    end(undefined)
    lastTab.current.set(tab.source, tab.id)
    if (tab.source !== target.source || tab.root !== target.root || target.unavailable) {
      switchProject(resumeProject(tab, projects))
      return
    }
    activate(tab.id)
    collapse(false)
    show('terminal')
    setError('')
  }
  function requestClose(tab: Session) {
    if (busy) return
    if (tab.exit) void closeTab(tab)
    else end(tab.id)
  }
  async function closeTab(tab: Session) {
    if (busy) return
    const sequence = ticket.current
    working('close')
    setError('')
    end(undefined)
    try {
      if (!tab.exit) await invoke('terminal_close', { id: tab.id })
      running.delete(tab.id)
      notify(name(tab.root) + ' · 会话已关闭', 'success', 'session-' + tab.id)
      if (lastTab.current.get(tab.source) === tab.id) lastTab.current.delete(tab.source)
      setSessions((prev) => prev.filter((s) => s.id !== tab.id))
      if (sequence !== ticket.current || visible?.id !== tab.id) {
        activate((id) => (id === tab.id ? undefined : id))
        return
      }
      const next = neighbourAfterClose(tabs, visible.id, tab.id)
      if (next) select(next)
      else {
        activate(undefined)
        show('node')
      }
    } catch (e) {
      setError(String(e))
    } finally {
      working(undefined)
    }
  }
  const closePanel = () => {
    end(undefined)
    if (sessions.length) collapse(!collapsed)
    else dismiss()
  }
  return (
    <section
      className={'project-dock' + (collapsed ? ' compact' : '')}
      aria-label="项目终端"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && pending) end(undefined)
      }}
    >
      {!collapsed && <ResizeHandle pane="dock" />}
      <div className="dock-header">
        <TerminalSquare size={16} />
        <select
          className="dock-project"
          aria-label="项目工具所属项目"
          title={target.source + ' · ' + (group?.running ?? 0) + ' 个运行中'}
          value={group ? target.source : ''}
          disabled={busy || !groups.length}
          onChange={(e) => {
            const next = groups.find((g) => g.project.source === e.target.value)
            if (next && (!next.project.unavailable || next.tabs.length))
              switchProject({ ...next.project, action: pane, resume: true })
          }}
        >
          {!group && (
            <option value="" disabled>
              选择项目
            </option>
          )}
          {groups.map(({ project, label, running, tabs }) => (
            <option
              key={project.source}
              value={project.source}
              disabled={project.unavailable && !tabs.length}
            >
              {running} 运行中 · {label}
              {project.unavailable ? '（不可用）' : ''}
            </option>
          ))}
        </select>
        <div className="segments dock-scope" role="group" aria-label="终端会话范围">
          {sessionScopes.map(({ all, label, title }) => (
            <button
              key={label}
              aria-pressed={allSessions === all}
              title={title}
              disabled={busy}
              onClick={() => {
                end(undefined)
                setAllSessions(all)
              }}
            >
              {label}
            </button>
          ))}
        </div>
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
              disabled={busy || target.unavailable}
              onClick={() => void open(target, 'scripts')}
            >
              npm 脚本
            </button>
            <button
              className="icon"
              title="刷新版本与脚本"
              disabled={busy}
              onClick={() => {
                if (target.unavailable && current) select(current)
                else void open(target, pane)
              }}
            >
              <RefreshCw size={14} />
            </button>
          </>
        )}
        <span className="grow" />
        {busy && <small role="status">{activity === 'close' ? '关闭中…' : '启动中…'}</small>}
        {!collapsed &&
          !busy &&
          (pending ? (
            <>
              <button onClick={() => end(undefined)}>取消</button>
              <button
                className="stop-job"
                title={pending.root + ' · ' + (pending.script || 'zsh') + ' #' + pending.id}
                onClick={() => closeTab(pending)}
              >
                结束并关闭 #{pending.id}
              </button>
            </>
          ) : (
            visible && (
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
                <button onClick={() => requestClose(visible)}>关闭会话</button>
              </>
            )
          ))}
        {!!tabs.length && <small>{tabs.length} 个会话</small>}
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
      {!collapsed && tabs.length > 0 && (
        <div className="session-tabs" ref={tabStrip}>
          {tabs.map((s) => {
            const projectLabel = allSessions
              ? groups.find((g) => g.project.source === s.source)?.label
              : undefined
            const label = (projectLabel ?? name(s.root)) + ' · ' + (s.script || 'zsh') + ' #' + s.id
            return (
              <div key={s.id} className={'session-tab' + (pending?.id === s.id ? ' pending-close' : '')}>
                <button
                  title={s.source + ' · ' + (s.script || 'zsh') + ' · ' + (s.node || '系统环境')}
                  disabled={busy}
                  aria-pressed={visible?.id === s.id}
                  onClick={() => select(s)}
                >
                  <span>{label}</span>
                  <small>
                    {s.node}
                    {s.exit && ' · ' + s.exit}
                  </small>
                </button>
                <button
                  className="close-tab"
                  title={'关闭 ' + label}
                  aria-label={'关闭 ' + label}
                  disabled={busy}
                  onClick={() => requestClose(s)}
                >
                  <X size={13} />
                </button>
              </div>
            )
          })}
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
                if (running.delete(s.id) && exit !== '连接中断') {
                  const subject = name(s.root) + ' · ' + (s.script ? 'npm ' + s.script : '终端')
                  notify(
                    subject + ' · ' + exit,
                    exit === '已退出 · 0' ? 'success' : exit === '已终止' ? 'warning' : 'error',
                    'session-' + s.id,
                  )
                }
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
              <span>当前项目的 Git 操作、新终端和脚本共用所选版本。已运行的会话保持原版本。</span>
              <small title={target.root}>{target.root}</small>
            </div>
          ))}
      </div>
    </section>
  )
}
