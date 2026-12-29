import { name, type Item } from './model.ts'
import type { GitEntry } from './git.ts'

export const operations = [
  ['commit', '提交改动', 'commit', '⌘ K'],
  ['push', '推送', 'push', '⌘ ⇧ K'],
  ['pull', '拉取', 'pull update', ''],
  ['fetch', '获取远端', 'fetch', ''],
  ['branches', '切换分支', 'branch checkout', ''],
  ['create', '新建分支', 'new branch', ''],
  ['merge', '合并分支', 'merge', ''],
  ['history', '提交历史', 'log compare', '⌘ L'],
  ['fileHistory', '文件历史', 'log file', ''],
  ['mr', '创建 GitLab MR', 'merge request', ''],
  ['terminal', '打开项目终端', 'terminal shell', ''],
  ['scripts', 'npm 脚本', 'run scripts', ''],
  ['node', 'Node 版本', 'version', ''],
  ['check', '提交前检查', 'check', ''],
  ['notes', '反馈给 AI', 'notes comments', ''],
  ['sidebar', '显示或隐藏文件栏', 'sidebar focus', '⌘ B'],
  ['add', '添加仓库', 'open', '⌘ O'],
  ['clone', '克隆仓库', 'clone', ''],
  ['refresh', '刷新工作台', 'refresh', '⌘ R'],
  ['help', '快捷键与帮助', 'keyboard help', '?'],
] as const
export type Command = (typeof operations)[number][0]
export type PaletteMode = 'files' | 'commands' | 'projects'
export type Selection = { command: Command } | { item: Item } | { root: string }

export function entryFor(
  path: string,
  command: GitEntry['mode'] | 'create' | 'fileHistory',
  file?: string,
): GitEntry {
  if (command === 'create') return { path, mode: 'branches', create: true }
  if (command === 'fileHistory') return { path, mode: 'history', historyPath: file }
  return { path, mode: command }
}

export function findFiles(all: Item[], text: string, current: string, limit = 80) {
  const parts = text.trim().toLowerCase().split(/\s+/)
  const buckets: Item[][] = [[], [], [], []]
  const leading = parts[0]
  let count = 0
  for (const item of all) {
    const path = item.file.path.toLowerCase()
    const haystack = path + ' ' + name(item.repo.root).toLowerCase()
    if (!parts.every((p) => haystack.includes(p))) continue
    count++
    const filename = name(path)
    const score =
      leading && filename === leading
        ? 0
        : leading && filename.startsWith(leading)
          ? 1
          : item.repo.root === current
            ? 2
            : 3
    if (buckets[score].length < limit) buckets[score].push(item)
  }
  return { items: buckets.flat().slice(0, limit), count }
}

export function glyphFor(path: string) {
  const ext = path.split('.').at(-1)?.toLowerCase()
  switch (ext) {
    case 'tsx':
    case 'ts':
      return ['TS', 'blue']
    case 'jsx':
    case 'js':
    case 'mjs':
    case 'cjs':
      return ['JS', 'gold']
    case 'json':
      return ['{}', 'gold']
    case 'vue':
      return ['V', 'green']
    case 'scss':
    case 'css':
    case 'less':
      return ['#', 'purple']
    case 'md':
    case 'mdx':
      return ['M↓', 'slate']
    case 'java':
      return ['J', 'red']
    case 'rs':
      return ['R', 'red']
    case 'py':
      return ['Py', 'blue']
    case 'html':
      return ['<>', 'red']
    case 'go':
      return ['Go', 'blue']
    case 'swift':
      return ['S', 'red']
    default:
      return ['', 'slate']
  }
}
