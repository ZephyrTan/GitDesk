import { notify } from './toast'
import { present } from './ToastHost'
import { useEffect, useState, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { TextSelect, X } from 'lucide-react'
import type { BlockSelection, Candidate } from './git'

type Block = { old: number; new: number; removed: string; added: string }
type View = { token: string; blocks: Block[] }
type Props = {
  candidate: Candidate
  head: string
  saved: () => Promise<void>
  selected: boolean
  part?: BlockSelection
  close: () => void
  apply: (selected: boolean, part?: BlockSelection) => void
}

function Snippet({ code, add = false }: { code: string; add?: boolean }) {
  if (!code) return null
  const trimmed = code.endsWith('\n') ? code.slice(0, -1) : code
  return (
    <div className={add ? 'snippet plus' : 'snippet minus'}>
      <b>{add ? '+' : '−'}</b>
      <pre>
        {trimmed || ' '}
        {!code.endsWith('\n') && <small> ↵ 无末尾换行</small>}
      </pre>
    </div>
  )
}

export function BlockPicker({ candidate, head, saved, selected, part, close, apply }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<View>()
  const [error, setError] = useState('')
  const [ids, setIds] = useState<Set<number>>(new Set())
  const [limit, setLimit] = useState(50)
  const { file: f, repo } = candidate.item
  useEffect(() => {
    let closed = false
    const box = modal.current!
    const dismissDialog = present(box)
    const file = { path: f.path, version: f.version, stageVersion: f.stageVersion }
    const request = {
      path: repo.root,
      head,
      branch: repo.branch,
      action: { kind: 'commit', files: [file], message: '' },
    }
    saved()
      .then(() => invoke<View>('git_blocks', { request }))
      .then((view) => {
        if (closed) return
        if (part && part.token !== view.token) throw Error('代码块已变化，请取消勾选该文件后刷新。')
        setData(view)
        setIds(new Set(part?.ids ?? (selected ? view.blocks.map((_, i) => i) : [])))
      })
      .catch((e) => {
        if (!closed) {
          setError(String(e))
          notify('读取代码块失败，请查看提示', 'error')
        }
      })
    return () => {
      closed = true
      dismissDialog()
    }
  }, [])
  const total = data?.blocks.length ?? 0
  const all = ids.size === total
  return (
    <dialog
      className="ai-sheet block-picker"
      ref={modal}
      aria-label="选择代码块"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <TextSelect size={17} />
        <h2>选择代码块</h2>
        <strong title={f.path}>{f.path}</strong>
        <span className="grow" />
        <button className="icon" aria-label="关闭代码块选择" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="block-summary">
        <b>HEAD → {f.staged ? '暂存区' : '工作区'}</b>
        <span>只提交勾选的改动</span>
        <span className="grow" />
        {data && (
          <button onClick={() => setIds(new Set(all ? [] : data.blocks.map((_, i) => i)))}>
            {all ? '清空选择' : '全选代码块'}
          </button>
        )}
      </div>
      <article>
        {error ? (
          <div className="git-error" role="alert">
            {error}
          </div>
        ) : !data ? (
          <div className="git-empty" role="status">
            读取代码块…
          </div>
        ) : (
          <>
            {data.blocks.slice(0, limit).map((block, i) => (
              <section key={i} className={'patch-block' + (ids.has(i) ? ' included' : '')}>
                <label>
                  <input
                    type="checkbox"
                    checked={ids.has(i)}
                    onChange={() => {
                      const next = new Set(ids)
                      if (next.has(i)) next.delete(i)
                      else next.add(i)
                      setIds(next)
                    }}
                  />
                  代码块 {i + 1}
                  <span className="grow" />
                  <small>
                    {block.removed ? '原第 ' + block.old + ' 行' : ''}
                    {block.removed && block.added ? ' → ' : ''}
                    {block.added ? '新第 ' + block.new + ' 行' : ''}
                  </small>
                </label>
                <Snippet code={block.removed} />
                <Snippet code={block.added} add />
              </section>
            ))}
            {limit < total && <button onClick={() => setLimit(limit + 50)}>再显示 50 块</button>}
          </>
        )}
      </article>
      <footer>
        <span className="hint">
          {data
            ? '已选 ' + ids.size + ' / ' + total + ' 块 · 未选部分保留在' + (f.staged ? '暂存区' : '工作区')
            : '仍可返回整份提交'}
        </span>
        <span className="grow" />
        <button className="outline" onClick={close}>
          返回
        </button>
        <button
          className="primary"
          disabled={!data || (!selected && !ids.size)}
          onClick={() =>
            data &&
            apply(
              ids.size > 0,
              all || !ids.size
                ? undefined
                : { ids: [...ids].sort((a, b) => a - b), token: data.token, total },
            )
          }
        >
          {!data
            ? '确认选择'
            : !ids.size
              ? selected
                ? '移出本次提交'
                : '请选择代码块'
              : all
                ? '选中整个文件'
                : '应用选择'}
        </button>
      </footer>
    </dialog>
  )
}
