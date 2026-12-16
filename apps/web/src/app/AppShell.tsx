import { Suspense, useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router'
import { create } from 'zustand'
import { useQuietToasts } from '../features/activity/quietToasts'
import { BotDialogHost } from '../features/bots/BotDialogHost'
import { syncPush } from '../features/notifications/push'
import { ModeSwitcher } from '../features/personal/ModeSwitcher'
import { SettingsHost } from '../features/settings/SettingsHost'
import { useSettings } from '../features/settings/store'
import { TeamSwitcher, useMultiTeam } from '../features/teams/TeamSwitcher'
import { UpdateCards } from '../features/updates/UpdateCards'
import { t } from '../i18n'
import { cx } from '../lib/cx'
import { named } from '../lib/lazy'
import { useRealtimeStatus } from '../lib/realtime'
import { Icon, IconButton, Logo, Tabs, Toaster, Toolbar, ToolbarButton, ToolbarGroup } from '../ui'
import { isMarketPath, isWorksPath } from './AppRail'
import { useActivityMode } from './activityMode'
import { useSidebarCollapse } from './sidebarCollapse'
import { useIsMobile } from './viewport'
import { useWorkbench } from './workbench'
import { alertCount, useWorkspace } from './workspace'
import './shellbar.css'

const SearchOverlay = named(() => import('../features/search/SearchOverlay'), 'SearchOverlay')

type Overlay = 'search' | null

/** Which shell overlay is open; the controls live in the NavRail and sidebar, the overlays in AppShell. */
export const useShellOverlay = create<{ overlay: Overlay; set: (o: Overlay) => void }>()((set) => ({
  overlay: null,
  set: (overlay) => set({ overlay }),
}))

const cap = (n: number) => (n > 99 ? '99+' : String(n))

/** Compact toolbar row, search field (+ mode-local control) and 会话 / 动态 switcher at the top of the sidebar. */
export function ShellBar({
  onNewGroup,
  showModeTabs = false,
}: {
  onNewGroup?: () => void
  /** Primary 会话 / 动态 switcher and contextual search-row control (未读 filter in 会话, bulk/settings icons in 动态). */
  showModeTabs?: boolean
}) {
  const set = useShellOverlay((s) => s.set)
  const { pathname } = useLocation()
  const mobile = useIsMobile()
  const multiTeam = useMultiTeam()
  const activity = useActivityMode((s) => s.on)
  const setActivity = useActivityMode((s) => s.set)
  const onlyUnread = useActivityMode((s) => s.onlyUnread)
  const setOnlyUnread = useActivityMode((s) => s.setOnlyUnread)
  const tools = useActivityMode((s) => s.tools)
  const openSettings = useSettings((s) => s.open)
  const groups = useWorkspace((s) => s.groups)
  const dmUnread = groups.reduce((n, g) => n + alertCount(g), 0)
  const anyUnread = groups.some((g) => g.unread > 0 && g.notifyLevel !== 'off')
  const notifCount = useWorkspace((s) => s.notifCount)
  const onHome = pathname === '/home' || (!mobile && pathname === '/')
  const searchTrailing = !showModeTabs ? null : activity ? (
    <div className="activity__tools">
      {tools?.showBulk && tools.onReadAll ? (
        <IconButton
          size="small"
          variant="plain"
          title={t('全部标为已读')}
          disabled={tools.busy || !tools.canReadAll}
          onClick={tools.onReadAll}
        >
          <Icon name="check" />
        </IconButton>
      ) : null}
      {tools?.showBulk && tools.onClearRead ? (
        <IconButton
          size="small"
          variant="plain"
          title={t('清除已读')}
          disabled={tools.busy || !tools.canClearRead}
          onClick={tools.onClearRead}
        >
          <Icon name="trash" />
        </IconButton>
      ) : null}
      <IconButton
        size="small"
        variant="plain"
        title={t('通知设置')}
        onClick={() => openSettings('notifications')}
      >
        <Icon name="gear" />
      </IconButton>
    </div>
  ) : (
    <button
      type="button"
      className={cx(
        'shellbar__unread',
        anyUnread && 'shellbar__unread--any',
        onlyUnread && 'shellbar__unread--on',
      )}
      data-testid="unreads-item"
      aria-pressed={onlyUnread}
      aria-label={t('未读')}
      title={onlyUnread ? t('显示全部会话') : anyUnread ? t('只看有未读的会话') : t('没有未读消息')}
      disabled={!anyUnread && !onlyUnread}
      onClick={() => (anyUnread || onlyUnread) && setOnlyUnread(!onlyUnread)}
    >
      <span>{t('未读')}</span>
      {anyUnread && !onlyUnread ? <span className="shellbar__unread-dot" aria-hidden="true" /> : null}
    </button>
  )
  return (
    <div className={cx('shellbar', showModeTabs && activity && 'shellbar--activity')}>
      {showModeTabs ? (
        <div className="shellbar__modebar">
          <ModeSwitcher />
        </div>
      ) : null}
      <Toolbar
        leading={
          multiTeam ? (
            <Link
              to={mobile ? '/home' : '/'}
              className={cx('shellbar__home', onHome && 'shellbar__home--active')}
              aria-label={t('主页')}
              aria-current={onHome ? 'page' : undefined}
              title={t('回到主页')}
              data-testid="home-item"
              onClick={() => setActivity(false)}
            >
              <Logo size={20} />
            </Link>
          ) : (
            <Link
              to={mobile ? '/home' : '/'}
              className={cx('shellbar__brand', onHome && 'shellbar__brand--active')}
              aria-current={onHome ? 'page' : undefined}
              title={t('回到主页')}
              data-testid="home-item"
              onClick={() => setActivity(false)}
            >
              <Logo size={20} />
              <h1 className="shellbar__title">{t('共工空间')}</h1>
            </Link>
          )
        }
        scrolled={false}
      >
        <TeamSwitcher />
        <span className="spacer" />
        {onNewGroup ? (
          <ToolbarGroup>
            <ToolbarButton icon="plus" label={t('发起会话')} onClick={onNewGroup} />
          </ToolbarGroup>
        ) : null}
      </Toolbar>
      <div className="shellbar__searchrow">
        <button
          type="button"
          className="shellbar__search"
          aria-label={t('搜索会话、消息、文件、运行')}
          onClick={() => set('search')}
        >
          <Icon name="search" size={13} weight={1.7} />
          <span className="shellbar__placeholder">{t('搜索')}</span>
          {mobile ? null : (
            <kbd className="shellbar__kbd">
              {/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'}
            </kbd>
          )}
        </button>
        {searchTrailing}
      </div>
      {showModeTabs ? (
        <div className="shellbar__modes">
          <Tabs
            size="sm"
            aria-label={t('切换会话与动态')}
            value={activity ? 'activity' : 'chats'}
            onChange={(v) => setActivity(v === 'activity')}
            items={[
              {
                value: 'chats',
                label: (
                  <span className="shellbar__mode-label">
                    <span>{t('会话#tab')}</span>
                    {dmUnread > 0 ? <span className="shellbar__count">{cap(dmUnread)}</span> : null}
                  </span>
                ),
              },
              {
                value: 'activity',
                label: (
                  <span className="shellbar__mode-label">
                    <span>{t('动态')}</span>
                    {notifCount > 0 ? (
                      <span className="shellbar__count shellbar__count--alert">{cap(notifCount)}</span>
                    ) : null}
                  </span>
                ),
              },
            ]}
          />
        </div>
      ) : null}
    </div>
  )
}

/** True once a connection that had been open is lost, until it reopens. */
function useConnectionLost() {
  const status = useRealtimeStatus()
  const [wasOpen, setWasOpen] = useState(false)
  if (status === 'open' && !wasOpen) setWasOpen(true)
  return wasOpen && status !== 'open'
}

/** Keeps this browser's push subscription on the logged-in account; failures only mean no browser push. */
function usePushSync() {
  useEffect(() => {
    syncPush().catch((e: Error) => console.warn('push subscription sync failed:', e))
  }, [])
}

/** The 消息 and 动态 badges added up in the tab title (they never overlap), so a background tab shows there is something new. */
function useTitleCount() {
  const n = useWorkspace((s) => s.groups.reduce((n, g) => n + alertCount(g), 0) + s.notifCount)
  useEffect(() => {
    const base = t('共工空间')
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base
    return () => {
      document.title = base
    }
  }, [n])
}

/** First tab stop: skips the rail and the conversation list straight to the open page. */
function SkipLink() {
  return (
    <button
      type="button"
      className="app__skip"
      onClick={() => {
        const main = document.getElementById('main')
        if (!main) return
        // Focusable only for this jump, so clicks inside the page never land focus on it.
        main.tabIndex = -1
        main.focus()
        main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true })
      }}
    >
      {t('跳到主要内容')}
    </button>
  )
}

export function AppShell() {
  const mobile = useIsMobile()
  const { pathname } = useLocation()
  const sidebarCollapsed = useSidebarCollapse((s) => s.collapsed)
  const benchFull = useWorkbench((s) => s.open && s.mode === 'full')
  const sidebarHidden = sidebarCollapsed || benchFull || isMarketPath(pathname) || isWorksPath(pathname)
  const { overlay, set } = useShellOverlay()
  const lost = useConnectionLost()
  // Loaded on the first open, then kept mounted so closing still plays its exit animation.
  const [searchUsed, setSearchUsed] = useState(false)
  if (overlay === 'search' && !searchUsed) setSearchUsed(true)
  usePushSync()
  useTitleCount()
  useQuietToasts()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        set(useShellOverlay.getState().overlay === 'search' ? null : 'search')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      set(null)
    }
  }, [set])
  const close = () => set(null)
  return (
    <div className="app">
      <SkipLink />
      {lost && (mobile || sidebarHidden) ? (
        <div className="app__offline" role="status">
          {t('连接已断开，正在重连…')}
        </div>
      ) : null}
      <div className="app__body">
        <Outlet />
      </div>
      {searchUsed ? (
        <Suspense fallback={null}>
          <SearchOverlay open={overlay === 'search'} onClose={close} />
        </Suspense>
      ) : null}
      <SettingsHost />
      <BotDialogHost />
      <Toaster />
      <UpdateCards />
    </div>
  )
}
