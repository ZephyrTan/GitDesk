import { invoke, isTauri } from '@tauri-apps/api/core'

export async function copyFeedback(text: string) {
  if (isTauri()) await invoke('copy_notes', { text })
  else await navigator.clipboard.writeText(text)
}
