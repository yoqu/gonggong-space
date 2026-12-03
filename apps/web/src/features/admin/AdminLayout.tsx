import { useRef } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { Icon, Logo, TableCardsOnNarrow, Toaster } from '../../ui'
import '../../ui/sidebar.css'
import { ADMIN_NAV } from './nav'
import { useActiveNavScroll } from './useActiveNavScroll'
import './admin.css'

/** 管理后台 shell: a flush Pane sidebar with settings-style tile icons (under 768px a scrolling tab row after a fixed 返回消息) beside the page. Members manage their own bots and machines in the chat UI. */
export function AdminLayout() {
  const user = useSession((s) => s.user)
  const { pathname } = useLocation()
  const scrollRef = useRef<HTMLDivElement>(null)
  useActiveNavScroll(scrollRef, pathname)
  if (user?.role !== 'sysadmin') return <Navigate to="/" replace />
  return (
    <div className="admin">
      <nav className="ui-sidebar admin__nav" aria-label={t('管理后台')}>
        <div className="admin__brand">
          <Logo size={20} />
          <span className="admin__product">{t('共工空间')}</span>
          <span className="admin__crumb">{t('管理后台')}</span>
        </div>
        <div ref={scrollRef} className="admin__nav-scroll">
          {ADMIN_NAV.map((g) => (
            <div key={g.head} className="ui-sidebar__section">
              <div className="ui-sidebar__title">{g.head}</div>
              {g.items.map((i) => (
                <NavLink key={i.path} to={`/admin/${i.path}`} className="ui-sidebar__item">
                  <span className="ui-sidebar__icon ui-sidebar__icon--tile" style={{ background: i.color }}>
                    <Icon name={i.icon} />
                  </span>
                  <span className="ui-sidebar__label">{i.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </div>
        <div className="ui-sidebar__section admin__back">
          <Link to="/" className="ui-sidebar__item">
            <span
              className="ui-sidebar__icon ui-sidebar__icon--tile"
              style={{ background: 'var(--accent-fill)' }}
            >
              <Icon name="bubble" />
            </span>
            <span className="ui-sidebar__label">{t('返回消息')}</span>
          </Link>
        </div>
      </nav>
      <main className="admin__main">
        <TableCardsOnNarrow value>
          <Outlet />
        </TableCardsOnNarrow>
      </main>
      <Toaster />
    </div>
  )
}

export function AdminIndex() {
  return <Navigate to={`/admin/${ADMIN_NAV[0]?.items[0]?.path}`} replace />
}
