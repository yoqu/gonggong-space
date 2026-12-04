import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { AlertDialog, Presence, ShortcutContent, toast } from '../../ui'
import { escFree } from './unreadMark'

/** 未读: narrows the conversation list to what has unread messages; bold while any has, never a count. */
export function UnreadsRow({ on, any, onToggle }: { on: boolean; any: boolean; onToggle: () => void }) {
  return (
    <>
      <button
        type="button"
        className="pn-shortcut"
        data-testid="unreads-item"
        aria-pressed={on}
        // Nothing unread, nothing to narrow to; it stays reachable to say so.
        onClick={() => (any || on) && onToggle()}
      >
        <ShortcutContent
          icon="tray"
          label={t('未读')}
          detail={any ? t('只看有未读的会话') : t('没有未读消息')}
          bold={any}
        />
      </button>
      <ReadAllShortcut />
    </>
  )
}

/** Shift+Esc: every group of the team read, after a confirmation. */
function ReadAllShortcut() {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !e.shiftKey || e.defaultPrevented || !escFree()) return
      e.preventDefault()
      setAsking(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const confirm = async () => {
    setAsking(false)
    try {
      await api.post('/groups/read-all', {})
    } catch {
      toast({ type: 'error', message: t('操作失败，请重试') })
    }
  }
  return (
    <Presence>
      {asking ? (
        <AlertDialog
          open
          title={t('全部标为已读？')}
          message={t('当前团队所有群的未读消息都会标为已读。')}
          onClose={() => setAsking(false)}
          actions={[
            { label: t('取消'), onClick: () => setAsking(false) },
            { label: t('全部标为已读'), variant: 'primary', onClick: () => void confirm() },
          ]}
        />
      ) : null}
    </Presence>
  )
}
