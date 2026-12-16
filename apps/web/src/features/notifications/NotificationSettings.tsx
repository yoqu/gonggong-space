import {
  DEFAULT_UNREAD_EXPIRY_DAYS,
  type FeishuIdentityView,
  type GroupDto,
  type NotifyPrefs,
  type ThreadUnreadDto,
} from '@gonggong/protocol'
import { useState } from 'react'
import { useLocation } from 'react-router'
import { useSession } from '../../app/session'
import { refreshNotifCount, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt, toastError } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import { Alert, Button, GroupBox, GroupRow, Input, Select, Switch, toast } from '../../ui'
import { useAuthOptions } from '../auth/options'
import { useThreadUnread } from '../chat/threadUnread'
import { feishuStartUrl } from '../feishu/login'
import { saveNotifyPrefs } from './dnd'
import { enablePush, type PushState, pushState } from './push'

/** 「开启浏览器通知」, or where this browser's permission stands. */
export function PushAction() {
  const [state, setState] = useState<PushState>(pushState)
  const [busy, setBusy] = useState(false)
  if (state === 'unsupported') return null
  if (state === 'granted') return <span>{t('浏览器通知已开启')}</span>
  if (state === 'denied') return <span>{t('浏览器通知已被禁止，请在浏览器设置中允许')}</span>
  return (
    <Button
      size="small"
      variant="plain"
      loading={busy}
      disabled={busy}
      onClick={() => {
        if (busy) return
        setBusy(true)
        void enablePush()
          .then(setState, (e: Error) =>
            toast({ type: 'error', title: t('开启浏览器通知失败'), message: e.message }),
          )
          .finally(() => setBusy(false))
      }}
    >
      {t('开启浏览器通知')}
    </Button>
  )
}

/** 设置 · 通知: where notifications that need you are delivered besides the in-app center. */
export function NotificationSettings() {
  return (
    <GroupBox>
      {pushState() === 'unsupported' ? null : (
        <GroupRow label={t('浏览器通知')}>
          <PushAction />
        </GroupRow>
      )}
      <FeishuNotifyRow />
      <QuietHoursRow />
      <UnreadExpiryRow />
    </GroupBox>
  )
}

/** Historical unread messages and notifications older than this window stop reminding. */
function UnreadExpiryRow() {
  const days = useSession((s) => s.tenancy?.notifyPrefs?.unreadExpireDays ?? DEFAULT_UNREAD_EXPIRY_DAYS)
  const [busy, setBusy] = useState(false)
  const options = [
    { value: '3', label: t('{n} 天', { n: 3 }) },
    { value: '7', label: t('{n} 天', { n: 7 }) },
    { value: '14', label: t('{n} 天', { n: 14 }) },
    { value: '30', label: t('{n} 天', { n: 30 }) },
    { value: '0', label: t('不限#expiry') },
  ]
  const change = async (value: string) => {
    const unreadExpireDays = Number(value)
    if (busy || Number.isNaN(unreadExpireDays)) return
    setBusy(true)
    try {
      await attempt(() => saveNotifyPrefs({ unreadExpireDays }))
      await Promise.all([
        refreshNotifCount().catch(() => {}),
        api
          .get<GroupDto[]>('/groups')
          .then((groups) => useWorkspace.setState({ groups }))
          .catch(() => {}),
        api
          .get<ThreadUnreadDto>('/threads/unread')
          .then((d) => useThreadUnread.setState(d))
          .catch(() => {}),
      ])
    } finally {
      setBusy(false)
    }
  }
  return (
    <GroupRow label={t('历史提醒时效')} description={t('超过此时长的历史未读消息与通知不再提醒')}>
      <Select
        label={t('历史提醒时效')}
        options={options}
        value={String(days)}
        disabled={busy}
        onChange={(v) => void change(v)}
      />
    </GroupRow>
  )
}

/** 免打扰时段: every day in this window nothing is pushed; notifications still wait in the list. */
function QuietHoursRow() {
  const quiet = useSession((s) => s.tenancy?.notifyPrefs?.quietHours ?? null)
  const [busy, setBusy] = useState(false)
  const save = async (quietHours: NotifyPrefs['quietHours']) => {
    if (busy) return
    setBusy(true)
    try {
      await attempt(() => saveNotifyPrefs({ quietHours }))
    } finally {
      setBusy(false)
    }
  }
  const set = (patch: { start?: string; end?: string }) =>
    quiet && void save({ ...quiet, ...patch, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  return (
    <GroupRow label={t('免打扰时段')} description={t('每天这段时间不推送浏览器和飞书通知，通知列表照常记录')}>
      <span className="gs-value-line">
        {quiet ? (
          <>
            <Input
              aria-label={t('开始时间')}
              type="time"
              value={quiet.start}
              disabled={busy}
              onChange={(e) => e.target.value && set({ start: e.target.value })}
            />
            <span>{t('至')}</span>
            <Input
              aria-label={t('结束时间')}
              type="time"
              value={quiet.end}
              disabled={busy}
              onChange={(e) => e.target.value && set({ end: e.target.value })}
            />
          </>
        ) : null}
        <Switch
          aria-label={t('免打扰时段')}
          checked={!!quiet}
          loading={busy}
          disabled={busy}
          onChange={(on) =>
            void save(
              on
                ? { start: '22:00', end: '08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }
                : null,
            )
          }
        />
      </span>
    </GroupRow>
  )
}

function FeishuNotifyRow() {
  const options = useAuthOptions()
  const { data, error, reload } = useGet<FeishuIdentityView>('/me/feishu')
  const [busy, setBusy] = useState(false)
  const { pathname, search } = useLocation()
  const identity = data?.identity ?? null
  if (error) {
    return (
      <GroupRow label={t('飞书通知')}>
        <Alert variant="error" description={t('飞书通知状态加载失败')} onRetry={reload} />
      </GroupRow>
    )
  }
  if (!data || (!identity && !options?.feishuLogin)) return null
  return (
    <GroupRow
      label={t('飞书通知')}
      description={
        identity
          ? t('需要你处理的通知同时以卡片发到飞书，由「共工」应用私聊你；正在查看的群不重复发')
          : t('绑定飞书账号后可开启')
      }
    >
      <span className="gs-value-line">
        {identity ? null : (
          <a className="ui-btn ui-btn--small feishu-login" href={feishuStartUrl(pathname + search, 'link')}>
            {t('绑定飞书')}
          </a>
        )}
        <Switch
          aria-label={t('飞书通知')}
          checked={identity?.notify ?? false}
          loading={busy}
          disabled={!identity || busy}
          onChange={(notify) => {
            if (busy) return
            setBusy(true)
            void api
              .put('/me/feishu/notify', { notify })
              .then(reload, toastError)
              .finally(() => setBusy(false))
          }}
        />
      </span>
    </GroupRow>
  )
}
