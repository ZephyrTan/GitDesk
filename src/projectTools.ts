import { name } from './model.ts'
export type ToolAction = 'terminal' | 'scripts' | 'node'
export type Project = { root: string; source: string; unavailable?: boolean }
export type ToolRequest = Project & { action: ToolAction; resume?: boolean }
export type Tools = {
  versions: string[]
  recommended: string | null
  scripts: Record<string, string>
  manifest: string
  notice: string
}
export type Session = Project & {
  id: number
  node?: string
  script?: string
  manifest?: string
  exit?: string
}

export function runtime(tools: Tools, preference?: string) {
  const node = preference || tools.recommended || undefined
  const missing = !!node && !tools.versions.includes(node)
  return { node, missing, canRun: !!node && !missing }
}

export function runnableScript(key: string) {
  return !!key && !/^-|[\x00-\x1F\x7F-\x9F]/.test(key)
}

export function restartPlan(tab: Session, tools: Tools, preference?: string) {
  if (!tab.script || !runnableScript(tab.script)) throw new Error('此会话不是可重新运行的 npm 脚本。')
  if (!Object.hasOwn(tools.scripts, tab.script))
    throw new Error(tools.notice || '脚本已移除，请刷新项目脚本。')
  if (!tab.manifest || tab.manifest !== tools.manifest) return { review: true } as const
  const version = runtime(tools, preference)
  if (!version.canRun) throw new Error('此项目未找到可用的 Node 版本，请重新选择。')
  return { review: false, node: version.node, script: tab.script, manifest: tools.manifest } as const
}

export function scriptSteps(scripts: Tools['scripts'], key: string) {
  return ['pre' + key, key, 'post' + key]
    .filter((name) => Object.hasOwn(scripts, name))
    .map((name) => ({ name, command: scripts[name] }))
}

export function findScripts(keys: string[], query: string) {
  const needle = query.trim().toLowerCase()
  return needle ? keys.filter((key) => key.toLowerCase().includes(needle)) : keys
}

// Background tabs and tabs hidden by the npm / Node panels never take focus on close.
export function neighbourAfterClose(tabs: Session[], visible: number | undefined, closing: number) {
  if (closing !== visible) return
  const index = tabs.findIndex((tab) => tab.id === closing)
  if (index < 0) return
  const sameProject = (tab: Session) => tab.source === tabs[index].source
  return (
    tabs.slice(index + 1).find(sameProject) ??
    tabs.slice(0, index).findLast(sameProject) ??
    tabs[index + 1] ??
    tabs[index - 1]
  )
}

// During a rescan a project can disappear or resolve to a different root.
// Its original terminal remains readable, but cannot supply a new launch target.
export function resumeProject(tab: Session, projects: Project[]): ToolRequest {
  const project = projects.find((p) => p.source === tab.source && p.root === tab.root)
  return {
    ...(project ?? { root: tab.root, source: tab.source, unavailable: true }),
    action: 'terminal',
    resume: true,
  }
}

// Use the configured path for identity. Git can resolve two paths to the same root.
export function projectGroups(projects: Project[], sessions: Session[]) {
  const bySource = new Map<string, Session[]>()
  const names = new Map<string, number>()
  for (const tab of sessions) {
    const tabs = bySource.get(tab.source)
    if (tabs) tabs.push(tab)
    else bySource.set(tab.source, [tab])
  }
  const rows = projects.map((project) => {
    const label = name(project.root)
    names.set(label, (names.get(label) || 0) + 1)
    return { project, label }
  })
  return rows.map(({ project, label }) => {
    const tabs = bySource.get(project.source) || []
    return {
      project,
      label: names.get(label) === 1 ? label : project.source,
      tabs,
      running: tabs.filter((tab) => !tab.exit).length,
    }
  })
}

export function resumeTab(tabs: Session[], preferred?: number) {
  return tabs.find((tab) => tab.id === preferred) ?? tabs.findLast((tab) => !tab.exit) ?? tabs.at(-1)
}
