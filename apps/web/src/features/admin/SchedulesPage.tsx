import type { AdminScheduleDto, AdminSchedulesDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt } from '../../lib/errors'
import { matchAny } from '../../lib/match'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Button,
  EmptyState,
  Presence,
  RollingNumber,
  SearchField,
  SegmentedControl,
  Spinner,
  Switch,
  Table,
  toast,
} from '../../ui'
import { botsText } from '../bots/model'
import '../groups/groups.css'
import { DeleteScheduleDialog } from '../schedules/DeleteScheduleDialog'
import { lastText, stateText } from '../schedules/model'
import { timingText } from '../schedules/store'
import { AdminPage, countLine } from './AdminPage'
import { TeamFilter } from './TeamFilter'
import '../schedules/schedules.css'

type Filter = 'all' | 'on' | 'off'
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: t('全部') },
  { value: 'on', label: t('启用中') },
  { value: 'off', label: t('已停用#off') },
]

/** 管理后台 · 定时任务: every group's scheduled tasks across teams; sysadmins may pause or delete any. */
export function SchedulesPage() {
  const [teamId, setTeamId] = useState('')
  const { data, error, loading, reload } = useGet<AdminSchedulesDto>(
    `/admin/schedules${teamId ? `?teamId=${teamId}` : ''}`,
  )
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [deleting, setDeleting] = useState<AdminScheduleDto | null>(null)
  // Switches flip at once and spin until saved; the override lasts until the reloaded list carries the change.
  const [pending, setPending] = useState<Map<string, { enabled: boolean; saving: boolean }>>(new Map())
  useEffect(() => {
    if (data) setPending((m) => new Map([...m].filter(([, p]) => p.saving)))
  }, [data])
  const q = query.trim()
  const shown = data?.schedules.filter(
    (s) =>
      (filter === 'all' || s.enabled === (filter === 'on')) &&
      matchAny(q, s.name, s.groupName, s.ownerName, ...s.botNames),
  )
  const mark = (id: string, next: { enabled: boolean; saving: boolean } | null) =>
    setPending((m) => {
      const out = new Map(m)
      if (next) out.set(id, next)
      else out.delete(id)
      return out
    })
  const toggle = async (s: AdminScheduleDto, enabled: boolean) => {
    if (pending.get(s.id)?.saving) return
    mark(s.id, { enabled, saving: true })
    if (await attempt(() => api.patch(`/admin/schedules/${s.id}`, { enabled }))) {
      mark(s.id, { enabled, saving: false })
      toast({ type: 'success', message: enabled ? t('已启用定时任务') : t('已停用定时任务') })
      reload()
    } else mark(s.id, null)
  }
  const title = (s: AdminScheduleDto) =>
    s.groupKind === 'dm' ? t('{owner} 的私聊', { owner: s.ownerName }) : s.groupName

  return (
    <AdminPage
      title={t('定时任务')}
      desc={t('各群与私聊的定时任务：到点由候选 Bot 中第一个可用的执行。可在此停用或删除任意任务。')}
      subtitle={
        data
          ? countLine(t('{n} 个任务', { n: data.schedules.length }), shown?.length, data.schedules.length)
          : undefined
      }
      actions={
        <>
          <SegmentedControl<Filter>
            aria-label={t('状态')}
            items={FILTERS}
            value={filter}
            onChange={setFilter}
          />
          <TeamFilter value={teamId} onChange={setTeamId} />
        </>
      }
      search={<SearchField placeholder={t('搜索任务、群或 Bot')} value={query} onChange={setQuery} />}
    >
      {error ? <Alert variant="error" description={error} retrying={loading} onRetry={reload} /> : null}
      {data ? (
        <div className="sc-stats">
          {(
            [
              [data.stats.enabled, t('启用中')],
              [data.stats.fired24h, t('24 小时内触发')],
              [data.stats.failed24h, t('24 小时内失败')],
              [data.stats.autoPaused, t('已自动停用')],
            ] as const
          ).map(([n, label]) => (
            <div key={label} className="sc-stat">
              <span className="sc-stat__value">
                <RollingNumber value={n} />
              </span>
              <span className="gs-muted">{label}</span>
            </div>
          ))}
        </div>
      ) : null}
      {shown ? (
        <Table<AdminScheduleDto>
          aria-label={t('定时任务列表')}
          className="admin-grid"
          rows={shown}
          defaultSort={{ key: 'name', dir: 'asc' }}
          emptyText={
            <EmptyState compact title={q || filter !== 'all' ? t('没有匹配的任务') : t('还没有定时任务')} />
          }
          columns={[
            {
              key: 'name',
              title: t('任务'),
              sortable: true,
              render: (s) => (
                <span className="gs-row__main sc-admin-cell">
                  <span className="sc-admin-cell__text" title={s.name}>
                    {s.name}
                  </span>
                  <span className="gs-muted sc-admin-cell__text">{timingText(s)}</span>
                </span>
              ),
            },
            {
              key: 'group',
              title: t('群'),
              width: 140,
              secondary: true,
              sortable: true,
              sortValue: title,
              render: title,
            },
            { key: 'teamName', title: t('团队'), width: 110, secondary: true, sortable: true },
            {
              key: 'bots',
              title: 'Bot',
              width: 150,
              secondary: true,
              render: (s) => botsText(s, s.botNames),
            },
            { key: 'ownerName', title: t('主人'), width: 90, secondary: true, sortable: true },
            {
              key: 'state',
              title: t('状态'),
              width: 220,
              secondary: true,
              render: (s) => {
                const last = lastText(s, (id) => s.botNames[s.botIds.indexOf(id)] ?? '')
                return (
                  <span className="gs-row__main sc-admin-cell">
                    <span className="sc-admin-cell__text">{stateText(s)}</span>
                    {last ? (
                      <span className="gs-muted sc-admin-cell__text" title={last}>
                        {last}
                      </span>
                    ) : null}
                  </span>
                )
              },
            },
            {
              key: 'ops',
              title: '',
              width: 150,
              render: (s) => (
                <span className="gs-row__ops">
                  <Switch
                    aria-label={t('启用「{name}」', { name: s.name })}
                    checked={pending.get(s.id)?.enabled ?? s.enabled}
                    loading={pending.get(s.id)?.saving}
                    onChange={(enabled) => void toggle(s, enabled)}
                  />
                  <Button
                    size="small"
                    variant="ghost"
                    className="sc-admin-del"
                    onClick={() => setDeleting(s)}
                  >
                    {t('删除')}
                  </Button>
                </span>
              ),
            },
          ]}
        />
      ) : error ? null : (
        <Spinner size={18} />
      )}
      <Presence>
        {deleting ? (
          <DeleteScheduleDialog
            name={deleting.name}
            run={() => api.del(`/admin/schedules/${deleting.id}`)}
            onDone={() => {
              setDeleting(null)
              reload()
            }}
            onClose={() => setDeleting(null)}
          />
        ) : null}
      </Presence>
    </AdminPage>
  )
}
