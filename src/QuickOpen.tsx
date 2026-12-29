import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowDown,
  Check,
  Command as CommandIcon,
  CornerDownLeft,
  Files,
  Folders,
  FolderGit2,
  Search,
  X,
} from 'lucide-react'
import { present } from './ToastHost'
import { name, type Item, type Review } from './model'
import { findFiles, operations, type PaletteMode, type Selection, type Command } from './workbench'
import { FileGlyph } from './FileGlyph'
import './quickOpen.css'

const tabs = [
  ['files', '文件', Files, '搜索变更文件、目录或项目'],
  ['commands', '操作', CommandIcon, '搜索 Git 操作，例如推送或 log'],
  ['projects', '仓库', Folders, '搜索工作中的仓库'],
] as const
type Props = {
  mode: PaletteMode
  all: Item[]
  reviews: Review[]
  current?: Review
  scope: string
  active?: Item
  enabled: (key: Command) => boolean
  choose: (item: Selection) => void
  close: () => void
}
type Result = {
  title: string
  detail: string
  key: string
  shortcut?: string
  selection: Selection
  selected?: boolean
}
export function QuickOpen({ mode, all, reviews, current, scope, active, enabled, choose, close }: Props) {
  const [tab, setTab] = useState(mode)
  const [text, type] = useState('')
  const [index, point] = useState(0)
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const q = text.trim().toLowerCase()
  const { rows, count } = useMemo(() => {
    const rows: Result[] = []
    let count = 0
    if (tab === 'files') {
      const found = findFiles(all, q, current?.root ?? '')
      count = found.count
      for (const item of found.items)
        rows.push({
          title: name(item.file.path),
          detail: name(item.repo.root) + '  /  ' + item.file.path,
          key: item.key,
          selected: item.key === active?.key,
          selection: { item },
        })
    } else if (tab === 'commands') {
      for (const [command, title, search, shortcut] of operations) {
        if (!enabled(command) || !(title + ' ' + search).toLowerCase().includes(q)) continue
        rows.push({
          key: command,
          title,
          detail: command === 'fileHistory' ? (active?.file.path ?? '') : '',
          shortcut,
          selection: { command },
        })
      }
    } else {
      if (!q)
        rows.push({
          title: '全部工作中仓库',
          detail: reviews.length + ' 个项目',
          selection: { root: '' },
          key: 'all',
          selected: !scope,
        })
      for (const r of reviews) {
        if (!r.root.toLowerCase().includes(q)) continue
        rows.push({
          title: name(r.root),
          detail: r.root,
          shortcut: r.branch,
          key: r.root,
          selected: r.root === scope,
          selection: { root: r.root },
        })
      }
    }
    return { rows: rows.slice(0, 80), count: count || rows.length }
  }, [tab, all, reviews, current, q, scope, active, enabled])
  const cursor = Math.min(index, rows.length - 1)
  useLayoutEffect(() => {
    const dispose = present(box.current!)
    input.current?.focus()
    return dispose
  }, [])
  useLayoutEffect(() => {
    list.current?.children[cursor]?.scrollIntoView({ block: 'nearest' })
  }, [cursor, tab, q])
  function change(next: PaletteMode) {
    setTab(next)
    point(0)
    type('')
    input.current?.focus()
  }
  return (
    <dialog
      className="quick-open"
      aria-label="快速打开"
      ref={box}
      onPointerDown={(e) => {
        if (e.target === box.current) close()
      }}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
          e.preventDefault()
          change(e.shiftKey ? 'commands' : 'files')
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (rows.length) point((cursor + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % rows.length)
        }
        if (e.key === 'Enter' && e.target === input.current) {
          e.preventDefault()
          if (!e.repeat && rows[cursor]) choose(rows[cursor].selection)
        }
      }}
    >
      <div className="quick-field">
        <Search size={19} />
        <input
          ref={input}
          placeholder={tabs.find((t) => t[0] === tab)?.[3]}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-label="快速搜索"
          aria-controls="quick-rows"
          aria-activedescendant={cursor >= 0 ? 'quick-' + cursor : undefined}
          value={text}
          onChange={(e) => {
            type(e.target.value)
            point(0)
          }}
        />
        <button className="icon" title="关闭  Esc" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="quick-tabs">
        {tabs.map(([key, label, Icon]) => (
          <button key={key} aria-pressed={key === tab} onClick={() => change(key)}>
            <Icon size={14} />
            {label}
          </button>
        ))}
        <span className="grow" />
        <small title={current?.root}>
          {tab === 'commands' && current
            ? name(current.root) + ' · ' + current.branch
            : count > rows.length
              ? '前 ' + rows.length + ' / ' + count
              : count + ' 项'}
        </small>
      </div>
      <div id="quick-rows" role="listbox" aria-label="匹配结果" ref={list}>
        {rows.map(({ selection, title, detail, key, shortcut, selected }, i) => (
          <div
            className="quick-row"
            key={key}
            id={'quick-' + i}
            title={detail || title}
            role="option"
            aria-selected={i === cursor}
            onMouseMove={() => point(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(selection)}
          >
            {'item' in selection ? (
              <FileGlyph path={selection.item.file.path} />
            ) : 'root' in selection ? (
              <FolderGit2 size={17} />
            ) : (
              <CommandIcon size={15} />
            )}
            <div>
              <strong>{title}</strong>
              {detail && <small>{detail}</small>}
            </div>
            {selected && <Check size={15} />}
            {shortcut && <kbd>{shortcut}</kbd>}
          </div>
        ))}
      </div>
      {!rows.length && (
        <div className="git-empty" role="status">
          {q ? '没有匹配项，请试试更短的关键词' : '当前没有可打开的项目'}
        </div>
      )}
      <div className="quick-footer">
        <ArrowUp size={12} />
        <ArrowDown size={12} /> 选择
        <CornerDownLeft size={12} /> 打开
        <span className="grow" />
        {tab === 'commands' ? 'Git 写操作会先打开对应面板' : '⌘ P 文件　⌘ ⇧ P 操作'}
      </div>
    </dialog>
  )
}
