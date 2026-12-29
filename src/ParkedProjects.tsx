import { useState, useMemo, useRef } from 'react'
import {
  Search,
  X,
  FolderInput,
  Archive,
  ChevronDown,
  ChevronUp,
  FolderGit2,
  ArchiveRestore,
} from 'lucide-react'
import { ResizeHandle } from './ResizeHandle'
import { ContextMenu, contextTrigger, type MenuPosition } from './ContextMenu'
import { name } from './model'
import { projectMatch, type ParkedProject } from './projects'

export function ParkedProjects({
  projects,
  needle,
  expanded,
  onExpand,
  onRestore,
  onImport,
}: {
  projects: ParkedProject[]
  needle: string
  expanded: boolean
  onExpand: (open: boolean) => void
  onRestore: (project: ParkedProject) => void
  onImport: () => void
}) {
  const [menu, setMenu] = useState<{ position: MenuPosition; project: ParkedProject }>()
  const [temporary, setTemporary] = useState<boolean>()
  // The parent keys this panel by the global search. A local override can
  // search all parked repositories without changing the working review.
  const [localQuery, setLocalQuery] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const query = localQuery ?? needle
  const term = query.trim().toLowerCase()
  const matches = useMemo(
    () => (term ? projects.filter(({ source, root }) => projectMatch(source, root, term)) : projects),
    [projects, term],
  )
  const open = needle ? (temporary ?? (localQuery !== undefined || matches.length > 0)) : expanded
  function search(value: string) {
    setLocalQuery(value)
    list.current?.scrollTo({ top: 0 })
  }
  function clear() {
    search('')
    input.current?.focus()
  }
  function toggle() {
    if (!needle) return onExpand(!open)
    // A file-only global search may have hidden every parked project.
    // Explicitly opening the group should still allow browsing all of them.
    if (!open && localQuery === undefined && !matches.length) search('')
    setTemporary(!open)
  }
  function restore(project: ParkedProject) {
    setMenu(undefined)
    if (term && matches.length === 1) search('')
    onRestore(project)
  }
  return (
    <div className={'parked' + (open ? ' expanded' : '')}>
      {open && <ResizeHandle pane="parked" />}
      <div className="park-header">
        <button
          className="park-toggle"
          aria-expanded={open}
          aria-controls="parked-list"
          title="暂放项目暂停扫描，不参与审阅和提交前检查"
          onClick={toggle}
        >
          <Archive size={15} />
          暂放
          <span className="project-count">
            {term ? matches.length + ' / ' : ''}
            {projects.length}
          </span>
          <span className="grow" />
          {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
        <button className="park-import" onClick={onImport} aria-haspopup="dialog">
          <FolderInput size={14} />
          批量导入
        </button>
      </div>
      {open && (
        <div className="search park-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={input}
            aria-label="搜索暂放项目或路径"
            placeholder="搜索暂放项目或路径"
            value={query}
            onFocus={(e) => {
              if (localQuery === undefined && needle) e.currentTarget.select()
            }}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.stopPropagation()
                clear()
              }
            }}
          />
          {query && (
            <button className="icon" title="清空暂放搜索" aria-label="清空暂放搜索" onClick={clear}>
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <div ref={list} id="parked-list" role="region" aria-label="暂放项目" hidden={!open}>
        {open &&
          (!matches.length ? (
            <div className="project-empty">
              {term ? '没有匹配的暂放项目' : '点击项目旁的暂放按钮，或批量导入'}
            </div>
          ) : (
            matches.map((project) => {
              const { source, root } = project
              const trigger = contextTrigger((position) => setMenu({ position, project }))
              return (
                <div className="park-row" key={source.root}>
                  <button
                    className="park-name"
                    {...trigger}
                    title={source.root}
                    onClick={(e) => trigger.onContextMenu(e)}
                  >
                    <FolderGit2 size={15} />
                    <span>
                      <strong>{name(root)}</strong>
                      <small dir="auto">
                        {source.root === root ? root.slice(0, root.lastIndexOf('/')) || '/' : source.root}
                      </small>
                    </span>
                  </button>
                  <button
                    className="restore-project"
                    title={'移回工作中 · ' + source.root}
                    onContextMenu={trigger.onContextMenu}
                    onClick={() => restore(project)}
                  >
                    移回工作中
                  </button>
                </div>
              )
            })
          ))}
      </div>
      {menu && (
        <ContextMenu target={menu.position} close={() => setMenu(undefined)} label="暂放项目操作">
          <div role="menu" aria-label={name(menu.project.root)}>
            <button role="menuitem" onClick={() => restore(menu.project)}>
              <ArchiveRestore size={15} />
              移回工作中
            </button>
          </div>
        </ContextMenu>
      )}
    </div>
  )
}
