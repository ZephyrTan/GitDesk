import { initial, type Memory, type Review, type Source } from './model.ts'

export type Discovery = { roots: string[]; duplicates: number; invalid: number }

export function configuredRoots(memory: Memory) {
  return new Set([...memory.sources.map((s) => s.root), ...Object.values(memory.parked ?? {})])
}

function workspaceForAddition(memory: Memory) {
  return memory.sources.length ? memory : { ...initial(), editor: memory.editor, commitAi: memory.commitAi }
}

export function appendClone(memory: Memory, root: string) {
  const base = workspaceForAddition(memory)
  const existing = base.sources.find((s) => s.root === root || base.parked?.[s.root] === root)
  if (existing) return { next: moveProject(base, existing), source: existing }
  const source = { root, base: '' }
  return { next: { ...base, sources: [...base.sources, source] }, source }
}

// Merge into the latest state after the picker returns. Recheck literal paths
// as well as saved aliases in case the workspace changed during discovery.
export function appendParked(memory: Memory, report: Discovery) {
  const seen = configuredRoots(memory)
  const added: Source[] = []
  for (const root of report.roots) {
    if (seen.has(root)) continue
    seen.add(root)
    added.push({ root, base: '' })
  }
  const duplicates = report.duplicates + report.roots.length - added.length
  const message =
    '暂放新增 ' + added.length + ' 个 · 重复 ' + duplicates + ' 个 · 无效 ' + report.invalid + ' 个'
  if (!added.length) return { next: memory, message }
  // On first use, never persist the sample projects' notes, pins or marks.
  const base = workspaceForAddition(memory)
  const parked = { ...base.parked }
  for (const { root } of added) parked[root] = root
  return { next: { ...base, sources: [...base.sources, ...added], parked }, message }
}

export type ParkedProject = { source: Source; root: string }

export function splitProjects(sources: Source[], parked: Memory['parked']) {
  const working: Source[] = []
  const paused: ParkedProject[] = []
  for (const source of sources) {
    const root = parked?.[source.root]
    if (typeof root === 'string' && root) paused.push({ source, root })
    else working.push(source)
  }
  return { working, paused }
}

export function moveProject(memory: Memory, source: Source, parkAt?: string): Memory {
  const parked = { ...memory.parked }
  if (parkAt) parked[source.root] = parkAt
  else delete parked[source.root]
  return { ...memory, parked }
}

export function workingNotes(notes: Memory['notes'], paused: ParkedProject[], reviews: Review[]) {
  if (!paused.length) return notes
  const hidden = new Set(paused.flatMap(({ source, root }) => [source.root, root]))
  for (const repo of reviews) hidden.delete(repo.root)
  return notes.filter((note) => !hidden.has(note.root))
}

export function projectMatch(source: Source, root: string, needle: string) {
  return (
    source.root.toLowerCase().includes(needle) ||
    (source.root !== root && root.toLowerCase().includes(needle))
  )
}

// Recheck each batch and the final results. A project can be parked during a scan.
export async function scanProjects(
  sources: Source[],
  current: () => boolean,
  paused: () => Memory['parked'],
  scan: (source: Source) => Promise<Review>,
) {
  const results = new Map<string, Review>()
  const { working } = splitProjects(sources, paused())
  for (let i = 0; i < working.length; i += 3) {
    const batch = working.slice(i, i + 3).filter((s) => !paused()?.[s.root])
    const chunk = await Promise.all(batch.map(scan))
    if (!current()) return
    chunk.forEach((repo, j) => results.set(batch[j].root, repo))
  }
  for (const root of Object.keys(paused() ?? {})) results.delete(root)
  return results
}
