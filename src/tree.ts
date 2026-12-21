// Each directory spans a contiguous range in the ordered files, independent of
// folding and display limits. Paths are relative to a single repository.
export type Folder = {
  kind: 'folder'
  path: string
  depth: number
  start: number
  end: number
  ready: number
  next: number
}
type Leaf<T> = { kind: 'file'; path: string; depth: number; value: T }
export type Tree<T> = { files: T[]; rows: (Folder | Leaf<T>)[] }
type Branch<T> = { path: string; children: Map<string, Branch<T> | Leaf<T>> }

export function fileTree<T>(
  entries: T[],
  pathOf: (value: T) => string,
  ready: (value: T) => boolean,
): Tree<T> {
  const root: Branch<T> = { path: '', children: new Map() }
  for (const value of entries) {
    const path = pathOf(value),
      parts = path.split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) {
      // A tracked 'a' can be deleted while 'a/b' is added in the same review.
      const key = part + '/'
      let child = dir.children.get(key)
      if (!child || 'kind' in child) {
        child = { path: dir.path ? dir.path + '/' + part : part, children: new Map() }
        dir.children.set(key, child)
      }
      dir = child
    }
    dir.children.set(parts.at(-1)!, { kind: 'file', path, depth: parts.length - 1, value })
  }
  const tree: Tree<T> = { files: [], rows: [] }
  let total = 0
  function visit(branch: Branch<T>, depth: number) {
    for (const child of branch.children.values()) {
      if ('kind' in child) {
        tree.rows.push(child)
        tree.files.push(child.value)
        if (ready(child.value)) total++
      } else {
        const row: Folder = {
          kind: 'folder',
          path: child.path,
          depth,
          start: tree.files.length,
          end: 0,
          ready: 0,
          next: 0,
        }
        tree.rows.push(row)
        const before = total
        visit(child, depth + 1)
        row.end = tree.files.length
        row.ready = total - before
        row.next = tree.rows.length
      }
    }
  }
  visit(root, 0)
  return tree
}
export function unfolded<T>(tree: Tree<T>, fold: Set<string>) {
  if (!fold.size) return tree.rows
  const rows: Tree<T>['rows'] = []
  for (let i = 0; i < tree.rows.length;) {
    const node = tree.rows[i]
    rows.push(node)
    i = node.kind === 'folder' && fold.has(node.path) ? node.next : i + 1
  }
  return rows
}

export function reveal(fold: Set<string>, path: string) {
  if (!fold.size) return fold
  const result = new Set(fold)
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) result.delete(path.slice(0, i))
  return result.size === fold.size ? fold : result
}
