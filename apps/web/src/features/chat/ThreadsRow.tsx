import { NavLink } from 'react-router'
import { t } from '../../i18n'
import { ShortcutContent } from '../../ui'
import { useThreadUnread, useThreadUnreadSync } from './threadUnread'

/** 话题: the threads I follow. Only an @ in one shows a count; new replies alone just say so (plan 话题). */
export function ThreadsRow() {
  useThreadUnreadSync()
  const { unread, mentioned } = useThreadUnread()
  const detail = unread ? t('{n} 个话题有新回复', { n: unread }) : t('我关注的话题')
  return (
    <NavLink to="/threads" className="pn-shortcut" data-testid="threads-item" title={detail}>
      <ShortcutContent
        icon="thread"
        label={t('话题#inbox')}
        detail={detail}
        count={mentioned}
        bold={unread > 0}
      />
    </NavLink>
  )
}
