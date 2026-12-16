import type { WorkDto, WorkViewerDto } from '@gonggong/protocol'
import { useState } from 'react'
import { t } from '../../i18n'
import { useGet } from '../../lib/useGet'
import { Alert, Avatar, Dialog, EmptyState, SearchField, Spinner, Tag } from '../../ui'

function viewerTag(v: WorkViewerDto): { label: string; tone: 'blue' | 'green' | 'gray' } {
  if (v.access === 'owner') return { label: t('所有者'), tone: 'blue' }
  if (v.access === 'edit') return { label: t('可协作'), tone: 'green' }
  if (v.source === 'member') return { label: t('指定可看'), tone: 'gray' }
  if (v.source === 'group') return { label: t('项目组成员'), tone: 'gray' }
  return { label: t('部门成员'), tone: 'gray' }
}

/** Shows the full list of people who can view/edit a work when clicking the card's viewer avatar stack. */
export function WorkViewersDialog({
  work,
  scopeLabel,
  onManage,
  onClose,
}: {
  work: WorkDto
  scopeLabel: string
  onManage?: () => void
  onClose: () => void
}) {
  const { data: viewers, error, loading, reload } = useGet<WorkViewerDto[]>(`/artifacts/${work.id}/viewers`)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = viewers?.filter((v) => !q || v.name.toLowerCase().includes(q))

  return (
    <Dialog
      open
      width={420}
      title={t('可见人员 · {title}', { title: work.title })}
      onClose={onClose}
      actions={[
        { label: t('关闭#close'), onClick: onClose },
        ...(work.canManage && onManage
          ? [
              {
                label: t('分配权限'),
                variant: 'primary' as const,
                onClick: () => {
                  onClose()
                  onManage()
                },
              },
            ]
          : []),
      ]}
    >
      <div className="works__viewers-dialog">
        <div className="works__viewers-summary">
          <Tag tone={work.visibility === 'team' ? 'blue' : 'gray'}>{scopeLabel}</Tag>
          {viewers ? (
            <span className="works__note">{t('共 {n} 人可查看', { n: viewers.length })}</span>
          ) : null}
        </div>
        {viewers && viewers.length > 6 ? (
          <SearchField
            placeholder={t('搜索人员姓名')}
            aria-label={t('搜索可见人员')}
            value={query}
            onChange={setQuery}
          />
        ) : null}
        {error ? <Alert variant="error" description={error} retrying={loading} onRetry={reload} /> : null}
        {!viewers && !error ? (
          <div className="works__viewers-loading">
            <Spinner size={18} />
          </div>
        ) : shown?.length ? (
          <ul className="works__viewers-list" aria-label={t('可见人员列表')}>
            {shown.map((v) => {
              const badge = viewerTag(v)
              return (
                <li key={v.userId} className="works__viewers-item">
                  <Avatar name={v.name} src={v.avatar ?? undefined} size={28} />
                  <span className="works__viewers-name">{v.name}</span>
                  <Tag tone={badge.tone}>{badge.label}</Tag>
                </li>
              )
            })}
          </ul>
        ) : viewers ? (
          <EmptyState compact title={q ? t('没有匹配的成员') : t('暂无其他可见人员')} />
        ) : null}
      </div>
    </Dialog>
  )
}
