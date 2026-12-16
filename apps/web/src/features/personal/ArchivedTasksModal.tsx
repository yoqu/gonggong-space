import type { PersonalTaskDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { ago } from '../../lib/time'
import { Button, ConfirmActionDialog, Dialog, EmptyState, Presence, Spinner, toast } from '../../ui'
import { usePersonalStore } from './store'

export function ArchivedTasksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const archivedTasks = usePersonalStore((s) => s.archivedTasks)
  const projects = usePersonalStore((s) => s.projects)
  const archivedLoaded = usePersonalStore((s) => s.archivedLoaded)
  const loading = usePersonalStore((s) => s.loading)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<PersonalTaskDto | null>(null)

  useEffect(() => {
    if (open) void usePersonalStore.getState().load({ includeArchived: true })
  }, [open])

  const restore = async (task: PersonalTaskDto) => {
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

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        width={520}
        title={t('已归档对话列表')}
        actions={[{ label: t('关闭'), onClick: onClose }]}
      >
        {!archivedLoaded && loading ? (
          <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}>
            <Spinner />
          </div>
        ) : !archivedTasks.length ? (
          <EmptyState compact title={t('没有已归档对话')} />
        ) : (
          <div className="personal-archived__list">
            {archivedTasks.map((task) => {
              const proj = task.projectId ? projects.find((p) => p.id === task.projectId) : null
              const meta = [proj?.name, ago(task.updatedAt)].filter(Boolean).join(' · ')
              return (
                <div key={task.id} className="personal-archived__row">
                  <button
                    type="button"
                    className="personal-archived__main"
                    onClick={() => {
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
                    onClick={() => void restore(task)}
                  >
                    {t('恢复#personal')}
                  </Button>
                  <Button
                    size="small"
                    variant="destructive"
                    disabled={!!busyId}
                    onClick={() => setDeleting(task)}
                  >
                    {t('永久删除')}
                  </Button>
                </div>
              )
            })}
          </div>
        )}
      </Dialog>
      <Presence>
        {deleting ? (
          <ConfirmActionDialog
            title={t('永久删除「{name}」？', { name: deleting.group.name || t('新对话') })}
            message={t('删除后不可恢复，对话记录与运行历史将一并清除。')}
            consequences={[]}
            label={t('永久删除')}
            done={t('已删除对话')}
            run={() => usePersonalStore.getState().deleteTask(deleting.id)}
            onClose={() => setDeleting(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}
