import { NavLink } from 'react-router'
import { t } from '../../i18n'
import { ShortcutContent } from '../../ui'
import { useSaved, useSavedSync } from './store'

/** 稍后 in the sidebar: a dot once reminders have fired; the reminders themselves count in 动态. */
export function LaterRow() {
  useSavedSync()
  const { ids, due } = useSaved()
  const detail = due
    ? t('{n} 条提醒到期', { n: due })
    : ids.size
      ? t('{n} 条进行中', { n: ids.size })
      : t('收藏的消息与提醒')
  return (
    <NavLink to="/later" className="pn-shortcut" data-testid="later-item" title={detail}>
      <ShortcutContent icon="bookmark" label={t('稍后')} detail={detail} bold={due > 0} />
    </NavLink>
  )
}
