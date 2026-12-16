import type { PersonalProjectDto, PersonalTaskDto } from '@gonggong/protocol'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate, useParams } from 'react-router'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { storedTeam } from '../../lib/team'
import { ConfirmActionDialog, Icon, Presence, PullDownButton, toast } from '../../ui'
import { readLastProject, useShellMode } from './mode'
import { usePersonalStore } from './store'

export function TaskStatusDot({ task }: { task: PersonalTaskDto }) {
  const active =
    task.status === 'awaiting' ||
    task.status === 'running' ||
    task.status === 'failed' ||
    task.unreadCompleted
  const prevActive = useRef(active)
  const freshRef = useRef(false)
  if (active && !prevActive.current) freshRef.current = true
  else if (!active) freshRef.current = false
  prevActive.current = active
  const fresh = freshRef.current || undefined

  if (task.status === 'awaiting') {
    return (
      <span
        className="personal-status-dot"
        data-status="awaiting"
        data-fresh={fresh}
        role="img"
        aria-label={t('待处理')}
        title={t('待处理')}
      />
    )
  }
  if (task.status === 'running') {
    return (
      <span
        className="personal-status-dot"
        data-status="running"
        data-fresh={fresh}
        role="img"
        aria-label={t('运行中')}
        title={t('运行中')}
      />
    )
  }
  if (task.status === 'failed') {
    return (
      <span
        className="personal-status-dot"
        data-status="failed"
        data-fresh={fresh}
        role="img"
        aria-label={t('执行失败')}
        title={t('执行失败')}
      />
    )
  }
  if (task.unreadCompleted) {
    return (
      <span
        className="personal-status-dot"
        data-status="unread-completed"
        data-fresh={fresh}
        role="img"
        aria-label={t('已完成')}
        title={t('已完成')}
      />
    )
  }
  return null
}

export function TaskRow({
  task,
  projects,
  reveal = false,
  onSelect,
}: {
  task: PersonalTaskDto
  projects: PersonalProjectDto[]
  reveal?: boolean
  onSelect?: () => void
}) {
  const { taskId } = useParams()
  const navigate = useNavigate()
  const current = taskId === task.id
  const title = task.group.name || t('新对话')
  const [renaming, setRenaming] = useState(false)
  const wasRenamingRef = useRef(false)
  const swapBack = wasRenamingRef.current && !renaming
  if (renaming) wasRenamingRef.current = true
  const [renamingBusy, setRenamingBusy] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [draft, setDraft] = useState(title)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const composingRef = useRef(false)
  const savingRef = useRef(false)
  const renameCancelRef = useRef(false)
  const archivingRef = useRef(false)
  const renameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (renaming) renameRef.current?.focus()
  }, [renaming])

  const submitRename = async () => {
    if (savingRef.current || renameCancelRef.current) return
    const trimmed = draft.trim()
    if (!trimmed || trimmed === title) {
      setDraft(title)
      setRenaming(false)
      return
    }
    savingRef.current = true
    setRenamingBusy(true)
    try {
      await usePersonalStore.getState().updateTask(task.id, { title: trimmed })
      setRenaming(false)
    } catch (e) {
      toastError(e)
    } finally {
      savingRef.current = false
      setRenamingBusy(false)
    }
  }

  const onRenameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (
      composingRef.current ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent.keyCode === 229
    ) {
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      void submitRename()
    } else if (e.key === 'Escape' && !savingRef.current) {
      e.preventDefault()
      renameCancelRef.current = true
      setRenaming(false)
      setDraft(title)
    }
  }

  const onMenu = (value: string) => {
    if (value === 'rename') {
      renameCancelRef.current = false
      setDraft(title)
      setRenaming(true)
    } else if (value === 'archive') {
      if (archivingRef.current) return
      archivingRef.current = true
      setArchiving(true)
      void usePersonalStore
        .getState()
        .updateTask(task.id, { archived: true })
        .then(() => {
          if (current) navigate('/personal')
          toast({
            type: 'success',
            message: t('已归档对话「{name}」', { name: title }),
            action: {
              label: t('撤销#undo'),
              onClick: () =>
                void usePersonalStore.getState().updateTask(task.id, { archived: false }).catch(toastError),
            },
          })
        })
        .catch(toastError)
        .finally(() => {
          archivingRef.current = false
          setArchiving(false)
        })
    } else if (value === 'delete') {
      setConfirmDelete(true)
    } else if (value.startsWith('project:')) {
      const pid = value.slice('project:'.length) || null
      void usePersonalStore.getState().updateTask(task.id, { projectId: pid }).catch(toastError)
    }
  }

  return (
    <div
      className="personal-task__row"
      data-id={`task:${task.id}`}
      data-reveal={reveal || undefined}
      data-current={current || undefined}
      data-testid={`task-item-${task.id}`}
    >
      {renaming ? (
        <input
          ref={renameRef}
          className="personal-task__rename"
          aria-label={t('对话名称')}
          disabled={renamingBusy}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onKeyDown={onRenameKey}
          onBlur={() => void submitRename()}
        />
      ) : (
        <>
          <NavLink
            to={`/tasks/${task.id}`}
            className="personal-task__link"
            data-swap={swapBack || undefined}
            title={title}
            onClick={onSelect}
          >
            <TaskStatusDot task={task} />
            <span className="personal-task__title">{title}</span>
          </NavLink>
          <div className="personal-task__actions">
            <PullDownButton
              icon="more"
              size="small"
              variant="plain"
              indicator={false}
              align="end"
              portal
              aria-label={t('{name} 对话操作', { name: title })}
              items={[
                { label: t('重命名'), value: 'rename', icon: 'textformat' },
                ...(projects.length > 0 || task.projectId
                  ? [
                      {
                        label: t('移至项目'),
                        icon: 'folder' as const,
                        submenu: [
                          ...projects.map((p) => ({
                            label: p.name,
                            value: `project:${p.id}`,
                            checked: task.projectId === p.id,
                          })),
                          ...(task.projectId
                            ? [
                                ...(projects.length ? [{ separator: true as const }] : []),
                                { label: t('移出项目'), value: 'project:' },
                              ]
                            : []),
                        ],
                      },
                    ]
                  : []),
                { label: t('归档#personal'), value: 'archive', icon: 'archive', disabled: archiving },
                { separator: true },
                { label: t('永久删除'), value: 'delete', icon: 'trash', destructive: true },
              ]}
              onSelect={onMenu}
            />
          </div>
        </>
      )}
      <Presence>
        {confirmDelete ? (
          <ConfirmActionDialog
            title={t('要永久删除「{name}」吗？', { name: title })}
            message={t('删除后不可恢复，对话记录与运行历史将一并清除。')}
            consequences={[]}
            label={t('永久删除')}
            done={t('已删除对话')}
            run={async () => {
              await usePersonalStore.getState().deleteTask(task.id)
              if (current) navigate('/personal')
            }}
            onClose={() => setConfirmDelete(false)}
          />
        ) : null}
      </Presence>
    </div>
  )
}

export function ProjectRow({
  project,
  tasks,
  projects,
  folded,
  onToggleFold,
  onEdit,
  onNewChat,
}: {
  project: PersonalProjectDto
  tasks: PersonalTaskDto[]
  projects: PersonalProjectDto[]
  folded: boolean
  onToggleFold: () => void
  onEdit: () => void
  onNewChat: () => void
}) {
  const navigate = useNavigate()
  const { taskId } = useParams()
  const meId = useSession((s) => s.user?.id ?? '')
  const teamId = storedTeam() ?? ''
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const archivingRef = useRef(false)
  const visibleTasks = folded ? tasks.filter((x) => x.id === taskId) : tasks
  const prevVisibleRef = useRef<Set<string> | null>(null)
  const prevFoldedRef = useRef(folded)
  const revealedRef = useRef<Set<string>>(new Set())
  if (prevFoldedRef.current !== folded) {
    prevFoldedRef.current = folded
    revealedRef.current = !folded
      ? new Set(visibleTasks.filter((x) => !prevVisibleRef.current?.has(x.id)).map((x) => x.id))
      : new Set()
  }
  prevVisibleRef.current = new Set(visibleTasks.map((x) => x.id))

  const onMenu = (value: string) => {
    if (value === 'edit') onEdit()
    else if (value === 'archive') {
      if (archivingRef.current) return
      archivingRef.current = true
      setArchiving(true)
      const shell = useShellMode.getState()
      const key = `${meId}:${teamId}`
      const selectedId = key in shell.projectByKey ? shell.projectByKey[key] : readLastProject(meId, teamId)
      const wasSelected = selectedId === project.id
      void usePersonalStore
        .getState()
        .updateProject(project.id, { archived: true })
        .then(() => {
          if (wasSelected) useShellMode.getState().selectProject(meId, teamId, null)
          toast({
            type: 'success',
            message: t('已归档项目「{name}」，其中对话可在「最近」查看', { name: project.name }),
            action: {
              label: t('撤销#undo'),
              onClick: () =>
                void usePersonalStore
                  .getState()
                  .updateProject(project.id, { archived: false })
                  .catch(toastError),
            },
          })
        })
        .catch(toastError)
        .finally(() => {
          archivingRef.current = false
          setArchiving(false)
        })
    } else if (value === 'delete') {
      setConfirmDelete(true)
    }
  }

  return (
    <div data-testid={`project-item-${project.id}`}>
      <div className="personal-project__row">
        <button
          type="button"
          className="personal-project__toggle"
          aria-expanded={!folded}
          onClick={onToggleFold}
        >
          <Icon name="chevron-right" size={11} className="personal-project__chev" />
          <Icon name={folded ? 'folder' : 'folder-open'} size={14} className="personal-nav__icon" />
          <span className="personal-project__name">{project.name}</span>
        </button>
        <div className="personal-project__actions">
          <button
            type="button"
            className="personal-sidebar__secbtn"
            aria-label={t('在 {name} 中新建对话', { name: project.name })}
            title={t('在 {name} 中新建对话', { name: project.name })}
            onClick={() => {
              useShellMode.getState().selectProject(meId, teamId, project.id)
              onNewChat()
              navigate('/personal')
            }}
          >
            <Icon name="plus" size={12} />
          </button>
          <PullDownButton
            icon="more"
            size="small"
            variant="plain"
            indicator={false}
            align="end"
            portal
            aria-label={t('{name} 项目操作', { name: project.name })}
            items={[
              { label: t('修改目录与配置'), value: 'edit', icon: 'cog' },
              { label: t('归档项目'), value: 'archive', icon: 'archive', disabled: archiving },
              { separator: true },
              { label: t('删除项目'), value: 'delete', icon: 'trash', destructive: true },
            ]}
            onSelect={onMenu}
          />
        </div>
      </div>
      {visibleTasks.length ? (
        <div className="personal-project__tasks">
          {visibleTasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              projects={projects}
              reveal={revealedRef.current.has(task.id)}
            />
          ))}
        </div>
      ) : null}
      <Presence>
        {confirmDelete ? (
          <ConfirmActionDialog
            title={t('要删除项目「{name}」吗？', { name: project.name })}
            message={t('项目删除后，其中的对话会保留并移到「最近」。')}
            consequences={[]}
            label={t('删除项目')}
            done={t('已删除项目')}
            run={() => usePersonalStore.getState().deleteProject(project.id)}
            onClose={() => setConfirmDelete(false)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
