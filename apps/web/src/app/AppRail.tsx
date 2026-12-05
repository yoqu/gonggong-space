import { useLocation, useNavigate } from 'react-router'
import { AccountMenu } from '../features/auth/AccountMenu'
import { useWorksShown } from '../features/works/WorksPage'
import { t } from '../i18n'
import { NavRail, type NavRailItem } from '../ui'
import { useActivityMode } from './activityMode'
import { useIsBuilder } from './builder'
import { isMachinesPath } from './MachineSidebar'
import { useSession } from './session'
import { useSidebarCollapse } from './sidebarCollapse'
import { useWorkbench } from './workbench'
import { alertCount, useWorkspace } from './workspace'

/**
 * Chat window NavRail (D12): 消息 / 作品 (with a creation plugin on) / 市场 / 沙盘 / 机器与 Bot / 管理后台 (sysadmin)
 * and the account menu. 动态 lives at the top of the 消息 sidebar; the 消息 badge is DM unread + 动态 count (same as
 * the tab title and team switcher).
 */
export function AppRail({ orientation = 'vertical' }: { orientation?: 'vertical' | 'horizontal' }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const machines = isMachinesPath(pathname)
  const works = isWorksPath(pathname)
  const market = isMarketPath(pathname)
  const factory = isFactoryPath(pathname)
  const worksShown = useWorksShown()
  const builder = useIsBuilder()
  const admin = useSession((s) => s.user?.role === 'sysadmin')
  const unread = useWorkspace((s) => s.groups.reduce((n, g) => n + alertCount(g), 0) + s.notifCount)
  const setActivity = useActivityMode((s) => s.set)
  const sidebarCollapsed = useSidebarCollapse((s) => s.collapsed)
  const workbenchFull = useWorkbench((s) => !!s.groupId && s.open && s.mode === 'full')
  const inChat = !machines && !works && !market && !factory
  const bar = orientation === 'horizontal'
  const canToggleSidebar = !bar && inChat
  const sidebarVisible = !workbenchFull && !sidebarCollapsed
  const items: NavRailItem[] = [
    {
      id: 'chat',
      label: t('消息'),
      icon: 'message',
      badge: unread,
      ...(canToggleSidebar
        ? {
            expanded: sidebarVisible,
            title: sidebarVisible ? t('收起会话列表') : t('展开会话列表'),
          }
        : {}),
    },
    // A hidden entry still shows, selected, while its page is opened directly.
    ...(worksShown || works ? [{ id: 'works', label: t('作品'), icon: 'grid' as const }] : []),
    { id: 'market', label: t('市场'), icon: 'tag' as const },
    { id: 'factory', label: t('沙盘'), icon: 'layers' as const },
    ...(builder || machines ? [{ id: 'machines', label: t('电脑与 Bot#nav'), icon: 'server' as const }] : []),
  ]
  const adminItems: NavRailItem[] = admin
    ? [{ id: 'admin', label: t('管理后台#nav'), icon: 'shield-check' }]
    : []
  const select = (id: string) => {
    if (id === 'admin') {
      setActivity(false)
      navigate('/admin')
    } else if (id === 'machines') {
      setActivity(false)
      if (!machines) navigate('/machines')
    } else if (id === 'works') {
      setActivity(false)
      if (!works) navigate('/works')
    } else if (id === 'market') {
      setActivity(false)
      if (!market) navigate('/market')
    } else if (id === 'factory') {
      setActivity(false)
      if (!factory) navigate('/sandbox')
    } else if (id === 'chat') {
      if (!inChat) {
        setActivity(false)
        navigate('/')
      } else if (!bar) {
        if (workbenchFull) {
          useWorkbench.getState().setMode('split')
          useSidebarCollapse.getState().setCollapsed(false)
        } else {
          useSidebarCollapse.getState().toggle()
        }
      }
    }
  }
  return (
    <NavRail
      orientation={orientation}
      items={bar ? [...items, ...adminItems] : items}
      footer={!bar && admin ? adminItems : undefined}
      selected={machines ? 'machines' : works ? 'works' : market ? 'market' : factory ? 'factory' : 'chat'}
      onSelect={select}
      trailing={<AccountMenu size={bar ? 24 : 32} align={bar ? 'end' : 'start'} placement="above" />}
    />
  )
}

export const isWorksPath = (pathname: string) => /^\/works(\/|$)/.test(pathname)
export const isMarketPath = (pathname: string) => /^\/market(\/|$)/.test(pathname)
export const isFactoryPath = (pathname: string) => /^\/sandbox(\/|$)/.test(pathname)
