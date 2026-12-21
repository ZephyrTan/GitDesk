export type ToolAction = 'terminal' | 'scripts' | 'node'
export type Project = { root: string; source: string }
export type ToolRequest = Project & { action: ToolAction }
export type Tools = {
  versions: string[]
  recommended: string | null
  scripts: Record<string, string>
  manifest: string
  notice: string
}
export type Session = Project & { id: number; node?: string; script?: string; exit?: string }

export function runtime(tools: Tools, preference?: string) {
  const node = preference || tools.recommended || undefined
  const missing = !!node && !tools.versions.includes(node)
  return { node, missing, canRun: !!node && !missing }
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
