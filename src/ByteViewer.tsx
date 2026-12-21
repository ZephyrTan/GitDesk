import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { decodePage, guess, hexRows, unpack } from './bytes'
import { makeRows } from './diff'
import type { Detail, Item } from './model'
import './bytes.css'

const modes: Record<string, string> = {
  hex: '十六进制',
  'utf-8': 'UTF-8',
  gb18030: 'GB18030 / GBK',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  big5: 'Big5',
  shift_jis: 'Shift JIS',
  'windows-1252': 'Windows-1252',
}
export function PlainPair({ texts, split }: { texts: string[]; split: boolean }) {
  return (
    <div className={split ? 'row raw-pair' : 'raw-pair'}>
      {texts.map((text, i) => (
        <pre key={i} className={i ? 'plus' : 'minus'}>
          {text || <small>此侧为空</small>}
        </pre>
      ))}
    </div>
  )
}
const PageText = memo(function PageText({ texts, split }: { texts: string[]; split: boolean }) {
  const rows = useMemo(() => {
    try {
      return makeRows(texts[0], texts[1], split, true).rows
    } catch {
      return null
    }
  }, [texts, split])
  if (!rows) return <PlainPair texts={texts} split={split} />
  return (
    <div className="page-text">
      {rows.map((r, i) => (
        <div className={split ? 'row' : ''} key={i}>
          {[r.left, r.right].map((s, j) =>
            s ? (
              <pre key={j} className={r.changed ? (j ? 'plus' : 'minus') : ''}>
                {r.changed ? (j ? '+ ' : '− ') : '  '}
                {s.v}
              </pre>
            ) : split ? (
              <div key={j} className="blank" />
            ) : null,
          )}
        </div>
      ))}
    </div>
  )
})
const HexPair = memo(function HexPair({
  raw,
  offset,
  step,
  split,
}: {
  raw: Uint8Array[]
  offset: number
  step: number
  split: boolean
}) {
  return (
    <div className={split ? 'row byte-pair' : 'byte-pair'}>
      {raw.map((bytes, i) => (
        <div key={i}>
          {!bytes.length && <small>此页无数据</small>}
          {hexRows(bytes, raw[1 - i], offset, step).map(({ address, groups, chars }) => (
            <div className="hex-line" key={address}>
              <span>{address}</span>
              <code>
                {groups.map(({ changed, text }, j) =>
                  changed ? (
                    <b key={j} className={i ? 'plus' : 'minus'}>
                      {text}
                    </b>
                  ) : (
                    <Fragment key={j}>{text}</Fragment>
                  ),
                )}
              </code>
              {chars}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
})
export function ByteViewer({
  initial,
  item,
  staged,
  split,
}: {
  initial: Detail
  item: Item
  staged: boolean
  split: boolean
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const [data, setData] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [badImage, setBadImage] = useState(false)
  const info = data.bytes!
  const { offset, step, prevChange, nextChange } = info
  const images = [initial.bytes?.beforeImage, initial.bytes?.afterImage]
  const canImage = !badImage && (!info.beforeSize || !!images[0]) && (!info.afterSize || !!images[1])
  const [mode, setMode] = useState(canImage ? 'image' : 'auto')
  const raw = useMemo(() => [unpack(data.before), unpack(data.after)], [data])
  const auto = useMemo(
    () => [initial.before, initial.after].map((s) => guess(unpack(s), step)),
    [initial, step],
  )
  const autoLabels = [...new Set(auto.filter(Boolean).map((key) => modes[key]))]
  const texts = useMemo(() => {
    if (mode === 'image' || mode === 'hex' || (mode === 'auto' && auto.includes('hex'))) return null
    const [a, b] = raw.map((bytes, i) => decodePage(bytes, mode === 'auto' ? auto[i] : mode, offset, step))
    return a === null || b === null ? null : [a, b]
  }, [mode, raw, auto, offset, step])
  const page = offset / step + 1
  const pages = Math.ceil(Math.max(info.beforeSize, info.afterSize) / step)
  useEffect(() => {
    if (busy || failed) return
    const diff = scroll.current
    const first = diff?.querySelector<HTMLElement>('.page-text .minus, .page-text .plus, .hex-line b')
    if (diff && first) diff.scrollTop = Math.max(0, first.offsetTop - 80)
  }, [data, mode, busy, failed])
  async function go(target: number | null) {
    if (target === null || busy || target < 0 || target >= pages * step) return
    setBusy(true)
    setFailed('')
    try {
      const next = await invoke<Detail>('detail', {
        path: item.repo.root,
        file: item.file,
        staged,
        offset: target,
      })
      if (next.bytes?.offset !== target) throw Error('页码已变化，请刷新重试')
      setData(next)
    } catch (e) {
      setFailed(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="byte-tools">
        <select aria-label="查看格式" value={mode} onChange={(e) => setMode(e.target.value)}>
          {canImage && <option value="image">图片对比</option>}
          <option value="auto">自动 · {autoLabels.join(' → ')}</option>
          {Object.entries(modes).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        {(mode === 'image' || texts) && <button onClick={() => setMode('hex')}>查看字节</button>}
        {canImage && mode !== 'image' && <button onClick={() => setMode('image')}>查看图片</button>}
        {mode !== 'image' && pages > 1 && (
          <>
            <span className="grow" />
            <button disabled={busy || prevChange == null} onClick={() => go(prevChange)}>
              上一处变化
            </button>
            <button disabled={busy || nextChange == null} onClick={() => go(nextChange)}>
              下一处变化
            </button>
            <button aria-label="上一页" disabled={busy || page === 1} onClick={() => go(offset - step)}>
              <ChevronLeft size={15} />
            </button>
            <form
              key={offset}
              onSubmit={(e) => {
                e.preventDefault()
                void go((Number(new FormData(e.currentTarget).get('page')) - 1) * step)
              }}
            >
              <input
                type="number"
                aria-label="跳到指定页，回车确认"
                name="page"
                defaultValue={page}
                min={1}
                max={pages}
                required
                disabled={busy}
              />
              <span> / {pages} 页</span>
            </form>
            <button aria-label="下一页" disabled={busy || page === pages} onClick={() => go(offset + step)}>
              <ChevronRight size={15} />
            </button>
          </>
        )}
      </div>
      <div
        ref={scroll}
        className="diff"
        key={offset + '-' + mode}
        data-ready={!busy && !failed}
        aria-busy={busy}
      >
        {failed ? (
          <div className="center" role="alert">
            <b>{failed}</b>
            <button className="outline" onClick={() => go(offset)}>
              重新读取
            </button>
          </div>
        ) : busy ? (
          <div className="center">正在读取并校验文件…</div>
        ) : mode === 'image' ? (
          <div className={split ? 'row byte-pair' : 'byte-pair'}>
            {images.map((src, i) => (
              <div key={i}>
                {src ? (
                  <img
                    alt={i ? '变更后' : '变更前'}
                    src={src}
                    onError={() => {
                      setBadImage(true)
                      setMode('hex')
                    }}
                  />
                ) : (
                  <small>此侧为空</small>
                )}
              </div>
            ))}
          </div>
        ) : texts ? (
          <PageText texts={texts} split={split} />
        ) : (
          <>
            {badImage && <div className="notice">图片解码失败，已显示原始字节</div>}
            {mode !== 'hex' && !(mode === 'auto' && auto.includes('hex')) && (
              <div className="notice">此页不符合所选编码，已显示原始字节</div>
            )}
            <HexPair raw={raw} offset={offset} step={step} split={split} />
          </>
        )}
      </div>
    </>
  )
}
