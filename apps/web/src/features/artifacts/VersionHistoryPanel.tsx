import type { ArtifactVersionDto } from '@gonggong/protocol'
import { type AnimationEvent, useMemo, useRef, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { attempt } from '../../lib/errors'
import { Avatar, Button, CloseButton, EmptyState, Icon, type PresenceState, Tag } from '../../ui'
import {
  formatVersionDateTime,
  groupVersionTimeline,
  type VersionTimelineItem,
  versionEditorAvatar,
  versionEditorName,
  versionStepSummary,
} from './versionTimeline'
import './version-history.css'

type Filter = 'all' | 'manual'

function formatClockTime(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function formatFullTime(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString()
}

/** Inline input for renaming a manual version milestone in place. */
function InlineRename({
  initial,
  onDone,
}: {
  initial: string
  onDone: (next: string | null) => Promise<boolean>
}) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = async (next: string | null) => {
    if (done.current) return
    done.current = true
    if (!(await onDone(next))) done.current = false
  }
  return (
    <input
      className="ui-input art-vh__rename-input"
      aria-label={t('修改版本名称')}
      value={value}
      maxLength={60}
      // biome-ignore lint/a11y/noAutofocus: opened directly by clicking rename
      autoFocus
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (
          e.key === 'Enter' &&
          !e.nativeEvent.isComposing &&
          e.keyCode !== 229 &&
          e.nativeEvent.keyCode !== 229
        ) {
          e.preventDefault()
          void finish(value.trim() || null)
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          done.current = false
          void finish(null)
        }
      }}
      onBlur={() => void finish(value.trim() || null)}
    />
  )
}

/**
 * Modao-style right-hand linear version history sidebar:
 * - auto-saved records show date-time on top and human editor below, with all operations folded inside
 * - manual records show custom filename on top, human editor + date-time below, with edit / delete / restore
 * - clicks preview any version or folded operation in-place on the canvas
 */
export function VersionHistoryPanel({
  versions,
  headId,
  shownId,
  canEdit,
  fallbackEditorName,
  presenceState = 'open',
  onAnimationEnd,
  onSelect,
  onSaveManual,
  onRename,
  onRequestDelete,
  onRequestRestore,
  onClose,
}: {
  versions: ArtifactVersionDto[]
  headId: string | null
  shownId: string | null
  canEdit: boolean
  fallbackEditorName?: string | null
  presenceState?: PresenceState
  onAnimationEnd?: (e: AnimationEvent<HTMLElement>) => void
  onSelect: (versionId: string) => void
  onSaveManual: () => void
  onRename: (versionId: string, label: string) => Promise<void>
  onRequestDelete: (version: ArtifactVersionDto) => void
  onRequestRestore: (version: ArtifactVersionDto) => void
  onClose: () => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const prevFilterRef = useRef<Filter>(filter)
  const filterSwappedRef = useRef(false)
  if (prevFilterRef.current !== filter) {
    prevFilterRef.current = filter
    filterSwappedRef.current = true
  }
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [renamingId, setRenamingId] = useState<string | null>(null)

  const timeline = useMemo(() => groupVersionTimeline(versions, headId), [versions, headId])
  const visible = useMemo(
    () => (filter === 'manual' ? timeline.filter((g) => g.kind === 'manual') : timeline),
    [timeline, filter],
  )
  const manualCount = useMemo(() => timeline.filter((g) => g.kind === 'manual').length, [timeline])

  const toggleExpand = (id: string) => setExpanded((m) => ({ ...m, [id]: !m[id] }))

  const finishRename = async (v: ArtifactVersionDto, next: string | null) => {
    const trimmed = next?.trim()
    if (!trimmed || trimmed === v.label) {
      setRenamingId(null)
      return true
    }
    const ok = await attempt(() => onRename(v.id, trimmed))
    if (ok) setRenamingId(null)
    return !!ok
  }

  const closing = presenceState === 'closed'
  return (
    <aside
      className="art-vh"
      aria-label={t('版本记录')}
      data-testid="art-version-panel"
      data-state={presenceState}
      aria-hidden={closing || undefined}
      inert={closing}
      onAnimationEnd={onAnimationEnd}
    >
      <header className="art-vh__head">
        <h3>{t('版本记录')}</h3>
        {canEdit && headId ? (
          <Button size="small" variant="primary" icon="pin" onClick={onSaveManual}>
            {t('保存版本')}
          </Button>
        ) : null}
        <CloseButton onClick={onClose} />
      </header>
      <div className="art-vh__filters" role="tablist" aria-label={t('版本筛选')}>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          className="art-vh__filter"
          onClick={() => setFilter('all')}
        >
          {t('全部')}
          <span className="art-vh__count">{timeline.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'manual'}
          className="art-vh__filter"
          onClick={() => setFilter('manual')}
        >
          {t('手动保存')}
          <span className="art-vh__count">{manualCount}</span>
        </button>
      </div>
      <div className="art-vh__body">
        <div key={filter} className={filterSwappedRef.current ? 'ui-fade-swap' : undefined}>
          {visible.length ? (
            <ol className="art-vh__list">
              {visible.map((item) => (
                <TimelineRow
                  key={item.id}
                  item={item}
                  headId={headId}
                  shownId={shownId}
                  canEdit={canEdit}
                  fallbackEditorName={fallbackEditorName}
                  open={!!expanded[item.id]}
                  renaming={renamingId === item.version.id}
                  onToggleExpand={() => toggleExpand(item.id)}
                  onSelect={onSelect}
                  onStartRename={() => setRenamingId(item.version.id)}
                  onFinishRename={(next) => finishRename(item.version, next)}
                  onRequestDelete={onRequestDelete}
                  onRequestRestore={onRequestRestore}
                />
              ))}
            </ol>
          ) : (
            <EmptyState
              compact
              icon="clock"
              title={filter === 'manual' ? t('还没有手动保存的版本') : t('还没有版本记录')}
            />
          )}
        </div>
      </div>
    </aside>
  )
}

function TimelineRow({
  item,
  headId,
  shownId,
  canEdit,
  fallbackEditorName,
  open,
  renaming,
  onToggleExpand,
  onSelect,
  onStartRename,
  onFinishRename,
  onRequestDelete,
  onRequestRestore,
}: {
  item: VersionTimelineItem
  headId: string | null
  shownId: string | null
  canEdit: boolean
  fallbackEditorName?: string | null
  open: boolean
  renaming: boolean
  onToggleExpand: () => void
  onSelect: (versionId: string) => void
  onStartRename: () => void
  onFinishRename: (next: string | null) => Promise<boolean>
  onRequestDelete: (version: ArtifactVersionDto) => void
  onRequestRestore: (version: ArtifactVersionDto) => void
}) {
  const v = item.version
  const isManual = item.kind === 'manual'
  const dateTime = formatVersionDateTime(v.createdAt)
  const title = isManual ? (v.label ?? `v${v.n}`) : dateTime
  const isSelected = shownId === v.id
  const hasSteps = !isManual && item.actions.length > 0
  const editorLabel = versionEditorName(v, fallbackEditorName)
  const editorAvatar = versionEditorAvatar(v)

  return (
    <li
      className={cx(
        'art-vh__item',
        isManual && 'art-vh__item--manual',
        isSelected && 'art-vh__item--selected',
      )}
      data-testid={`art-vh-v${v.n}`}
    >
      <span
        className={cx(
          'art-vh__dot',
          isManual && 'art-vh__dot--manual',
          item.isCurrent && 'art-vh__dot--head',
        )}
      />
      <div className="art-vh__card">
        {renaming ? (
          <div className="art-vh__main">
            <div className="art-vh__top">
              <InlineRename initial={v.label ?? ''} onDone={onFinishRename} />
            </div>
            <div className="art-vh__meta">
              <Avatar name={editorLabel} src={editorAvatar} size={18} />
              <span className="art-vh__author">{editorLabel}</span>
              <span className="art-vh__sep">·</span>
              <time className="art-vh__time" dateTime={v.createdAt} title={formatFullTime(v.createdAt)}>
                {dateTime}
              </time>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="art-vh__main"
            aria-pressed={isSelected}
            onClick={() => onSelect(v.id)}
          >
            <div className="art-vh__top">
              {isManual ? (
                <strong className="art-vh__title" title={title}>
                  {title}
                </strong>
              ) : (
                <time
                  className="art-vh__title art-vh__title--time"
                  dateTime={v.createdAt}
                  title={formatFullTime(v.createdAt)}
                >
                  {dateTime}
                </time>
              )}
              <div className="art-vh__tags">
                {item.isCurrent ? <Tag tone="green">{t('当前')}</Tag> : null}
                {isManual ? <Tag tone="blue">{t('手动')}</Tag> : null}
                {v.stale ? <Tag tone="orange">{t('候选')}</Tag> : null}
                {v.thumbnailStale ? <Tag>{t('缩略图为旧版本')}</Tag> : null}
              </div>
            </div>
            <div className="art-vh__meta">
              <Avatar name={editorLabel} src={editorAvatar} size={18} />
              <span className="art-vh__author">{editorLabel}</span>
              {isManual ? (
                <>
                  <span className="art-vh__sep">·</span>
                  <time className="art-vh__time" dateTime={v.createdAt} title={formatFullTime(v.createdAt)}>
                    {dateTime}
                  </time>
                </>
              ) : null}
            </div>
          </button>
        )}

        <div className="art-vh__foot">
          {hasSteps ? (
            <button type="button" className="art-vh__steps-btn" aria-expanded={open} onClick={onToggleExpand}>
              <Icon name="chevron-right" className="art-vh__steps-chev" size={11} weight={2} />
              <span>{t('查看 {n} 项操作', { n: item.actions.length })}</span>
            </button>
          ) : (
            <span />
          )}
          <div className="art-vh__ops">
            {canEdit && isManual && !renaming ? (
              <>
                <button
                  type="button"
                  className="art-vh__op"
                  aria-label={t('编辑 {name}', { name: title })}
                  onClick={(e) => {
                    e.stopPropagation()
                    onStartRename()
                  }}
                >
                  {t('编辑')}
                </button>
                <button
                  type="button"
                  className="art-vh__op art-vh__op--danger"
                  aria-label={t('删除 {name}', { name: title })}
                  onClick={(e) => {
                    e.stopPropagation()
                    onRequestDelete(v)
                  }}
                >
                  {t('删除')}
                </button>
              </>
            ) : null}
            {canEdit && v.id !== headId ? (
              <button
                type="button"
                className="art-vh__op art-vh__op--restore"
                aria-label={t('还原 {name}', { name: title })}
                onClick={(e) => {
                  e.stopPropagation()
                  onRequestRestore(v)
                }}
              >
                {t('还原#restore')}
              </button>
            ) : null}
          </div>
        </div>

        {hasSteps && open ? (
          <ol className="art-vh__steps" aria-label={t('动作序列')}>
            {item.actions.map((step) => {
              const stepSelected = shownId === step.id
              const stepIsHead = step.id === headId
              const stepTitle = versionStepSummary(step)
              return (
                <li key={step.id} className={cx('art-vh__step', stepSelected && 'art-vh__step--selected')}>
                  <button type="button" className="art-vh__step-main" onClick={() => onSelect(step.id)}>
                    <span className="art-vh__step-time">{formatClockTime(step.createdAt)}</span>
                    <span className="art-vh__step-text" title={stepTitle}>
                      {stepTitle}
                    </span>
                  </button>
                  {canEdit && !stepIsHead ? (
                    <button
                      type="button"
                      className="art-vh__step-restore"
                      aria-label={t('还原到此步 v{n}', { n: step.n })}
                      onClick={(e) => {
                        e.stopPropagation()
                        onRequestRestore(step)
                      }}
                    >
                      {t('还原#restore')}
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ol>
        ) : null}
      </div>
    </li>
  )
}
