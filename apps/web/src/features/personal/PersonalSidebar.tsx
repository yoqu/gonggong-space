import type { PersonalProjectDto } from '@gonggong/protocol'
import { useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate, useParams } from 'react-router'
import { useShellOverlay } from '../../app/AppShell'
import { useActivityMode } from '../../app/activityMode'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { Alert, Avatar, Button, EmptyState, Icon, IconButton, MenuButton, Presence, Spinner } from '../../ui'
import { useListGlide } from '../../ui/glide'
import { ActivityList } from '../activity/ActivityList'
import { useSettings } from '../settings/store'
import { ArchivedTasksModal } from './ArchivedTasksModal'
import { ModeSwitcher } from './ModeSwitcher'
import { readFoldedProjects, saveFoldedProjects } from './mode'
import { ProjectRow, TaskRow } from './PersonalSidebarRows'
import { ProjectDialog } from './ProjectDialog'
import { usePersonalStore } from './store'
import './personal.css'

export function PersonalSidebar({
  onBindMachine: _onBindMachine,
  onNewBot: _onNewBot,
  modeSwapped = false,
}: {
  onBindMachine?: () => void
  onNewBot?: (machineId?: string) => void
  modeSwapped?: boolean
}) {
  const { pathname } = useLocation()
  const { taskId } = useParams()
  const navigate = useNavigate()
  const me = useSession((s) => s.user)
  const meId = me?.id ?? ''
  const notifCount = useWorkspace((s) => s.notifCount)
  const openSearch = useShellOverlay((s) => s.set)
  const openSettings = useSettings((s) => s.open)
  const tools = useActivityMode((s) => s.tools)

  const projects = usePersonalStore((s) => s.projects)
  const tasks = usePersonalStore((s) => s.tasks)
  const archivedCount = usePersonalStore((s) => s.archivedCount)
  const loaded = usePersonalStore((s) => s.loaded)
  const loading = usePersonalStore((s) => s.loading)
  const error = usePersonalStore((s) => s.error)
  const activityOpen = usePersonalStore((s) => s.activityOpen)
  const setActivityOpen = usePersonalStore((s) => s.setActivityOpen)

  const [activeOnly, setActiveOnly] = useState(false)
  const [foldedIds, setFoldedIds] = useState<string[]>(() => readFoldedProjects(meId))
  const [projectDialog, setProjectDialog] = useState<{ open: boolean; project?: PersonalProjectDto | null }>({
    open: false,
  })
  const [archivedOpen, setArchivedOpen] = useState(false)

  const toggleFold = (projectId: string) => {
    const next = foldedIds.includes(projectId)
      ? foldedIds.filter((id) => id !== projectId)
      : [...foldedIds, projectId]
    setFoldedIds(next)
    saveFoldedProjects(meId, next)
  }

  const projectIds = new Set(projects.map((p) => p.id))
  const shownTasks = tasks.filter(
    (task) =>
      !activeOnly ||
      task.id === taskId ||
      task.status === 'running' ||
      task.status === 'awaiting' ||
      task.unreadCompleted,
  )
  const recentTasks = shownTasks.filter((task) => !task.projectId || !projectIds.has(task.projectId))
  const onStage = pathname === '/personal' || pathname === '/'

  const prevNotif = useRef(notifCount)
  const badgePop = useRef(false)
  if (notifCount > 0 && prevNotif.current === 0) badgePop.current = true
  else if (notifCount === 0) badgePop.current = false
  prevNotif.current = notifCount

  const prevActivityOpen = useRef(activityOpen)
  const activitySwapped = useRef(false)
  if (prevActivityOpen.current !== activityOpen) {
    prevActivityOpen.current = activityOpen
    activitySwapped.current = true
  }

  const glideOrder = shownTasks.map((x) => `${x.projectId ?? ''}:${x.id}`).join()
  const glide = useListGlide<HTMLDivElement>(
    glideOrder,
    '.personal-task__row[data-id]',
    '.personal-sidebar__scroll',
    activeOnly ? 'active' : 'all',
  )

  return (
    <div className="personal-sidebar">
      <div className="personal-sidebar__top">
        <ModeSwitcher />
        <button
          type="button"
          className="personal-sidebar__top-btn"
          aria-label={t('搜索 (⌘K)')}
          title={t('搜索 (⌘K)')}
          onClick={() => openSearch('search')}
        >
          <Icon name="search" size={14} />
        </button>
        <button
          type="button"
          className="personal-sidebar__top-btn"
          aria-label={t('仅看进行中与待处理')}
          title={t('仅看进行中与待处理')}
          aria-pressed={activeOnly}
          onClick={() => setActiveOnly((v) => !v)}
        >
          <Icon name="checklist" size={14} />
        </button>
      </div>

      <div className={cx('personal-sidebar__swap', modeSwapped && 'ui-fade-swap')}>
        <nav className="personal-sidebar__nav" aria-label={t('个人导航')}>
          <button
            type="button"
            className="personal-nav__row"
            aria-current={onStage && !activityOpen ? 'page' : undefined}
            onClick={() => {
              setActivityOpen(false)
              navigate('/personal')
            }}
          >
            <Icon name="plus" size={14} className="personal-nav__icon" />
            <span className="personal-nav__label">{t('新聊天')}</span>
          </button>

          <button
            type="button"
            className="personal-nav__row"
            aria-pressed={activityOpen}
            onClick={() => setActivityOpen(!activityOpen)}
          >
            <Icon name="bell" size={14} className="personal-nav__icon" />
            <span className="personal-nav__label">{t('动态')}</span>
            {notifCount > 0 ? (
              <span className="personal-nav__badge" data-pop={badgePop.current || undefined}>
                {notifCount > 99 ? '99+' : notifCount}
              </span>
            ) : null}
          </button>

          <NavLink to="/works" className="personal-nav__row" onClick={() => setActivityOpen(false)}>
            <Icon name="grid" size={14} className="personal-nav__icon" />
            <span className="personal-nav__label">{t('作品')}</span>
          </NavLink>

          <NavLink to="/market" className="personal-nav__row" onClick={() => setActivityOpen(false)}>
            <Icon name="plug" size={14} className="personal-nav__icon" />
            <span className="personal-nav__label">{t('插件')}</span>
          </NavLink>

          <MenuButton
            className="personal-nav__row"
            portal
            items={[
              { label: t('电脑与 Bot'), value: 'machines', icon: 'laptop' },
              {
                label: archivedCount > 0 ? t('已归档 ({n})', { n: archivedCount }) : t('已归档'),
                value: 'archived',
                icon: 'archive',
              },
            ]}
            onSelect={(value) => {
              if (value === 'machines') {
                setActivityOpen(false)
                navigate('/machines')
              } else if (value === 'archived') {
                setArchivedOpen(true)
              }
            }}
          >
            <Icon name="more" size={14} className="personal-nav__icon" />
            <span className="personal-nav__label">{t('更多')}</span>
          </MenuButton>
        </nav>

        {activityOpen ? (
          <div key="act" className={cx('personal-sidebar__swap', activitySwapped.current && 'ui-fade-swap')}>
            <div className="personal-sidebar__activity-bar">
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
            <ActivityList embedded />
          </div>
        ) : (
          <div
            key="list"
            className={cx('personal-sidebar__scroll', activitySwapped.current && 'ui-fade-swap')}
            ref={glide}
          >
            {!loaded && loading ? (
              <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}>
                <Spinner />
              </div>
            ) : (
              <>
                {error ? (
                  <div style={{ padding: '8px 4px' }}>
                    <Alert
                      variant="error"
                      title={t('对话列表加载失败')}
                      description={error}
                      retrying={loading}
                      onRetry={() => void usePersonalStore.getState().load({ force: true })}
                    />
                  </div>
                ) : null}
                {!loaded && error ? null : activeOnly && shownTasks.length === 0 ? (
                  <EmptyState
                    compact
                    title={t('没有进行中或待处理的对话')}
                    action={
                      <Button size="small" onClick={() => setActiveOnly(false)}>
                        {t('查看全部')}
                      </Button>
                    }
                  />
                ) : (
                  <>
                    <section className="personal-sidebar__sec" aria-label={t('项目')}>
                      <div className="personal-sidebar__sechead">
                        <span>{t('项目')}</span>
                        <button
                          type="button"
                          className="personal-sidebar__secbtn"
                          aria-label={t('新建项目')}
                          title={t('新建项目')}
                          onClick={() => setProjectDialog({ open: true, project: null })}
                        >
                          <Icon name="plus" size={13} />
                        </button>
                      </div>
                      {projects.map((project) => (
                        <ProjectRow
                          key={project.id}
                          project={project}
                          projects={projects}
                          tasks={shownTasks.filter((task) => task.projectId === project.id)}
                          folded={foldedIds.includes(project.id)}
                          onToggleFold={() => toggleFold(project.id)}
                          onEdit={() => setProjectDialog({ open: true, project })}
                          onNewChat={() => setActivityOpen(false)}
                        />
                      ))}
                    </section>

                    <section className="personal-sidebar__sec" aria-label={t('最近')}>
                      <div className="personal-sidebar__sechead">
                        <span>{t('最近')}</span>
                      </div>
                      {recentTasks.map((task) => (
                        <TaskRow key={task.id} task={task} projects={projects} />
                      ))}
                    </section>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {me ? (
        <footer className="personal-sidebar__foot">
          <Avatar name={me.name} src={me.avatar ?? undefined} size={22} />
          <span className="personal-sidebar__user">{me.name}</span>
          <IconButton size="small" variant="plain" title={t('设置')} onClick={() => openSettings()}>
            <Icon name="gear" size={14} />
          </IconButton>
        </footer>
      ) : null}

      <Presence>
        {projectDialog.open ? (
          <ProjectDialog
            open
            project={projectDialog.project}
            onClose={() => setProjectDialog({ open: false })}
          />
        ) : null}
      </Presence>

      <Presence>
        {archivedOpen ? <ArchivedTasksModal open onClose={() => setArchivedOpen(false)} /> : null}
      </Presence>
    </div>
  )
}
