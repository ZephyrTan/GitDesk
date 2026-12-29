import { useMemo, useState } from 'react'
import { ResizeHandle } from './ResizeHandle'
import { Play, Search } from 'lucide-react'
import { findScripts, runnableScript, scriptSteps, type Tools } from './projectTools'

type Props = {
  initial?: string
  tools: Tools
  disabled: boolean
  node?: string
  run: (script: string) => void
}

export function ScriptList({ initial, tools, disabled, node, run }: Props) {
  const [query, setQuery] = useState('')
  const [chosen, choose] = useState(initial)
  const start = (key: string) => {
    if (!disabled && runnableScript(key)) run(key)
  }
  const [limit, setLimit] = useState(50)
  const keys = useMemo(() => Object.keys(tools.scripts), [tools])
  const matches = useMemo(() => findScripts(keys, query), [keys, query])
  if (!keys.length)
    return <div className="tool-empty">{tools.notice || 'package.json 中没有 npm 脚本。'}</div>
  return (
    <div className="script-browser">
      <div className="script-nav">
        <ResizeHandle pane="scripts" />
        <label>
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索 npm 脚本"
            placeholder="搜索脚本"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              choose(undefined)
              setLimit(50)
            }}
          />
          <small>{matches.length}</small>
        </label>
        <div className="script-list">
          {matches.slice(0, limit).map((key) => (
            <button
              key={key}
              title={key + ' · 单击预览，双击运行'}
              aria-pressed={chosen === key}
              onClick={() => choose(key)}
              onDoubleClick={() => start(key)}
            >
              <span>{key || '（空名称）'}</span>
            </button>
          ))}
          {matches.length > limit && <button onClick={() => setLimit((n) => n + 50)}>显示更多</button>}
          {!matches.length && <small>没有匹配的脚本</small>}
        </div>
      </div>
      {chosen === undefined ? (
        <div className="tool-empty">单击脚本预览命令，双击直接运行。</div>
      ) : (
        <div className="script-preview">
          <div className="command-lines">
            {scriptSteps(tools.scripts, chosen).map(({ name, command }) => (
              <div key={name}>
                <b>{name}</b>
                <pre>{command}</pre>
              </div>
            ))}
          </div>
          <div className="script-actions">
            <small>{node ? 'Node ' + node + ' · ' : ''}只运行你信任的项目脚本</small>
            <button
              className="primary"
              disabled={disabled || !runnableScript(chosen)}
              onClick={() => start(chosen)}
            >
              <Play size={14} />
              {initial === chosen ? '重新运行' : '运行脚本'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
