import { notify } from './toast'
import { invoke, isTauri } from '@tauri-apps/api/core'

export async function copyFeedback(text: string, message: string) {
  try {
    if (isTauri()) await invoke('copy_notes', { text })
    else await navigator.clipboard.writeText(text)
  } catch (e) {
    notify('复制失败，请重试或手动复制', 'error', 'clipboard')
    throw e
  }
  notify(message, 'success', 'clipboard')
}
