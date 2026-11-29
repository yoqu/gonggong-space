import {
  awaitsAction,
  type FeishuIdentityView,
  type NotificationDto,
  notificationView,
  type PermissionOption,
} from '@gonggong/protocol'
import { type AnimationEvent, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useWorkspace } from '../../app/workspace'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  type IconName,
  listTime,
  NoNotificationsArt,
  type PresenceState,
  Spinner,
  Tag,
  toast,
  useEscape,
  useFocusTrap,
  useLeaving,
  usePresence,
} from '../../ui'
import { useListGlide } from '../../ui/glide'
import type { AccessFocus } from '../bots/accessScope'
import { useBotDialog } from '../bots/dialogStore'
import { useSettings } from '../settings/store'
import { otherTeam } from '../teams/store'
import { PushAction } from './NotificationSettings'
import './notifications.css'
import { t } from '../../i18n'

const ICON: Record<NotificationDto['type'], { icon: IconName; color: string }> = {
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

/** Whether 飞书通知 is on, and a way to its setting; only once the account is linked to Feishu. */
function FeishuNotifyShortcut({ onClose }: { onClose: () => void }) {
  const { data } = useGet<FeishuIdentityView>('/me/feishu')
  const openSettings = useSettings((s) => s.open)
  const identity = data?.identity
  if (!identity) return null
  return (
    <div className="notif__feishu">
      <span>{identity.notify ? t('飞书通知已开启') : t('飞书通知未开启')}</span>
      <Button
        size="small"
        variant="plain"
        onClick={() => {
          onClose()
          openSettings('notifications')
        }}
      >
        {t('飞书通知设置')}
      </Button>
    </div>
  )
}

/**
 * 同意 / 拒绝 right in the notification: a bot share request, a request to join one of my groups, or a plugin asking to
 * run code on my machine (允许 / 拒绝). The settled notification arrives over realtime.
 */
function DecideActions({ n }: { n: NotificationDto }) {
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

/** Notification types decided right in the panel with DecideActions. */
const AUDIENCES: AccessFocus[] = ['owner', 'trusted', 'others']

const DECIDED_HERE = new Set<NotificationDto['type']>(['bot_share_request', 'join_request', 'plugin_trust'])

/**
 * 批准 / 拒绝 of an approval raised in a chat the owner is not in (someone's DM with a bot shared with them): there is
 * no card to decide on, so the notification carries the options. The settled notification arrives over realtime.
 */
function ApprovalActions({ n, onClose }: { n: NotificationDto; onClose: () => void }) {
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
            onClose()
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

/** Glass notification popover opened from the NavRail. */
export function NotificationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const presence = usePresence(open)
  return presence.mounted ? (
    <Panel state={presence.state} onAnimationEnd={presence.onAnimationEnd} onClose={onClose} />
  ) : null
}

function Panel({
  state,
  onAnimationEnd,
  onClose,
}: {
  state: PresenceState
  onAnimationEnd: (e: AnimationEvent) => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [items, setItems] = useState<NotificationDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  // Pushed since the panel opened: a list read while they arrived may predate them.
  const arrived = useRef<NotificationDto[]>([])
  const groups = useWorkspace((s) => s.groups)
  const outside = (n: NotificationDto) =>
    n.type === 'approval' &&
    !n.resolvedAt &&
    !!n.payload.options &&
    !groups.some((g) => g.id === n.payload.groupId)
  const panelRef = useRef<HTMLDivElement>(null)
  useEscape(onClose, state === 'open')
  useFocusTrap(panelRef, state === 'open')
  const { leaving, leave } = useLeaving()
  // Rows below a deleted one close the gap by gliding up instead of jumping when it unmounts.
  const glide = useListGlide<HTMLDivElement>(
    items?.map((n) => n.id).join() ?? '',
    '.notif__row[data-id]',
    '.notif__list',
  )
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set())
  const deletingRef = useRef<Set<string>>(new Set())
  const [bulkClearing, setBulkClearing] = useState<ReadonlySet<string>>(() => new Set())
  const bulkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (bulkTimer.current) clearTimeout(bulkTimer.current)
    },
    [],
  )
  const unread = items?.filter((n) => !n.readAt).length ?? 0

  const load = useCallback(() => {
    setFailed(false)
    api.get<NotificationDto[]>('/notifications').then(
      (list) => setItems([...arrived.current.filter((n) => !list.some((x) => x.id === n.id)), ...list]),
      () => setFailed(true),
    )
  }, [])

  useEffect(load, [load])

  useEffect(
    () =>
      realtime.subscribe((e) => {
        if (e.t === 'notification.new') {
          // Same scope as the list and the badge: this team's and platform-level ones.
          const n = e.notification
          if (otherTeam(n.teamId)) return
          arrived.current = [n, ...arrived.current]
          setItems((list) => list && [n, ...list.filter((x) => x.id !== n.id)])
        } else if (e.t === 'notification.resolved') {
          const done = new Map(e.notifications.map((n) => [n.id, n]))
          setItems((list) => list?.map((n) => done.get(n.id) ?? n) ?? null)
        }
      }),
    [],
  )

  // One bulk request at a time: a slow network must not turn repeated clicks into repeated requests.
  const [bulk, setBulk] = useState<'read' | 'clear' | null>(null)
  const bulkRef = useRef(false)
  const runBulk = async (kind: 'read' | 'clear', request: () => Promise<unknown>, failure: string) => {
    if (bulkRef.current) return false
    bulkRef.current = true
    setBulk(kind)
    try {
      await request()
      return true
    } catch (e) {
      toastError(e, failure)
      return false
    } finally {
      bulkRef.current = false
      setBulk(null)
    }
  }

  const readAll = async () => {
    if (!(await runBulk('read', () => api.post('/notifications/read-all'), t('标记已读失败')))) return
    const now = new Date().toISOString()
    setItems((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? now })) ?? null)
    useWorkspace.setState({ notifCount: 0 })
  }

  const clearRead = async () => {
    if (!(await runBulk('clear', () => api.del('/notifications/read'), t('清除已读失败')))) return
    const ids = new Set((items ?? []).filter((n) => n.readAt && !awaitsAction(n)).map((n) => n.id))
    const kept = (items ?? []).filter((n) => n.readAt && awaitsAction(n)).length
    if (kept)
      toast({ type: 'info', message: t('已清除 {n} 条，保留 {m} 条待处理的请求', { n: ids.size, m: kept }) })
    if (ids.size === 0) return
    // Bulk removal fades rows out together instead of collapsing each row's height one by one.
    setBulkClearing(ids)
    if (bulkTimer.current) clearTimeout(bulkTimer.current)
    bulkTimer.current = setTimeout(() => {
      bulkTimer.current = null
      setItems((list) => list?.filter((x) => !ids.has(x.id)) ?? null)
      setBulkClearing(new Set())
    }, 130)
  }

  const remove = async (n: NotificationDto) => {
    if (deletingRef.current.has(n.id)) return
    deletingRef.current.add(n.id)
    setDeleting(new Set(deletingRef.current))
    try {
      await api.del(`/notifications/${n.id}`)
    } catch (e) {
      deletingRef.current.delete(n.id)
      setDeleting(new Set(deletingRef.current))
      toastError(e, t('删除通知失败'))
      return
    }
    leave(n.id, () => {
      deletingRef.current.delete(n.id)
      setDeleting(new Set(deletingRef.current))
      setItems((list) => list?.filter((x) => x.id !== n.id) ?? null)
    })
    if (!n.readAt) useWorkspace.setState((s) => ({ notifCount: Math.max(0, s.notifCount - 1) }))
  }

  const open = (n: NotificationDto) => {
    if (!n.readAt) {
      useWorkspace.setState((s) => ({ notifCount: Math.max(0, s.notifCount - 1) }))
      void api.post(`/notifications/${n.id}/read`).catch(() => {})
    }
    onClose()
    navigate(notificationView(n, t.text).href)
  }

  return (
    <>
      {state === 'open' ? <div className="notif__backdrop" onClick={onClose} aria-hidden="true" /> : null}
      <div
        ref={panelRef}
        className="notif ui-popover"
        role="dialog"
        aria-modal="true"
        aria-label={t('通知')}
        data-state={state}
        onAnimationEnd={onAnimationEnd}
      >
        <div className="notif__head">
          <span className="notif__title">{t('通知')}</span>
          <Badge count={unread} />
          <span className="spacer" />
          {items?.length ? (
            <>
              <Button
                size="small"
                variant="plain"
                disabled={!!bulk || !items.some((n) => !n.readAt)}
                loading={bulk === 'read'}
                onClick={() => void readAll()}
              >
                {t('全部标为已读')}
              </Button>
              <Button
                size="small"
                variant="plain"
                disabled={!!bulk || !items.some((n) => n.readAt && !awaitsAction(n))}
                loading={bulk === 'clear'}
                title={t('待处理的请求不会随已读清除')}
                onClick={() => void clearRead()}
              >
                {t('清除已读')}
              </Button>
            </>
          ) : null}
        </div>
        <div className="notif__list" data-testid="notification-list" ref={glide}>
          {failed ? (
            <div className="notif__empty">
              <Alert variant="error" title={t('通知加载失败')} onRetry={load} />
            </div>
          ) : !items ? (
            <div className="notif__empty">
              <Spinner />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              compact
              illustration={<NoNotificationsArt />}
              title={t('暂无通知')}
              description={t('需要你审批或回答的事项会出现在这里。')}
            />
          ) : null}
          {failed
            ? null
            : items?.map((n) => {
                const v = notificationView(n, t.text)
                const { icon, color } = ICON[n.type]
                return (
                  <div
                    key={n.id}
                    data-id={n.id}
                    className={cx(
                      'notif__row',
                      leaving.has(n.id) && 'ui-leaving',
                      bulkClearing.has(n.id) && 'notif__row--bulk',
                    )}
                    data-new={arrived.current.some((x) => x.id === n.id) || undefined}
                  >
                    <div className="notif__row-inner">
                      <button
                        type="button"
                        className={cx(
                          'notif__item',
                          !n.readAt && 'notif__item--unread',
                          n.resolvedAt && 'notif__item--resolved',
                        )}
                        onClick={() => open(n)}
                      >
                        <span className="notif__icon" style={{ color }}>
                          <Icon name={icon} />
                        </span>
                        <div className="notif__body">
                          <div className="notif__line">
                            <span className="notif__type">{v.label}</span>
                            {n.resolvedAt ? <Tag>{t('已处理')}</Tag> : null}
                            <span className="spacer" />
                            <span className="notif__time">{listTime(n.createdAt)}</span>
                          </div>
                          <div className="notif__text" title={v.text}>
                            {v.text}
                          </div>
                          {v.group ? <div className="notif__group">{v.group}</div> : null}
                        </div>
                      </button>
                      {outside(n) ? <ApprovalActions n={n} onClose={onClose} /> : null}
                      {DECIDED_HERE.has(n.type) && !n.resolvedAt ? <DecideActions n={n} /> : null}
                      <IconButton
                        size="small"
                        variant="plain"
                        title={t('删除通知')}
                        className="notif__delete"
                        disabled={deleting.has(n.id)}
                        onClick={() => void remove(n)}
                      >
                        <Icon name="xmark" />
                      </IconButton>
                    </div>
                  </div>
                )
              })}
        </div>
        <div className="notif__foot">
          {t('只推送需要你操作的事项；模式切换、电脑落后等群级事件只在群内显示。')}
          <PushAction />
          <FeishuNotifyShortcut onClose={onClose} />
        </div>
      </div>
    </>
  )
}
