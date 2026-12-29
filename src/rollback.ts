import type { Review, FileChange } from './model'
export type RollbackScope = ({ file: string } | { folder: string } | { paths: ReadonlySet<string> }) & {
  partial?: ReadonlySet<string>
}
export type RollbackRow = {
  file: FileChange
  disabled: string
  remove: boolean
  label: string
  partial: boolean
  preselected: boolean
}

export function rollbackRows(repo: Review, scope: RollbackScope, head: boolean): RollbackRow[] {
  return repo.files
    .filter((f) => {
      if (!(f.staged || f.unstaged || f.issue)) return false
      if ('paths' in scope) return scope.paths.has(f.path)
      return 'folder' in scope ? f.path.startsWith(scope.folder + '/') : f.path === scope.file
    })
    .map((file) => {
      const disabled = file.issue || (!head && !file.unstaged ? '仅暂存，切换至 HEAD 可回滚' : '')
      // Git may report both a staged deletion and an untracked replacement at one path.
      const remove = file.kind === 'U' || (head ? !file.head : !file.index)
      const label =
        disabled ||
        (remove
          ? file.mode
            ? head && file.head
              ? '移到废纸篓后恢复 HEAD'
              : '移到废纸篓'
            : '取消暂存新增'
          : head
            ? '恢复到 HEAD'
            : file.staged
              ? '恢复到暂存版本'
              : '还原工作区')
      const partial = !!scope.partial?.has(file.path)
      // A staged addition can also have newer edits in the working tree.
      const preselected = !disabled && !remove && !partial && !!file.head
      return { file, disabled, remove, label, partial, preselected }
    })
}
export function rollbackRequest(repo: Review, rows: RollbackRow[], head: boolean) {
  const files = rows.map(({ file: { path, version, stageVersion } }) => ({ path, version, stageVersion }))
  const remove = rows.filter((row) => row.remove).map((row) => row.file.path)
  return {
    path: repo.root,
    branch: repo.branch,
    head: repo.headCommit === '(initial)' ? '' : repo.headCommit,
    action: { kind: 'rollback', files, head, remove },
  }
}
