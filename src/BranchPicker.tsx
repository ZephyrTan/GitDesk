import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Cloud, Copy, GitBranch } from 'lucide-react'
import { copyFeedback } from './clipboard'
import { branchCompletion, matchingBranches } from './git'
import './branches.css'

export function BranchCopy({ name, label }: { name: string; label: string }) {
  return (
    <button
      type="button"
      className="branch-copy"
      title={label + ' · ' + name}
      aria-label={label}
      disabled={!name}
      onClick={() => {
        void copyFeedback(name, '分支名已复制').catch(() => {
          // copyFeedback displays a failure toast.
        })
      }}
    >
      <Copy size={13} />
      复制
    </button>
  )
}

export function plainTab(e: React.KeyboardEvent<HTMLInputElement>) {
  return (
    e.key === 'Tab' &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.nativeEvent.isComposing &&
    e.nativeEvent.keyCode !== 229
  )
}

type Option = { label: string; value: string; hint?: string; remote?: boolean }
type Props = {
  label: string
  options: Option[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  editable?: boolean
  disabled?: boolean
  autoOpen?: boolean
}
const page = 50
export function BranchSelect({
  label,
  options,
  value,
  onChange,
  placeholder,
  editable,
  disabled,
  autoOpen,
}: Props) {
  const [open, show] = useState(false)
  const [query, search] = useState('')
  const [index, highlight] = useState(-1)
  const [limit, more] = useState(page)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const matches = useMemo(() => (open ? matchingBranches(options, query) : []), [options, query, open])
  const completion = branchCompletion(matches, query, index)
  const current = editable ? value : (options.find((o) => o.value === value)?.label ?? value)
  function filter(s: string) {
    search(s)
    highlight(-1)
    more(page)
    if (list.current) list.current.scrollTop = 0
  }
  function start() {
    if (!open) {
      filter('')
      show(true)
      input.current?.select()
    }
  }
  function choose(i: number, keepFocus = false) {
    if (disabled || !matches[i]) return
    show(false)
    if (!keepFocus) input.current?.blur()
    onChange(matches[i].value)
  }
  useEffect(() => {
    if (autoOpen && !disabled) input.current?.focus()
  }, [autoOpen, disabled])
  useLayoutEffect(() => {
    if (!open) return
    const el = input.current!,
      popup = list.current!
    function place() {
      const r = el.getBoundingClientRect()
      const width = Math.min(innerWidth - 20, Math.max(310, r.width))
      const above = innerHeight - r.bottom < 220 && r.top > innerHeight - r.bottom
      Object.assign(popup.style, {
        width: width + 'px',
        left: Math.max(10, Math.min(innerWidth - width - 10, r.left)) + 'px',
        top: above ? 'auto' : r.bottom + 4 + 'px',
        bottom: above ? innerHeight - r.top + 4 + 'px' : 'auto',
        maxHeight: Math.min(282, (above ? r.top : innerHeight - r.bottom) - 14) + 'px',
      })
    }
    place()
    const scroll = (e: Event) => {
      if (e.target instanceof Element && e.target.contains(el) && e.target !== el) el.blur()
    }
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', place)
    }
  }, [open])
  useLayoutEffect(() => {
    if (index >= 0) list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <div className="branch-combo">
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && index >= 0 ? id + '-' + index : undefined}
        title={label + ' · ' + (current || placeholder || '')}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        value={open && !editable ? query : current}
        placeholder={open && !editable ? current || '输入分支名筛选' : placeholder}
        onFocus={start}
        onClick={start}
        onMouseDown={(e) => {
          if (!open && editable) {
            e.preventDefault()
            e.currentTarget.focus()
            e.currentTarget.select()
          }
        }}
        onBlur={() => show(false)}
        onChange={(e) => {
          const s = e.target.value
          show(true)
          filter(s)
          if (editable) onChange(s)
        }}
        onKeyDown={(e) => {
          if (open && plainTab(e) && completion >= 0) {
            e.preventDefault()
            choose(completion, true)
            return
          }
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.blur()
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) {
              start()
              return
            }
            const next = Math.max(0, Math.min(matches.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
            if (matches.length) {
              highlight(next)
              more((n) => Math.max(n, next + 1))
            }
          }
          if (e.key === 'Enter' && open) {
            e.preventDefault()
            if (index >= 0) choose(index)
            else if (editable) e.currentTarget.blur()
            else if (matches.length === 1) choose(0)
            else {
              const exact = matches.filter((o) => o.label === query.trim())
              if (exact.length === 1) choose(matches.indexOf(exact[0]))
            }
          }
        }}
      />
      <ChevronDown size={13} />
      {open && (
        <div
          role="listbox"
          id={id}
          aria-label={label}
          className="branch-popup"
          ref={list}
          onMouseDown={(e) => e.preventDefault()}
          onScroll={(e) => {
            const el = e.currentTarget
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 50 && limit < matches.length)
              more(limit + page)
          }}
        >
          {matches.slice(0, limit).map((o, i) => {
            const Icon = o.remote ? Cloud : GitBranch
            return (
              <div
                key={i}
                role="option"
                id={id + '-' + i}
                aria-selected={o.value === value}
                data-active={index === i}
                title={o.label}
                onClick={() => choose(i)}
              >
                <Icon size={14} />
                <span>{o.label}</span>
                {o.hint && <small>{o.hint}</small>}
                {i === completion && <kbd aria-hidden="true">Tab</kbd>}
              </div>
            )
          })}
          {!matches.length && <div role="status">{editable ? '可直接输入分支名' : '没有匹配的分支'}</div>}
        </div>
      )}
    </div>
  )
}
export function BasePicker({
  base,
  refs,
  value,
  onChange,
}: {
  base: string
  refs: string[]
  value: string
  onChange: (s: string) => void
}) {
  const choices = useMemo(
    () => [
      { value: '', label: '自动 · ' + (base || '默认') },
      { value: 'HEAD', label: 'HEAD · 仅本地' },
      ...refs.filter((b) => b !== 'HEAD').map((b) => ({ label: b, value: b })),
    ],
    [base, refs],
  )
  return <BranchSelect label="选择比较基准" options={choices} value={value} onChange={onChange} />
}

export function BranchGuard({
  plan,
  confirmation,
  setConfirmation,
  subject = '当前',
}: {
  plan: { branch: string; token: string; guard?: string }
  subject?: string
  confirmation: string
  setConfirmation: (v: string) => void
}) {
  const name = plan.guard ?? plan.branch
  const guard = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const input = guard.current
    const content = input?.closest('.git-content')
    if (!input || !content) return
    // A short preview is ready for Tab straight away. Don't scroll past the file list.
    const bounds = content.getBoundingClientRect()
    const field = input.getBoundingClientRect()
    if (field.height && field.top >= bounds.top && field.bottom <= bounds.bottom)
      input.focus({ preventScroll: true })
  }, [plan.token])
  return (
    <div className="git-field git-guard">
      <div className="branch-field-title">
        <label htmlFor="git-confirm-branch">
          {subject}是重要分支 <strong>{name}</strong>
        </label>
        <BranchCopy name={name} label={'复制' + subject + '分支名'} />
      </div>
      <div className="branch-fill">
        <input
          ref={guard}
          id="git-confirm-branch"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={confirmation}
          placeholder="按 Tab 补齐，或粘贴分支名"
          onKeyDown={(e) => {
            if (plainTab(e) && confirmation !== name && name.startsWith(confirmation)) {
              e.preventDefault()
              setConfirmation(name)
            }
          }}
          onChange={(e) => setConfirmation(e.target.value)}
        />
        <button
          type="button"
          className="outline"
          disabled={confirmation === name}
          onClick={() => setConfirmation(name)}
        >
          {confirmation === name ? '已填入' : '一键填入'}
        </button>
      </div>
    </div>
  )
}
