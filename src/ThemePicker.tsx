import { Monitor, Moon, Sun, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { notify } from './toast'
import './theme.css'

const choices = { system: '跟随系统', light: '浅色', dark: '深色' }
type Preference = keyof typeof choices
const storageKey = 'gitdesk.theme'

export function usePanePreference(key: 'split' | 'flat', fallback: boolean) {
  const storage = 'gitdesk.view.' + key
  const [value, set] = useState(() => {
    try {
      const text = localStorage.getItem(storage)
      if (text === 'true' || text === 'false') return text === 'true'
    } catch {
      /* A private webview may not allow persistent storage. */
    }
    return fallback
  })
  function change(next: boolean) {
    set(next)
    try {
      localStorage.setItem(storage, String(next))
    } catch {
      notify('已切换视图，但无法保存偏好。', 'warning')
    }
  }
  return [value, change] as const
}
const system = matchMedia('(prefers-color-scheme: dark)')
function readTheme(): Preference {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Storage can be unavailable in a private webview.
  }
  return 'system'
}
let current = readTheme()
function apply() {
  document.documentElement.dataset.theme =
    current === 'system' ? (system.matches ? 'dark' : 'light') : current
}
// Apply before the initial repository scan. One listener per window, even when
// the toolbar is hidden while restoring the layout.
apply()
system.addEventListener('change', apply)

export function ThemePicker() {
  const [value, setValue] = useState(current)
  const Icon = value === 'system' ? Monitor : value === 'dark' ? Moon : Sun
  return (
    <label className="theme-picker" title={'外观 · ' + choices[value]}>
      <Icon size={16} />
      <ChevronDown size={11} />
      <select
        aria-label="外观主题"
        value={value}
        onChange={(event) => {
          current = event.target.value as Preference
          apply()
          setValue(current)
          try {
            localStorage.setItem(storageKey, current)
          } catch {
            notify('本次已切换主题，但无法保存偏好。', 'warning')
          }
        }}
      >
        {Object.entries(choices).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}
