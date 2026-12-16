import {
  type AdminWorkMemberDto,
  ALL_WORK_TYPES,
  type UserDto,
  type WorkDocRole,
  type WorkType,
} from '@gonggong/protocol'
import { useState } from 'react'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { matchAny } from '../../lib/match'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Icon,
  NoMembersArt,
  NoResultsArt,
  PopUpButton,
  Presence,
  SearchField,
  SegmentedControl,
  Spinner,
  Table,
  Tag,
  toast,
  useDiscardGuard,
} from '../../ui'
import { AdminPage, countLine } from './AdminPage'

const TITLE = t('人员管理')
const DESC = t('按角色与文档类型配置成员的作品管理权限；仅系统管理员可调整，修改后实时生效。')

type RoleFilter = 'all' | WorkDocRole

const ROLE_LABEL: Record<WorkDocRole, string> = {
  admin: t('管理员#work'),
  collaborator: t('协作者'),
  reader: t('阅读者'),
}

const ROLE_OPTIONS: { value: WorkDocRole; label: string }[] = [
  { value: 'admin', label: ROLE_LABEL.admin },
  { value: 'collaborator', label: ROLE_LABEL.collaborator },
  { value: 'reader', label: ROLE_LABEL.reader },
]

const DOC_TYPES: { value: WorkType; short: string; label: string; tone: string }[] = [
  { value: 'prototype', short: t('原型'), label: t('产品原型#doc'), tone: 'blue' },
  { value: 'slides', short: 'PPT', label: t('幻灯片 / PPT'), tone: 'orange' },
  { value: 'site', short: t('网页#doc'), label: t('托管网页'), tone: 'green' },
  { value: 'whiteboard', short: t('白板#doc'), label: t('白板#doc'), tone: 'purple' },
  { value: 'motion', short: t('动效#work'), label: t('动效#work'), tone: 'pink' },
  { value: 'other', short: t('其他'), label: t('其他文档'), tone: 'teal' },
]

/** 管理后台 · 人员管理 (sysadmin only): document governance role and allowed work types per member. */
export function WorkMembersPage() {
  const me = useSession((s) => s.user) as UserDto
  const { data: rows, error, loading, reload } = useGet<AdminWorkMemberDto[]>('/admin/work-members')
  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all')
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const [editing, setEditing] = useState<AdminWorkMemberDto | null>(null)
  const isBusy = (id: string) => busyIds.has(id)

  async function save(member: AdminWorkMemberDto, role: WorkDocRole, allowedTypes?: WorkType[]) {
    setBusyIds((prev) => new Set(prev).add(member.userId))
    try {
      await api.put<AdminWorkMemberDto>(`/admin/work-members/${member.userId}`, {
        role,
        ...(allowedTypes ? { allowedTypes } : {}),
      })
      toast({
        type: 'success',
        message: t('已更新 {name} 的文档权限', { name: member.name }),
      })
      void reload()
      return true
    } catch (e) {
      toastError(e)
      return false
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev)
        next.delete(member.userId)
        return next
      })
    }
  }

  const q = query.trim()
  const shown = rows
    ?.filter(
      (m) =>
        (roleFilter === 'all' || m.docRole === roleFilter) &&
        matchAny(q, m.name, m.account, m.teams.join(' ')),
    )
    .map((m) => ({ ...m, id: m.userId }))

  return (
    <AdminPage
      title={TITLE}
      desc={DESC}
      subtitle={rows ? countLine(t('{n} 位成员', { n: rows.length }), shown?.length, rows.length) : undefined}
      search={<SearchField placeholder={t('搜索姓名、账号或团队')} value={query} onChange={setQuery} />}
    >
      <div className="admin-filters">
        <SegmentedControl<RoleFilter>
          aria-label={t('按文档角色筛选')}
          size="small"
          value={roleFilter}
          onChange={setRoleFilter}
          items={[
            { value: 'all', label: t('全部') },
            { value: 'admin', label: ROLE_LABEL.admin },
            { value: 'collaborator', label: ROLE_LABEL.collaborator },
            { value: 'reader', label: ROLE_LABEL.reader },
          ]}
        />
      </div>
      {error ? <Alert variant="error" description={error} retrying={loading} onRetry={reload} /> : null}
      {shown ? (
        <Table<AdminWorkMemberDto & { id: string }>
          aria-label={t('人员文档权限列表')}
          className="admin-grid"
          rows={shown}
          multiple={false}
          defaultSort={{ key: 'name', dir: 'asc' }}
          emptyText={
            <EmptyState
              compact
              title={q || roleFilter !== 'all' ? t('没有匹配的成员') : t('还没有成员')}
              illustration={q || roleFilter !== 'all' ? <NoResultsArt /> : <NoMembersArt />}
              action={
                q || roleFilter !== 'all' ? (
                  <Button
                    size="small"
                    onClick={() => {
                      setQuery('')
                      setRoleFilter('all')
                    }}
                  >
                    {t('清除筛选')}
                  </Button>
                ) : undefined
              }
            />
          }
          columns={[
            {
              key: 'name',
              title: t('姓名'),
              sortable: true,
              render: (m) => (
                <span className="admin-doc-person">
                  <Avatar name={m.name} src={m.avatar ?? undefined} size={22} />
                  <span className="admin-doc-person__name" title={m.name}>
                    {m.name}
                  </span>
                  {m.userId === me.id ? <Tag tone="blue">{t('我')}</Tag> : null}
                  {m.systemRole === 'sysadmin' ? <Tag tone="gray">{t('系统管理员')}</Tag> : null}
                  {m.disabled ? <Tag tone="gray">{t('已停用')}</Tag> : null}
                </span>
              ),
            },
            {
              key: 'teams',
              title: t('所属团队'),
              secondary: true,
              sortable: true,
              sortValue: (m) => m.teams.join(t('、')),
              render: (m) => m.teams.join(t('、')) || '—',
            },
            {
              key: 'docRole',
              title: t('文档角色'),
              width: 160,
              sortable: true,
              sortValue: (m) => (m.docRole === 'admin' ? 0 : m.docRole === 'collaborator' ? 1 : 2),
              render: (m) => (
                <span className="admin-doc-role">
                  <PopUpButton<WorkDocRole>
                    aria-label={t('{name} 的文档角色', { name: m.name })}
                    size="small"
                    value={m.docRole}
                    disabled={isBusy(m.userId)}
                    options={ROLE_OPTIONS}
                    onChange={(next) => {
                      const types =
                        next === 'reader' ? [] : m.allowedTypes.length ? m.allowedTypes : [...ALL_WORK_TYPES]
                      void save(m, next, types)
                    }}
                  />
                  {m.docRole === 'reader' ? (
                    <button
                      type="button"
                      className="admin-doc-upgrade"
                      title={t('升级为协作者')}
                      aria-label={t('将 {name} 升级为协作者', { name: m.name })}
                      disabled={isBusy(m.userId)}
                      onClick={() => void save(m, 'collaborator', [...ALL_WORK_TYPES])}
                    >
                      <Icon name="arrow-up" size={12} weight={2} />
                    </button>
                  ) : null}
                </span>
              ),
            },
            {
              key: 'allowedTypes',
              title: t('文档权限'),
              render: (m) =>
                m.docRole === 'reader' ? (
                  <span className="admin-doc-none">{t('无编辑权限')}</span>
                ) : (
                  <button
                    type="button"
                    className="admin-doc-chips"
                    disabled={isBusy(m.userId)}
                    aria-label={t('编辑 {name} 的文档类型权限', { name: m.name })}
                    onClick={(e) => {
                      e.stopPropagation()
                      setEditing(m)
                    }}
                  >
                    {m.allowedTypes.length === ALL_WORK_TYPES.length ? (
                      <span className="admin-doc-chip admin-doc-chip--blue">
                        {t('全部类型 ({n})', { n: ALL_WORK_TYPES.length })}
                      </span>
                    ) : m.allowedTypes.length ? (
                      DOC_TYPES.filter((d) => m.allowedTypes.includes(d.value)).map((d) => (
                        <span key={d.value} className={`admin-doc-chip admin-doc-chip--${d.tone}`}>
                          {d.short}
                        </span>
                      ))
                    ) : (
                      <span className="admin-doc-none">{t('未分配类型')}</span>
                    )}
                    <Icon name="chevron-down" size={11} className="admin-doc-chips__caret" />
                  </button>
                ),
            },
            {
              key: 'account',
              title: t('账号'),
              sortable: true,
              mono: true,
              secondary: true,
            },
          ]}
        />
      ) : error ? null : (
        <Spinner size={18} />
      )}
      <Presence>
        {editing ? (
          <DocTypesDialog
            member={editing}
            busy={isBusy(editing.userId)}
            onClose={() => setEditing(null)}
            onSave={async (types) => {
              if (await save(editing, editing.docRole, types)) setEditing(null)
            }}
          />
        ) : null}
      </Presence>
    </AdminPage>
  )
}

function DocTypesDialog({
  member,
  busy,
  onClose,
  onSave,
}: {
  member: AdminWorkMemberDto
  busy: boolean
  onClose: () => void
  onSave: (types: WorkType[]) => Promise<void>
}) {
  const [picked, setPicked] = useState<WorkType[]>(member.allowedTypes)
  const allPicked = picked.length === ALL_WORK_TYPES.length
  const initialSet = new Set(member.allowedTypes)
  const currentSet = new Set(picked)
  const dirty = initialSet.size !== currentSet.size || [...currentSet].some((x) => !initialSet.has(x))
  const guard = useDiscardGuard(dirty && !busy, onClose)
  const toggle = (type: WorkType, checked: boolean) =>
    setPicked((prev) => (checked ? [...new Set([...prev, type])] : prev.filter((x) => x !== type)))

  return (
    <>
      <Dialog
        open
        width={420}
        title={t('调整「{name}」的文档类型权限', { name: member.name })}
        onClose={busy ? () => {} : guard.requestClose}
        closeOnScrim={false}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: t('保存'),
            variant: 'primary',
            loading: busy,
            disabled: busy || !dirty,
            onClick: () => void onSave(picked),
          },
        ]}
      >
        <div className="admin-doc-picker">
          <div className="admin-doc-picker__head">
            <span>{t('当前角色：{role}', { role: ROLE_LABEL[member.docRole] })}</span>
            <Button
              size="small"
              variant="plain"
              disabled={busy}
              onClick={() => setPicked(allPicked ? [] : [...ALL_WORK_TYPES])}
            >
              {allPicked ? t('清空') : t('全选')}
            </Button>
          </div>
          <div className="admin-doc-picker__grid">
            {DOC_TYPES.map((d) => (
              <div key={d.value} className="admin-doc-picker__item">
                <Checkbox
                  checked={picked.includes(d.value)}
                  disabled={busy}
                  onChange={(v) => toggle(d.value, v)}
                  label={d.label}
                />
                <span className={`admin-doc-chip admin-doc-chip--${d.tone}`}>{d.short}</span>
              </div>
            ))}
          </div>
        </div>
      </Dialog>
      {guard.dialog}
    </>
  )
}
