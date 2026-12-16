import type { PersonalProjectDto, PersonalTaskDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { ago } from '../../lib/time'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  Dialog,
  EmptyState,
  Icon,
  Presence,
  Spinner,
  toast,
} from '../../ui'
import { usePersonalStore } from './store'

type DeletingTarget = { kind: 'task'; item: PersonalTaskDto } | { kind: 'project'; item: PersonalProjectDto }

export function ArchivedTasksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const archivedTasks = usePersonalStore((s) => s.archivedTasks)
  const archivedProjects = usePersonalStore((s) => s.archivedProjects)
  const projects = usePersonalStore((s) => s.projects)
  const archivedLoaded = usePersonalStore((s) => s.archivedLoaded)
  const loading = usePersonalStore((s) => s.loading)
  const archivedError = usePersonalStore((s) => s.archivedError)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<DeletingTarget | null>(null)

  useEffect(() => {
    if (open) void usePersonalStore.getState().load({ includeArchived: true })
  }, [open])

  const requestClose = () => {
    if (!busyId) onClose()
  }

  const restoreTask = async (task: PersonalTaskDto) => {
    if (busyId) return
    setBusyId(task.id)
    try {
      await usePersonalStore.getState().updateTask(task.id, { archived: false })
      toast({ type: 'success', message: t('已恢复对话') })
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const restoreProject = async (project: PersonalProjectDto) => {
    if (busyId) return
    setBusyId(project.id)
    try {
      await usePersonalStore.getState().updateProject(project.id, { archived: false })
      toast({ type: 'success', message: t('已恢复项目') })
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const allProjects = [...projects, ...archivedProjects]
  const hasAny = archivedTasks.length > 0 || archivedProjects.length > 0

  return (
    <>
      <Dialog
        open={open}
        onClose={requestClose}
        closeOnBackdrop={!busyId}
        width={520}
        title={t('已归档')}
        actions={[{ label: t('关闭#close'), disabled: !!busyId, onClick: requestClose }]}
      >
        {!archivedLoaded && loading && !archivedError ? (
          <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}>
            <Spinner />
          </div>
        ) : archivedError && !hasAny ? (
          <Alert
            variant="error"
            description={archivedError}
            retrying={loading}
            onRetry={() => void usePersonalStore.getState().load({ includeArchived: true, force: true })}
          />
        ) : !hasAny ? (
          <EmptyState compact title={t('没有已归档内容')} />
        ) : (
          <div className="personal-archived__list">
            {archivedError ? (
              <Alert
                variant="error"
                description={archivedError}
                retrying={loading}
                onRetry={() => void usePersonalStore.getState().load({ includeArchived: true, force: true })}
              />
            ) : null}

            {archivedProjects.length > 0 ? (
              <section
                aria-label={t('已归档项目')}
                style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
              >
                <div className="personal-sidebar__sechead">
                  <span>{t('已归档项目')}</span>
                </div>
                {archivedProjects.map((project) => {
                  const meta = [
                    project.workspaceConfig.kind === 'local' ? project.workspaceConfig.path : null,
                    ago(project.archivedAt ?? project.updatedAt),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  return (
                    <div key={project.id} className="personal-archived__row">
                      <Icon name="folder" size={14} className="personal-nav__icon" />
                      <div className="personal-archived__main" style={{ cursor: 'default' }}>
                        <span className="personal-archived__title">{project.name}</span>
                        <span className="personal-archived__meta">{meta}</span>
                      </div>
                      <Button
                        size="small"
                        loading={busyId === project.id}
                        disabled={!!busyId}
                        onClick={() => void restoreProject(project)}
                      >
                        {t('恢复#personal')}
                      </Button>
                      <Button
                        size="small"
                        variant="destructive"
                        disabled={!!busyId}
                        onClick={() => setDeleting({ kind: 'project', item: project })}
                      >
                        {t('删除项目')}
                      </Button>
                    </div>
                  )
                })}
              </section>
            ) : null}

            {archivedTasks.length > 0 ? (
              <section
                aria-label={t('已归档对话')}
                style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
              >
                {archivedProjects.length > 0 ? (
                  <div className="personal-sidebar__sechead">
                    <span>{t('已归档对话')}</span>
                  </div>
                ) : null}
                {archivedTasks.map((task) => {
                  const proj = task.projectId ? allProjects.find((p) => p.id === task.projectId) : null
                  const meta = [proj?.name, ago(task.updatedAt)].filter(Boolean).join(' · ')
                  return (
                    <div key={task.id} className="personal-archived__row">
                      <button
                        type="button"
                        className="personal-archived__main"
                        disabled={!!busyId}
                        onClick={() => {
                          if (busyId) return
                          onClose()
                          navigate(`/tasks/${task.id}`)
                        }}
                      >
                        <span className="personal-archived__title">{task.group.name || t('新对话')}</span>
                        <span className="personal-archived__meta">{meta}</span>
                      </button>
                      <Button
                        size="small"
                        loading={busyId === task.id}
                        disabled={!!busyId}
                        onClick={() => void restoreTask(task)}
                      >
                        {t('恢复#personal')}
                      </Button>
                      <Button
                        size="small"
                        variant="destructive"
                        disabled={!!busyId}
                        onClick={() => setDeleting({ kind: 'task', item: task })}
                      >
                        {t('永久删除')}
                      </Button>
                    </div>
                  )
                })}
              </section>
            ) : null}
          </div>
        )}
      </Dialog>
      <Presence>
        {deleting?.kind === 'task' ? (
          <ConfirmActionDialog
            title={t('要永久删除「{name}」吗？', { name: deleting.item.group.name || t('新对话') })}
            message={t('删除后不可恢复，对话记录与运行历史将一并清除。')}
            consequences={[]}
            label={t('永久删除')}
            done={t('已删除对话')}
            run={() => usePersonalStore.getState().deleteTask(deleting.item.id)}
            onClose={() => setDeleting(null)}
          />
        ) : deleting?.kind === 'project' ? (
          <ConfirmActionDialog
            title={t('要删除项目「{name}」吗？', { name: deleting.item.name })}
            message={t('项目删除后，其中的对话会保留并移到「最近」。')}
            consequences={[]}
            label={t('删除项目')}
            done={t('已删除项目')}
            run={() => usePersonalStore.getState().deleteProject(deleting.item.id)}
            onClose={() => setDeleting(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}
