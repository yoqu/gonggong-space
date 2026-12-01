import { NavLink } from 'react-router'
import { useIsMobile } from '../../app/viewport'
import { t } from '../../i18n'
import { ShortcutContent } from '../../ui'

/** 主页 in the sidebar's shortcuts: a quiet place to start a task, away from the chats' messages. */
export function HomeRow() {
  const mobile = useIsMobile()
  return (
    <NavLink to={mobile ? '/home' : '/'} end className="pn-shortcut" data-testid="home-item">
      <ShortcutContent icon="house" label={t('主页')} detail="" />
    </NavLink>
  )
}
