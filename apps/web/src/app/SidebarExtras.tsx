import type { ThreadUnreadDto } from '@gonggong/protocol'
import { useEffect } from 'react'
import { useThreadUnread } from '../features/chat/threadUnread'
import { escFree } from '../features/chat/unreadMark'
import { t } from '../i18n'
import { api } from '../lib/api'
import { AlertDialog, Icon, Presence, toast } from '../ui'
import { refreshNotifCount } from './workspace'

export function SetupGuide({
  bound,
  hasBot,
  chatted,
  onBindMachine,
  onNewBot,
  onNewGroup,
}: {
  bound: boolean
  hasBot: boolean
  chatted: boolean
  onBindMachine?: () => void
  onNewBot?: () => void
  onNewGroup?: () => void
}) {
  const steps = [
    {
      label: t('绑定新电脑'),
      hint: t('把一句话发给你的 Agent，它会自己接入'),
      done: bound,
      onClick: onBindMachine,
    },
    {
      label: t('新建 Bot'),
      hint: t('选择电脑上的 Claude Code、Codex 或 Gemini CLI'),
      done: hasBot,
      onClick: onNewBot,
    },
    {
      label: t('发起第一次对话'),
      hint: t('和 Bot 私聊，或拉上同事建群'),
      done: chatted,
      onClick: onNewGroup,
    },
  ]
  return (
    <section className="sidebar-guide" aria-label={t('开始使用')}>
      <div className="sidebar-guide__title">{t('开始使用')}</div>
      {steps.map((s, i) => (
        <button
          key={s.label}
          type="button"
          className="sidebar-guide__step"
          data-done={s.done || undefined}
          disabled={s.done}
          onClick={s.onClick}
        >
          <span className="sidebar-guide__mark">
            {s.done ? <Icon name="check" size={11} weight={2.4} /> : i + 1}
          </span>
          <span className="sidebar-guide__text">
            <span className="sidebar-guide__label">{s.label}</span>
            <span className="sidebar-guide__hint">{s.hint}</span>
          </span>
          {s.done ? null : <Icon name="chevron-right" size={13} className="sidebar__chevron" />}
        </button>
      ))}
    </section>
  )
}

/** Shift+Esc and the 未读 filter bar's 全部已读 action share one confirmation dialog. */
export function ReadAllDialog({
  open,
  onOpen,
  onClose,
}: {
  open: boolean
  onOpen: () => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !e.shiftKey || e.defaultPrevented || !escFree()) return
      e.preventDefault()
      onOpen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onOpen])
  const confirm = async () => {
    onClose()
    try {
      await api.post('/groups/read-all', {})
      void refreshNotifCount().catch(() => {})
      void api
        .get<ThreadUnreadDto>('/threads/unread')
        .then((d) => useThreadUnread.setState(d))
        .catch(() => {})
    } catch {
      toast({ type: 'error', message: t('操作失败，请重试') })
    }
  }
  return (
    <Presence>
      {open ? (
        <AlertDialog
          open
          title={t('全部标为已读？')}
          message={t('当前团队所有群的未读消息都会标为已读。')}
          onClose={onClose}
          actions={[
            { label: t('取消'), onClick: onClose },
            { label: t('全部标为已读'), variant: 'primary', onClick: () => void confirm() },
          ]}
        />
      ) : null}
    </Presence>
  )
}
