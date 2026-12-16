import type { TrashWorkDto, WorkType } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { ago, fullTime } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  Button,
  ConfirmActionDialog,
  EmptyState,
  NoResultsArt,
  Presence,
  SearchField,
  Spinner,
  Tag,
  toast,
  useLeaving,
} from '../../ui'
import { useListGlide } from '../../ui/glide'
import { deleteArtifactPermanently, unarchiveArtifact } from '../artifacts/store'

const TYPE_LABEL: Record<WorkType, string> = {
  prototype: t('产品原型'),
  slides: t('幻灯片'),
  site: t('网页'),
  whiteboard: t('白板'),
  motion: t('动效#category'),
  other: t('其他'),
}

const COVERS = 6
const coverOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % COVERS

/** 作品 · 回收站 (work admins only): view deleted works, restore, or permanently delete. */
export function WorkTrashView({
  className,
  onRestored,
  onCountChange,
}: {
  className?: string
  onRestored: () => void
  onCountChange?: (n: number) => void
}) {
  const { data: list, error, reload } = useGet<TrashWorkDto[]>('/works/trash')
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [purging, setPurging] = useState<TrashWorkDto | null>(null)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const { leaving, leave } = useLeaving()

  useEffect(() => {
    if (!list) return
    setDismissed((prev) => {
      if (!prev.size) return prev
      const ids = new Set(list.map((w) => w.id))
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [list])

  const visibleList = list ? list.filter((w) => !dismissed.has(w.id)) : null

  useEffect(() => {
    if (visibleList) onCountChange?.(visibleList.length)
  }, [visibleList, onCountChange])

  const q = query.trim().toLowerCase()
  const shown = (visibleList ?? []).filter(
    (w) =>
      !q ||
      `${w.title} ${w.creatorName ?? ''} ${w.archivedByName ?? ''} ${w.groupTitle}`.toLowerCase().includes(q),
  )
  const glide = useListGlide<HTMLUListElement>(
    shown.map((w) => w.id).join(),
    '.works__trash-row[data-id]',
    '.works__list',
    q,
  )

  const restore = async (w: TrashWorkDto) => {
    setBusyId(w.id)
    try {
      await unarchiveArtifact(w.id)
      toast({ type: 'success', message: t('已恢复作品「{title}」', { title: w.title }) })
      onRestored()
      leave(w.id, () => {
        setDismissed((prev) => new Set(prev).add(w.id))
        void reload()
      })
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  if (error && !list) {
    return (
      <div className={cx('works__pane', className)}>
        <div className="works__center">
          <EmptyState
            icon="warning"
            title={error}
            action={
              <Button size="small" onClick={() => void reload()}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      </div>
    )
  }

  if (!visibleList) {
    return (
      <div className={cx('works__pane', className)}>
        <div className="works__center">
          <Spinner />
        </div>
      </div>
    )
  }

  return (
    <div className={cx('works__pane', className)}>
      {error ? (
        <div className="works__bar">
          <Alert variant="error" title={t('刷新失败')} description={error} onRetry={reload} />
        </div>
      ) : null}
      {visibleList.length ? (
        <div className="works__bar">
          <span className="spacer" />
          <SearchField
            className="works__search"
            placeholder={t('搜索已删作品、所有者或删除人')}
            aria-label={t('搜索回收站')}
            value={query}
            onChange={setQuery}
          />
        </div>
      ) : null}
      {shown.length ? (
        <ul className="works__list" aria-label={t('回收站')} ref={glide}>
          {shown.map((w) => {
            const isLeaving = leaving.has(w.id)
            return (
              <li
                key={w.id}
                data-id={w.id}
                aria-hidden={isLeaving || undefined}
                inert={isLeaving}
                className={cx('works__row works__trash-row', isLeaving && 'ui-leaving')}
              >
                <span className="works__thumb" data-cover={w.thumbnailUrl ? undefined : coverOf(w.id)}>
                  {w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" loading="lazy" /> : [...w.title][0]}
                </span>
                <div className="works__trash-info">
                  <strong className="works__name" title={w.title}>
                    {w.title}
                  </strong>
                  <div className="works__trash-meta">
                    <Tag>{TYPE_LABEL[w.type]}</Tag>
                    {w.creatorName ? (
                      <span className="works__owner">
                        <Avatar name={w.creatorName} src={w.creatorAvatar ?? undefined} size={16} />
                        <span>{t('原所有者：{name}', { name: w.creatorName })}</span>
                      </span>
                    ) : null}
                    {w.archivedByName ? (
                      <span className="works__owner">
                        <Avatar name={w.archivedByName} src={w.archivedByAvatar ?? undefined} size={16} />
                        <span>{t('删除人：{name}', { name: w.archivedByName })}</span>
                      </span>
                    ) : null}
                    <time className="works__time" dateTime={w.archivedAt} title={fullTime(w.archivedAt)}>
                      {t('删除于 {time}', { time: ago(w.archivedAt) })}
                    </time>
                  </div>
                </div>
                <div className="works__trash-actions">
                  <Button
                    size="small"
                    icon="undo"
                    loading={busyId === w.id}
                    disabled={busyId !== null || isLeaving}
                    onClick={() => void restore(w)}
                  >
                    {t('恢复#trash')}
                  </Button>
                  <Button
                    size="small"
                    variant="destructive"
                    icon="trash"
                    disabled={busyId !== null || isLeaving}
                    onClick={() => setPurging(w)}
                  >
                    {t('彻底删除')}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="works__center">
          <EmptyState
            icon={q ? undefined : 'trash'}
            illustration={q ? <NoResultsArt /> : undefined}
            title={q ? t('回收站中没有匹配的作品') : t('回收站是空的')}
            description={q ? undefined : t('删除的作品会保留在这里，直到文档管理员恢复或彻底删除')}
            action={
              q ? (
                <Button size="small" onClick={() => setQuery('')}>
                  {t('清除筛选')}
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
      <Presence>
        {purging ? (
          <ConfirmActionDialog
            title={t('要彻底删除「{title}」吗？', { title: purging.title })}
            message={t('彻底删除后将清除所有历史版本与批注记录，无法恢复。')}
            consequences={[]}
            label={t('彻底删除')}
            done={t('已彻底删除「{title}」', { title: purging.title })}
            run={() => deleteArtifactPermanently(purging.id)}
            onDone={() => {
              setPurging(null)
              void reload()
            }}
            onClose={() => setPurging(null)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
