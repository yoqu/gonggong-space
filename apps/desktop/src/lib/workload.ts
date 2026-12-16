import { t } from '../i18n'
import type { QuitWorkload } from '../ipc'

export function workloadTotal(w: QuitWorkload): number {
  return w.runs + w.terminals + w.services + w.previews
}

export function workloadSummaryText(w: QuitWorkload): string {
  const parts: string[] = []
  if (w.runs > 0) parts.push(t('{n} 个任务', { n: w.runs }))
  if (w.terminals > 0) parts.push(t('{n} 个网页终端', { n: w.terminals }))
  if (w.services > 0) parts.push(t('{n} 个托管服务', { n: w.services }))
  if (w.previews > 0) parts.push(t('{n} 个预览', { n: w.previews }))
  return parts.join(' · ')
}
