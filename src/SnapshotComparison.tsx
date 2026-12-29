import { useLayoutEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowLeftRight, ArrowRight, FileDiff } from 'lucide-react'
import { sampleRange } from './sampleHistory'
import { MiniDiff } from './DiffLines'
import { useLocalRead } from './useLocalRead'
import { usePanelNavigation } from './usePanelNavigation'
import type { Pair, RevisionFile } from './history'
import { FileGlyph } from './FileGlyph'
import { ReadError } from './ReadError'
import { FileFilter, RevisionRows, useRevisionFiles } from './RevisionFiles'

export type Endpoint = { id: string; label: string }
export type Comparison = { from: Endpoint; to: Endpoint }
function Caption({ side }: { side: Endpoint }) {
  return (
    <div className="compare-label" title={side.label + ' · ' + side.id}>
      <b>{side.label}</b>
      <code>{side.id.slice(0, 8)}</code>
    </div>
  )
}
export function ModeChange({ file }: { file: RevisionFile }) {
  if (file.oldMode === file.mode) return null
  const describe = (mode: string) =>
    mode === '000000' ? '无文件' : mode === '120000' ? '符号链接' : mode === '160000' ? '子模块' : mode
  return (
    <div className="file-mode">
      <code>{describe(file.oldMode)}</code>
      <ArrowRight size={12} />
      <code>{describe(file.mode)}</code>
    </div>
  )
}

type Props = { root: string; sample: boolean; range: Comparison; close: () => void; initialFile?: string }
export function SnapshotComparison({ root, sample, range, close, initialFile }: Props) {
  const [reverse, swap] = useState(false)
  const left = reverse ? range.to : range.from,
    right = reverse ? range.from : range.to
  const from = left.id,
    id = right.id
  const mock = useMemo(() => (sample ? sampleRange(root, from, id) : undefined), [root, sample, from, id])
  const files = useLocalRead<RevisionFile[]>(
    JSON.stringify([root, from, id]),
    async () => {
      if (mock) return mock.files
      return invoke('git_revision_files', { path: root, from, id })
    },
    0,
  )
  const choices = useRevisionFiles(files.data, initialFile)
  const { active, input, query, rows, list } = choices
  usePanelNavigation(input, { search: input, move: choices.step })
  const search = () => input.current
  const path = active?.path
  const key = path ? JSON.stringify([root, from, id, path]) : ''
  const pair = useLocalRead<Pair>(key, async () => {
    if (mock) return mock.pairs.get(path)!
    return invoke('git_revision_diff', { path: root, from, id, file: path })
  })
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      className="snapshot-comparison"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return
        choices.navigate(e)
        if (e.defaultPrevented) return
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
      }}
    >
      <div className="compare-top">
        <button data-panel-back className="previous-log" onClick={close} title="返回提交历史  Esc">
          <ArrowLeft size={15} />
          历史
        </button>
        <Caption side={left} />
        <button
          className="icon"
          onClick={() => swap(!reverse)}
          aria-label="交换比较方向"
          title="交换比较方向"
        >
          <ArrowLeftRight size={16} />
        </button>
        <Caption side={right} />
      </div>
      <div className="journal">
        <div className="revision-list">
          <FileFilter list={choices} />
          <div className="log-caption">
            <span>差异文件 · {choices.count}</span>
            <small>从左到右</small>
          </div>
          <div className="revision-scroll" ref={list}>
            {files.pending && (
              <div className="git-empty" role="status">
                比较两个版本…
              </div>
            )}
            {files.error && <ReadError message={files.error} retry={files.retry} target={search} />}
            <RevisionRows list={choices} />
            {files.data && !rows.length && (
              <div className="git-empty">{query ? '没有匹配的文件' : '两个版本的文件内容与模式一致'}</div>
            )}
          </div>
        </div>
        <div className="inspector">
          {active ? (
            <>
              <div className="candidate-head">
                <FileGlyph path={path} />
                <span title={path}>{path}</span>
              </div>
              <ModeChange file={active} />
              {pair.pending && (
                <div className="git-empty" role="status">
                  读取文件差异…
                </div>
              )}
              {pair.error && <ReadError message={pair.error} retry={pair.retry} target={search} />}
              {pair.data && <MiniDiff key={key} detail={pair.data} canSplit />}
            </>
          ) : (
            <div className="log-blank">
              <FileDiff size={32} />
              比较两个提交的快照，不包含未提交的改动
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
