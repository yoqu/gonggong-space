import type { RunStatus } from '@gonggong/protocol'
import { t } from '../../i18n'
import type { MascotAction } from '../../ui'

/** What a bot's mascot acts out in a run card's step line; null keeps the status icon. */
export function runMascot(
  status: RunStatus,
  streaming: boolean,
): { action: MascotAction; label: string } | null {
  switch (status) {
    case 'running':
      return streaming ? { action: 'type', label: t('正在回复') } : { action: 'carry', label: t('正在工作') }
    case 'queued':
      return { action: 'wait', label: t('排队中') }
    case 'awaiting_approval':
      return { action: 'raise', label: t('等待审批') }
    case 'awaiting_answer':
      return { action: 'ask', label: t('等待回答') }
    default:
      return null
  }
}

/** A step is a display title, so only recognize explicit read/search verbs. */
export function taskAction(action: MascotAction, step: string, delegating: boolean) {
  if (action !== 'carry') return action
  if (delegating) return 'coordinate'
  if (
    /^(?:读取|查找|搜索|检索|浏览|查看|read(?:ing)?\b|search(?:ing)?\b|grep\b|glob\b)/i.test(step.trimStart())
  )
    return 'inspect'
  return 'build'
}
