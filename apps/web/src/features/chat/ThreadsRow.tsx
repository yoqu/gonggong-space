import { NavLink } from 'react-router'
import { t } from '../../i18n'
import { ShortcutContent } from '../../ui'
import { useThreadUnread, useThreadUnreadSync } from './threadUnread'

/** 话题: the threads I follow, bold while one has new replies; an @ in one counts in 动态, not here. */
export function ThreadsRow() {
  useThreadUnreadSync()
  const { unread } = useThreadUnread()
  const detail = unread ? t('{n} 个话题有新回复', { n: unread }) : t('我关注的话题')
  return (
    <NavLink to="/threads" className="pn-shortcut" data-testid="threads-item" title={detail}>
      <ShortcutContent icon="thread" label={t('话题#inbox')} detail={detail} bold={unread > 0} />
    </NavLink>
  )
}
