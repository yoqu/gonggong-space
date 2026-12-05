import type { NotificationDto, PermissionOption } from '@gonggong/protocol'
import { useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { Button, Icon, IconButton, type IconName, MenuButton, Presence, toast } from '../../ui'
import type { AccessFocus } from '../bots/accessScope'
import { useBotDialog } from '../bots/dialogStore'
import { RemindDialog } from '../saved/SaveMenu'
import { remindPresets, savedApi } from '../saved/store'

export const ICON: Record<NotificationDto['type'], { icon: IconName; color: string }> = {
  approval: { icon: 'shield-warning', color: 'var(--system-orange)' },
  question: { icon: 'bubble-question', color: 'var(--system-indigo)' },
  offline_expired: { icon: 'wifi', color: 'var(--system-orange)' },
  chain_done: { icon: 'link', color: 'var(--system-gray)' },
  bot_confirm: { icon: 'bot', color: 'var(--system-orange)' },
  bot_shared: { icon: 'bot', color: 'var(--system-blue)' },
  repo_access: { icon: 'git-branch', color: 'var(--system-red)' },
  schedule_paused: { icon: 'clock', color: 'var(--system-orange)' },
  sync_drift: { icon: 'arrow-clockwise', color: 'var(--system-orange)' },
  sync_conflict: { icon: 'exclamation-circle', color: 'var(--system-red)' },
  mention: { icon: 'at', color: 'var(--system-blue)' },
  bot_share_request: { icon: 'person-add', color: 'var(--system-orange)' },
  bot_share_decided: { icon: 'bot', color: 'var(--system-blue)' },
  git_operation_request: { icon: 'git-branch', color: 'var(--system-orange)' },
  install_request: { icon: 'download', color: 'var(--system-orange)' },
  install_request_decided: { icon: 'download', color: 'var(--system-blue)' },
  listing_reviewed: { icon: 'shield-check', color: 'var(--system-green)' },
  listing_submitted: { icon: 'checklist', color: 'var(--system-orange)' },
  listing_banned: { icon: 'shield-warning', color: 'var(--system-red)' },
  listing_upgraded: { icon: 'arrow-clockwise', color: 'var(--system-blue)' },
  join_request: { icon: 'person-add', color: 'var(--system-orange)' },
  join_decided: { icon: 'person-add', color: 'var(--system-blue)' },
  reminder: { icon: 'bookmark', color: 'var(--system-indigo)' },
  plugin_trust: { icon: 'plug', color: 'var(--system-orange)' },
  connector_expiring: { icon: 'plug', color: 'var(--system-orange)' },
  link_request: { icon: 'link', color: 'var(--system-orange)' },
}

/**
 * 同意 / 拒绝 right in the notification: a bot share request, a request to join one of my groups, or a plugin asking to
 * run code on my machine (允许 / 拒绝). The settled notification arrives over realtime.
 */
export function DecideActions({ n }: { n: NotificationDto }) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const p = n.payload
  const send = (approve: boolean) =>
    n.type === 'plugin_trust'
      ? api.put(`/machines/${p.machineId}/plugin-trusts/${p.trustId}`, { allow: approve })
      : api.post(
          `/${n.type === 'join_request' ? 'join-requests' : 'share-requests'}/${p.requestId}/${approve ? 'approve' : 'reject'}`,
          {},
        )
  const decide = async (verb: 'approve' | 'reject') => {
    setBusy(verb)
    try {
      await send(verb === 'approve')
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="notif__actions">
      <Button
        size="small"
        variant="primary"
        loading={busy === 'approve'}
        disabled={!!busy}
        onClick={() => void decide('approve')}
      >
        {n.type === 'plugin_trust' ? t('允许') : t('同意')}
      </Button>
      <Button
        size="small"
        loading={busy === 'reject'}
        disabled={!!busy}
        onClick={() => void decide('reject')}
      >
        {t('拒绝#reject')}
      </Button>
    </div>
  )
}

const AUDIENCES: AccessFocus[] = ['owner', 'trusted', 'others']

/** Notification types decided right in their row with DecideActions. */
export const DECIDED_HERE = new Set<NotificationDto['type']>([
  'bot_share_request',
  'join_request',
  'plugin_trust',
])

/**
 * 批准 / 拒绝 of an approval raised in a chat the owner is not in (someone's DM with a bot shared with them): there is
 * no card to decide on, so the notification carries the options. The settled notification arrives over realtime.
 */
export function ApprovalActions({ n, onClose }: { n: NotificationDto; onClose?: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const bots = useWorkspace((s) => s.bots)
  const botId = typeof n.payload.botId === 'string' ? n.payload.botId : null
  const hasBot = !!botId && bots.some((b) => b.id === botId)
  const options = (n.payload.options ?? []) as PermissionOption[]
  const allow = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always')
  const reject =
    options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind === 'reject_always')
  const decide = async (o: PermissionOption) => {
    setBusy(o.optionId)
    try {
      await api.post(`/runs/${n.payload.runId}/approvals/${n.payload.approvalId}`, { optionId: o.optionId })
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="notif__actions">
      {allow ? (
        <Button
          size="small"
          variant="primary"
          loading={busy === allow.optionId}
          disabled={!!busy}
          onClick={() => void decide(allow)}
        >
          {t('批准')}
        </Button>
      ) : null}
      {reject ? (
        <Button
          size="small"
          loading={busy === reject.optionId}
          disabled={!!busy}
          onClick={() => void decide(reject)}
        >
          {t('拒绝#reject')}
        </Button>
      ) : null}
      {hasBot && botId ? (
        <IconButton
          size="small"
          variant="plain"
          title={t('调整权限设置')}
          onClick={() => {
            onClose?.()
            useBotDialog.getState().open({
              botId,
              tab: 'access',
              groupId: typeof n.payload.groupId === 'string' ? n.payload.groupId : undefined,
              focus: AUDIENCES.find((x) => x === n.payload.audience),
            })
          }}
        >
          <Icon name="gear" size={14} />
        </IconButton>
      ) : null}
    </div>
  )
}

/** Inline 完成 / 改期 actions on a due 稍后 reminder right inside 动态. */
export function ReminderActions({ n, onSettled }: { n: NotificationDto; onSettled?: () => void }) {
  const messageId = typeof n.payload.messageId === 'string' ? n.payload.messageId : null
  const [busy, setBusy] = useState(false)
  const [custom, setCustom] = useState(false)
  if (!messageId) return null
  const complete = async () => {
    setBusy(true)
    try {
      const ok = await savedApi.done(messageId, true)
      if (ok) {
        onSettled?.()
        toast({
          type: 'success',
          message: t('已完成'),
          action: { label: t('撤销#undo'), onClick: () => void savedApi.done(messageId, false) },
        })
      }
    } finally {
      setBusy(false)
    }
  }
  const snooze = async (at: Date | null) => {
    setBusy(true)
    try {
      const ok = await savedApi.save(messageId, at)
      if (ok) {
        onSettled?.()
        toast({ type: 'success', message: t('已更新提醒') })
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="notif__actions">
      <Button size="small" variant="primary" loading={busy} disabled={busy} onClick={() => void complete()}>
        {t('完成')}
      </Button>
      <MenuButton
        className="ui-btn ui-btn--small"
        portal
        disabled={busy}
        items={remindPresets().map((p) => ({ value: p.value, label: p.label }))}
        onSelect={(v) => {
          if (v === 'remind:custom') setCustom(true)
          else void snooze(remindPresets().find((p) => p.value === v)?.at ?? null)
        }}
      >
        {t('改期')}
      </MenuButton>
      <Presence>
        {custom ? <RemindDialog onPick={(at) => void snooze(at)} onClose={() => setCustom(false)} /> : null}
      </Presence>
    </div>
  )
}
