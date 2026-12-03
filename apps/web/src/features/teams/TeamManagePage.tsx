import type { TeamDto, TeamInviteDto, TeamMemberDto, TeamRole } from '@gonggong/protocol'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Navigate, useInRouterContext, useLocation, useNavigate, useParams } from 'react-router'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { copyText, copyWithToast } from '../../lib/clipboard'
import { cx } from '../../lib/cx'
import { attempt, toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import { dateLocale } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  AvatarEditor,
  Button,
  ConfirmActionDialog,
  DiscardChangesDialog,
  Disclosure,
  EmptyState,
  GroupBox,
  GroupRow,
  Icon,
  type IconName,
  Presence,
  PullDownButton,
  SegmentedControl,
  Spinner,
  Tag,
  TextField,
  Toaster,
  toast,
} from '../../ui'
import { SkillLayerList, SkillLayerView } from '../config/SkillLayer'
import { InstallList } from '../market/InstallList'
import { useFirstReveal } from './reveal'
import {
  inviteLink,
  openTeamOf,
  ROLE_LABEL,
  switchTeam,
  type TeamManageTab,
  teamManagePath,
  teamsApi,
} from './store'
import {
  TeamAuditTab,
  TeamConversationStatsTab,
  TeamGroupsTab,
  TeamMcpTab,
  TeamOnboardingTab,
  TeamParamsTab,
  TeamPluginsTab,
  TeamReposTab,
  TeamReviewsTab,
  TeamSecretsTab,
  TeamUsageTab,
} from './TeamAdminTabs'
import { TeamAvatar, teamImage } from './TeamAvatar'
import { TeamHero } from './TeamHero'
import '../admin/admin.css'
import { useActiveNavScroll } from '../admin/useActiveNavScroll'
import '../groups/groups.css'
import './teams.css'

type ActiveTab = Exclude<TeamManageTab, 'mcp' | 'skill'>

type PendingAction = { kind: 'close' } | { kind: 'tab'; tab: ActiveTab } | { kind: 'leave'; go: () => void }

type Item = { value: ActiveTab; label: string; icon: IconName; color: string; body: ReactNode }

const normalizeTeamTab = (x: TeamManageTab): ActiveTab => (x === 'mcp' || x === 'skill' ? 'plugins' : x)
/** Analytics read better at full width; forms and lists keep a readable measure. */
const WIDE: ReadonlySet<ActiveTab> = new Set(['usage', 'conversations', 'audit'])

/** `/team/:teamId/:tab`: a team I belong to, opened in that team (team-scoped stores reload on switch). */
export function TeamManagePage() {
  const { teamId = '', tab = 'overview' } = useParams()
  const teams = useSession((s) => s.tenancy?.teams)
  const team = teams?.find((x) => x.id === teamId)
  const navigate = useNavigate()
  const location = useLocation()
  const elsewhere = !!team && team.id !== openTeamOf(teams ?? [])?.id
  useEffect(() => {
    if (elsewhere) switchTeam(teamId, location.pathname)
  }, [elsewhere, teamId, location.pathname])
  if (!team) return <Navigate to="/" replace />
  if (elsewhere) return null
  return (
    <>
      <TeamManage
        team={team}
        tab={tab as TeamManageTab}
        onTabChange={(next) => navigate(teamManagePath(team.id, next), { replace: true })}
        onClose={() => (location.key === 'default' ? navigate('/') : navigate(-1))}
      />
      <Toaster />
    </>
  )
}

/** 团队设置 (plan §5): everyone reads the overview and members; admins edit, owners archive and transfer. */
export function TeamManage({
  team,
  tab: initial = 'overview',
  onTabChange,
  onClose,
}: {
  team: TeamDto
  tab?: TeamManageTab
  onTabChange?: (tab: ActiveTab) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<ActiveTab>(() => normalizeTeamTab(initial))
  const [initialAdvanced, setInitialAdvanced] = useState(() => initial === 'mcp' || initial === 'skill')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  // Following the URL (back/forward, a menu opening another tab) without remounting the page.
  useEffect(() => {
    setTab(normalizeTeamTab(initial))
    setInitialAdvanced(initial === 'mcp' || initial === 'skill')
    setDirty(false)
    setSaving(false)
    setPendingAction(null)
  }, [initial])
  const admin = team.role !== 'member'
  const go = (next: ActiveTab) => {
    setInitialAdvanced(false)
    setTab(next)
    onTabChange?.(next)
  }
  const requestClose = () => {
    if (saving) return
    if (dirty) setPendingAction({ kind: 'close' })
    else onClose()
  }
  const requestLeave = (leave: () => void) => {
    if (saving) return
    if (dirty) setPendingAction({ kind: 'leave', go: leave })
    else leave()
  }
  const selectTab = (next: ActiveTab) => {
    if (saving || next === tab) return
    if (dirty) setPendingAction({ kind: 'tab', tab: next })
    else go(next)
  }
  const confirmDiscard = () => {
    if (saving) return
    const action = pendingAction
    setPendingAction(null)
    setDirty(false)
    if (!action) return
    if (action.kind === 'close') onClose()
    else if (action.kind === 'leave') action.go()
    else go(action.tab)
  }
  const capabilities = (
    <TeamCapabilitiesTab
      team={team}
      admin={admin}
      initialAdvanced={initialAdvanced}
      onDirtyChange={admin ? setDirty : undefined}
      onSavingChange={admin ? setSaving : undefined}
      onLeave={requestLeave}
    />
  )
  const sections: { head: string; items: Item[] }[] = [
    {
      head: t('团队'),
      items: [
        {
          value: 'overview',
          label: t('概览'),
          icon: 'info',
          color: 'var(--system-blue)',
          body: (
            <OverviewTab
              team={team}
              onDirtyChange={setDirty}
              onSavingChange={setSaving}
              onClose={onClose}
              onOpen={selectTab}
            />
          ),
        },
        {
          value: 'members',
          label: t('成员'),
          icon: 'person-2',
          color: 'var(--system-teal)',
          body: <MembersTab team={team} />,
        },
        ...(admin
          ? [
              {
                value: 'invites',
                label: t('邀请'),
                icon: 'link',
                color: 'var(--system-green)',
                body: <InvitesTab team={team} />,
              } as const,
            ]
          : []),
      ],
    },
    ...(admin
      ? [
          {
            head: t('群'),
            items: [
              {
                value: 'groups',
                label: t('群'),
                icon: 'hashtag',
                color: 'var(--system-green)',
                body: <TeamGroupsTab team={team} />,
              },
              {
                value: 'onboarding',
                label: t('新手群'),
                icon: 'person-add',
                color: 'var(--system-mint)',
                body: <TeamOnboardingTab team={team} onDirtyChange={setDirty} onSavingChange={setSaving} />,
              },
            ] as Item[],
          },
        ]
      : []),
    {
      head: t('能力'),
      items: admin
        ? [
            {
              value: 'plugins',
              label: t('插件与能力'),
              icon: 'apps',
              color: 'var(--system-purple)',
              body: capabilities,
            },
            {
              value: 'repos',
              label: t('仓库'),
              icon: 'folder-git',
              color: 'var(--system-indigo)',
              body: <TeamReposTab team={team} />,
            },
            {
              value: 'reviews',
              label: t('待审核'),
              icon: 'checklist',
              color: 'var(--system-orange)',
              body: <TeamReviewsTab team={team} />,
            },
            {
              value: 'secrets',
              label: t('凭据与授权'),
              icon: 'lock',
              color: 'var(--system-gray)',
              body: <TeamSecretsTab team={team} />,
            },
            {
              value: 'params',
              label: t('参数#settings'),
              icon: 'slider-horizontal',
              color: 'var(--system-brown)',
              body: <TeamParamsTab team={team} onDirtyChange={setDirty} onSavingChange={setSaving} />,
            },
          ]
        : [
            {
              value: 'plugins',
              label: t('插件与能力'),
              icon: 'apps',
              color: 'var(--system-purple)',
              body: capabilities,
            },
            {
              value: 'repos',
              label: t('仓库'),
              icon: 'folder-git',
              color: 'var(--system-indigo)',
              body: <TeamReposTab team={team} readOnly />,
            },
          ],
    },
    ...(admin
      ? [
          {
            head: t('数据'),
            items: [
              {
                value: 'usage',
                label: t('用量'),
                icon: 'chart-bar',
                color: 'var(--system-pink)',
                body: <TeamUsageTab team={team} />,
              },
              {
                value: 'conversations',
                label: t('会话统计'),
                icon: 'bubble',
                color: 'var(--system-cyan)',
                body: <TeamConversationStatsTab team={team} />,
              },
              {
                value: 'audit',
                label: t('审计'),
                icon: 'doc-text',
                color: 'var(--system-red)',
                body: <TeamAuditTab team={team} />,
              },
            ] as Item[],
          },
        ]
      : []),
  ]
  const items = sections.flatMap((s) => s.items)
  const current = items.find((x) => x.value === tab) ?? items[0]
  const navRef = useRef<HTMLDivElement>(null)
  useActiveNavScroll(navRef, current?.value)
  return (
    <div className="admin team-manage">
      <nav className="ui-sidebar admin__nav" aria-label={t('团队设置')}>
        <div className="admin__brand">
          <TeamAvatar team={team} size={20} />
          <span className="admin__product team-manage__name">{team.name}</span>
          <span className="admin__crumb">{t('团队设置')}</span>
        </div>
        <div ref={navRef} className="admin__nav-scroll">
          {sections.map((s) => (
            <div key={s.head} className="ui-sidebar__section">
              <div className="ui-sidebar__title">{s.head}</div>
              {s.items.map((x) => (
                <button
                  key={x.value}
                  type="button"
                  className="ui-sidebar__item"
                  aria-current={x.value === current?.value ? 'page' : undefined}
                  onClick={() => selectTab(x.value)}
                >
                  <span className="ui-sidebar__icon ui-sidebar__icon--tile" style={{ background: x.color }}>
                    <Icon name={x.icon} />
                  </span>
                  <span className="ui-sidebar__label">{x.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="ui-sidebar__section admin__back">
          <button type="button" className="ui-sidebar__item" onClick={requestClose}>
            <span
              className="ui-sidebar__icon ui-sidebar__icon--tile"
              style={{ background: 'var(--accent-fill)' }}
            >
              <Icon name="bubble" />
            </span>
            <span className="ui-sidebar__label">{t('返回消息')}</span>
          </button>
        </div>
      </nav>
      <main className="admin__main">
        <div
          key={current?.value}
          className={cx(
            'admin__page team-manage__page',
            current && WIDE.has(current.value) && 'team-manage__page--wide',
          )}
        >
          {current ? (
            <header className="team-manage__head">
              <span className="team-manage__head-icon" style={{ background: current.color }}>
                <Icon name={current.icon} />
              </span>
              <div className="team-manage__titles">
                <h1 className="team-manage__title">{current.label}</h1>
                <div className="team-manage__team">{team.name}</div>
              </div>
            </header>
          ) : null}
          {current?.body}
        </div>
      </main>
      <DiscardChangesDialog
        open={!!pendingAction}
        onCancel={() => setPendingAction(null)}
        onDiscard={confirmDiscard}
      />
    </div>
  )
}

/** 团队设置 · 插件与能力: unified team plugins view with collapsed developer MCP / local Skill / local upload. */
function TeamCapabilitiesTab({
  team,
  admin,
  initialAdvanced,
  onDirtyChange,
  onSavingChange,
  onLeave,
}: {
  team: TeamDto
  admin: boolean
  initialAdvanced: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
  onLeave: (go: () => void) => void
}) {
  const inRouter = useInRouterContext()
  return (
    <div className="gs-cap">
      <div className="gs-note">
        {admin
          ? t('对本团队所有群生效；群管理员可在群设置中按需开关或覆盖。')
          : t('对本团队所有群生效；由团队管理员维护，你可以在市场里申请引入。')}
      </div>
      <section className="gs-cap-sec" aria-label={t('团队统一插件')}>
        <h3 className="gs-section-title">{t('团队统一插件')}</h3>
        <InstallList
          base={`/teams/${team.id}`}
          readOnly={!admin}
          onLeave={admin && inRouter ? onLeave : undefined}
        />
      </section>
      <Disclosure
        variant="group"
        defaultOpen={initialAdvanced}
        title={admin ? t('开发者高级配置（自定义 MCP 服务与本地上传）') : t('开发者高级配置（只读）')}
      >
        <div className="gs-adv">
          {admin ? (
            <>
              <div className="gs-adv__block">
                <div className="gs-adv__title">{t('自定义外部服务（MCP）')}</div>
                <TeamMcpTab team={team} onDirtyChange={onDirtyChange} onSavingChange={onSavingChange} />
              </div>
              <div className="gs-adv__block">
                <div className="gs-adv__title">{t('本地指令包（Skill）')}</div>
                <SkillLayerList base={`/teams/${team.id}/skills`} tag={t('团队层')} />
              </div>
              <div className="gs-adv__block">
                <div className="gs-adv__title">{t('本地上传插件包（不走市场）')}</div>
                <TeamPluginsTab team={team} />
              </div>
            </>
          ) : (
            <div className="gs-adv__block">
              <div className="gs-adv__title">{t('本地指令包（Skill）')}</div>
              <SkillLayerView base={`/teams/${team.id}/skills`} />
            </div>
          )}
        </div>
      </Disclosure>
    </div>
  )
}

function OverviewTab({
  team,
  onDirtyChange,
  onSavingChange,
  onClose,
  onOpen,
}: {
  team: TeamDto
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
  onClose: () => void
  onOpen: (tab: ActiveTab) => void
}) {
  const admin = team.role !== 'member'
  const [name, setName] = useState(team.name)
  const image = teamImage(team)
  const glyph = image ? null : team.avatar
  const [avatar, setAvatar] = useState(glyph ?? '')
  const [saved, setSaved] = useState({ name: team.name, glyph })
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'leave' | 'archive' | null>(null)
  const me = useSession((s) => s.user)
  const { data: members } = useMembers(team.id)
  useEffect(() => {
    setSaved({ name: team.name, glyph })
  }, [team.name, glyph])
  // The server refuses these too; a team left with nobody is cleaned up by a platform admin.
  const leaveBlock =
    team.role !== 'owner' || !members
      ? null
      : members.length === 1
        ? t('团队只有你一人，无法退出；如需清理请联系系统管理员')
        : members.filter((m) => m.role === 'owner').length === 1
          ? t('你是唯一的所有者，需先在「成员」里转让所有权')
          : null
  const dirty = admin && (name.trim() !== saved.name || (!image && (avatar.trim() || null) !== saved.glyph))
  const latestRef = useRef({ name, avatar })
  latestRef.current = { name, avatar }
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => () => onSavingChange?.(false), [onSavingChange])
  const save = async () => {
    if (busy) return
    setBusy(true)
    onSavingChange?.(true)
    const nextName = name.trim()
    const nextAvatar = avatar.trim() || null
    const updated = await attempt(() =>
      teamsApi.update(team.id, { name: nextName, ...(!image && { avatar: nextAvatar }) }),
    )
    if (updated) {
      // Only update the committed snapshot; preserve any newer text the user typed while saving.
      const nextGlyph = image ? saved.glyph : nextAvatar
      setSaved((prev) => ({ name: nextName, glyph: image ? prev.glyph : nextAvatar }))
      setName((cur) => (cur.trim() === nextName ? nextName : cur))
      if (!image) setAvatar((cur) => ((cur.trim() || null) === nextAvatar ? (nextAvatar ?? '') : cur))
      const stillDirty =
        latestRef.current.name.trim() !== nextName ||
        (!image && (latestRef.current.avatar.trim() || null) !== nextGlyph)
      onDirtyChange?.(stillDirty)
      toast({ type: 'success', message: t('已保存团队设置') })
    }
    setBusy(false)
    onSavingChange?.(false)
  }
  return (
    <>
      <TeamHero team={team} members={members?.length ?? null} onOpen={onOpen} />
      <GroupBox>
        <GroupRow label={t('团队名称')}>
          {admin ? (
            <TextField
              aria-label={t('团队名称')}
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          ) : (
            <span className="gs-value">{team.name}</span>
          )}
        </GroupRow>
        <GroupRow label={t('头像')}>
          {admin ? (
            <AvatarEditor
              name={team.name}
              shape="square"
              src={image}
              preview={<TeamAvatar team={team} size={40} />}
              onUpload={(file) => teamsApi.uploadAvatar(team.id, file)}
              onRemove={() => teamsApi.removeAvatar(team.id)}
            />
          ) : (
            <TeamAvatar team={team} size={28} />
          )}
        </GroupRow>
        {admin && !image ? (
          <GroupRow label={t('头像文字')} description={t('未上传图片时显示：一个字或表情，留空用团队名首字')}>
            <TextField
              aria-label={t('头像文字')}
              value={avatar}
              maxLength={8}
              onChange={(e) => setAvatar(e.target.value)}
            />
          </GroupRow>
        ) : null}
        <GroupRow label={t('我的角色')} value={ROLE_LABEL[team.role]} />
      </GroupBox>
      {admin ? (
        <div className="team-actions">
          <Button
            variant="primary"
            loading={busy}
            disabled={busy || !dirty || !name.trim()}
            onClick={() => void save()}
          >
            {t('保存')}
          </Button>
        </div>
      ) : null}
      <h3 className="team-danger__title">{t('危险操作')}</h3>
      <GroupBox>
        <GroupRow
          label={t('退出团队')}
          description={leaveBlock ?? t('你在该团队的 Bot 将被删除，并退出所有群')}
        >
          <Button
            variant="destructive"
            size="small"
            disabled={leaveBlock !== null || (team.role === 'owner' && !members)}
            onClick={() => setConfirm('leave')}
          >
            {t('退出')}
          </Button>
        </GroupRow>
        {team.role === 'owner' ? (
          <GroupRow label={t('归档团队')} description={t('所有成员都无法再进入，群转为只读')}>
            <Button variant="destructive" size="small" onClick={() => setConfirm('archive')}>
              {t('归档#action')}
            </Button>
          </GroupRow>
        ) : null}
      </GroupBox>
      <Presence>
        {confirm === 'leave' && me ? (
          <ConfirmActionDialog
            title={t('退出团队「{name}」？', { name: team.name })}
            message={t('退出后无法再看到该团队的群和 Bot，需重新受邀才能加入。')}
            consequences={[t('你在该团队的 Bot 将被删除并移出所有群'), t('你将退出该团队的所有群')]}
            label={t('退出团队')}
            done={t('已退出团队')}
            run={() => teamsApi.remove(team.id, me.id)}
            onDone={onClose}
            onClose={() => setConfirm(null)}
          />
        ) : confirm === 'archive' ? (
          <ConfirmActionDialog
            title={t('归档团队「{name}」？', { name: team.name })}
            message={t('归档后所有成员都无法再进入该团队。')}
            consequences={[t('该团队的群转为只读，运行中的轮次将停止'), t('成员的团队列表中不再显示该团队')]}
            label={t('归档团队')}
            done={t('团队已归档')}
            run={() => teamsApi.archive(team.id)}
            onDone={onClose}
            onClose={() => setConfirm(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}

/** Live member list: reloads on the team's member events. */
function useMembers(teamId: string) {
  const q = useGet<TeamMemberDto[]>(`/teams/${teamId}/members`)
  const { reload } = q
  useEffect(
    () =>
      realtime.subscribe((e) => {
        if ((e.t === 'team.member_updated' || e.t === 'team.member_removed') && e.teamId === teamId) reload()
      }),
    [teamId, reload],
  )
  return q
}

function MembersTab({ team }: { team: TeamDto }) {
  const me = useSession((s) => s.user)
  const { data, error, reload } = useMembers(team.id)
  const intro = useFirstReveal(`members:${team.id}`, !!data)
  const [account, setAccount] = useState('')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<TeamMemberDto | null>(null)
  const [transferring, setTransferring] = useState<TeamMemberDto | null>(null)
  const admin = team.role !== 'member'
  const owner = team.role === 'owner'

  const add = async () => {
    const target = account.trim()
    if (!target || adding) return
    setAdding(true)
    try {
      if (await attempt(() => teamsApi.addMember(team.id, target))) {
        setAccount('')
        toast({ type: 'success', message: t('已添加成员') })
        reload()
      }
    } finally {
      setAdding(false)
    }
  }
  const act = (m: TeamMemberDto) => async (value: string) => {
    if (value === 'remove') setRemoving(m)
    else if (value === 'transfer') setTransferring(m)
    else if (await attempt(() => teamsApi.setRole(team.id, m.userId, value as TeamRole))) reload()
  }
  // Only owners touch owners or grant ownership.
  const actions = (m: TeamMemberDto) => [
    ...(['owner', 'admin', 'member'] as const)
      .filter((r) => r !== m.role && (owner || r !== 'owner'))
      .map((r) => ({ label: t('设为{role}', { role: ROLE_LABEL[r] }), value: r })),
    ...(owner ? [{ label: t('转让所有权'), value: 'transfer' }] : []),
    { separator: true as const },
    { label: t('移出团队'), value: 'remove', destructive: true },
  ]

  return (
    <>
      {admin ? (
        <form
          className="gs-toolbar"
          onSubmit={(e) => {
            e.preventDefault()
            if (account.trim()) void add()
          }}
        >
          <TextField
            aria-label={t('账号')}
            placeholder={t('输入账号添加成员')}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          />
          <Button type="submit" size="small" loading={adding} disabled={adding || !account.trim()}>
            {t('添加成员')}
          </Button>
        </form>
      ) : null}
      {data ? (
        <GroupBox className={intro ? 'team-rows--intro' : 'team-rows--fade'}>
          {data.map((m) => (
            <div key={m.userId} className="gs-member" data-testid={`team-member-${m.userId}`}>
              <Avatar name={m.name} src={m.avatar ?? undefined} size={28} />
              <div className="gs-member__main">
                <span className="gs-member__name">
                  {m.name}
                  {m.userId === me?.id ? t('（我）') : ''}
                  {m.role === 'member' ? null : <Tag tone="blue">{ROLE_LABEL[m.role]}</Tag>}
                </span>
                <span className="gs-desc">{m.account}</span>
              </div>
              {admin && m.userId !== me?.id && (owner || m.role !== 'owner') ? (
                <span className="gs-member__ops">
                  <PullDownButton
                    variant="plain"
                    size="small"
                    label={t('管理#member')}
                    align="end"
                    portal
                    items={actions(m)}
                    onSelect={(v) => void act(m)(v)}
                  />
                </span>
              ) : null}
            </div>
          ))}
        </GroupBox>
      ) : error ? (
        <Alert variant="error" title={error} onRetry={reload} retryLabel={t('重试')} />
      ) : (
        <Spinner />
      )}
      <div className="gs-foot">{t('移出成员时，其在本团队的 Bot 一并删除，并退出本团队所有群。')}</div>
      <Presence>
        {removing ? (
          <ConfirmActionDialog
            title={t('将 {name} 移出团队？', { name: removing.name })}
            message={t('移出后对方无法再看到该团队的群和 Bot。')}
            consequences={[t('其在本团队的 Bot 将被删除并移出所有群'), t('其将退出本团队的所有群')]}
            label={t('移出团队')}
            done={t('已移出团队')}
            run={() => teamsApi.remove(team.id, removing.userId)}
            onClose={() => setRemoving(null)}
          />
        ) : transferring ? (
          <ConfirmActionDialog
            title={t('将团队所有权转让给 {name}？', { name: transferring.name })}
            message={t('转让后你将成为管理员。')}
            consequences={[t('对方成为所有者，可归档团队、转让所有权')]}
            label={t('转让所有权')}
            done={t('所有权已转让')}
            run={() => teamsApi.transfer(team.id, transferring.userId)}
            onClose={() => setTransferring(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}

const EXPIRY = [1, 7, 30] as const
const USES = ['1', '10', 'unlimited'] as const

type CreatedInvite = {
  id: string
  url: string
  meta: string
  copied: boolean
}

function InvitesTab({ team }: { team: TeamDto }) {
  const { data, error, reload } = useGet<TeamInviteDto[]>(`/teams/${team.id}/invites`)
  const intro = useFirstReveal(`invites:${team.id}`, !!data)
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [days, setDays] = useState<(typeof EXPIRY)[number]>(7)
  const [uses, setUses] = useState<(typeof USES)[number]>('unlimited')
  const [created, setCreated] = useState<CreatedInvite | null>(null)
  const [busy, setBusy] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const usesText = (u: (typeof USES)[number]) =>
    u === 'unlimited' ? t('不限次数') : u === '1' ? t('1 次') : t('10 次')

  const create = async () => {
    setBusy(true)
    try {
      const made = await teamsApi.invite(team.id, {
        role,
        expiresInDays: days,
        maxUses: uses === 'unlimited' ? null : Number(uses),
      })
      const url = inviteLink(made.token)
      const meta = t('{role} · {days} 天 · {uses}', {
        role: ROLE_LABEL[role],
        days,
        uses: usesText(uses),
      })
      let copied = false
      try {
        await copyText(url)
        copied = true
      } catch {
        // Clipboard may be unavailable after async await; the card still offers one-click copy.
      }
      setCreated({ id: made.invite.id, url, meta, copied })
      toast({
        type: copied ? 'success' : 'info',
        message: copied ? t('已生成并复制邀请链接') : t('邀请链接已生成，请点击复制'),
      })
      reload()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id: string) => {
    if (revokingId === id) return
    setRevokingId(id)
    try {
      if (await attempt(() => teamsApi.revokeInvite(team.id, id))) {
        setCreated((cur) => (cur?.id === id ? null : cur))
        toast({ type: 'success', message: t('已撤销邀请链接') })
        reload()
      }
    } finally {
      setRevokingId((cur) => (cur === id ? null : cur))
    }
  }

  const inviteState = (i: TeamInviteDto) => {
    if (new Date(i.expiresAt) <= new Date()) return { active: false, label: t('已过期') }
    if (i.maxUses !== null && i.uses >= i.maxUses) return { active: false, label: t('已用完') }
    return {
      active: true,
      label: t('{until} 前有效', {
        until: new Date(i.expiresAt).toLocaleString(dateLocale, {
          dateStyle: 'short',
          timeStyle: 'short',
        }),
      }),
    }
  }

  const copyCreated = () => {
    if (!created) return
    void copyWithToast(created.url, t('已复制邀请链接'))
  }

  return (
    <>
      <GroupBox>
        <GroupRow label={t('加入后角色')}>
          <SegmentedControl
            aria-label={t('加入后角色')}
            value={role}
            onChange={setRole}
            items={[
              { value: 'member', label: ROLE_LABEL.member },
              { value: 'admin', label: ROLE_LABEL.admin },
            ]}
          />
        </GroupRow>
        <GroupRow label={t('有效期')}>
          <SegmentedControl
            aria-label={t('有效期')}
            value={String(days)}
            onChange={(v) => setDays(Number(v) as (typeof EXPIRY)[number])}
            items={EXPIRY.map((d) => ({ value: String(d), label: t('{n} 天', { n: d }) }))}
          />
        </GroupRow>
        <GroupRow label={t('可用次数')}>
          <SegmentedControl
            aria-label={t('可用次数')}
            value={uses}
            onChange={setUses}
            items={[
              { value: '1', label: t('1 次') },
              { value: '10', label: t('10 次') },
              { value: 'unlimited', label: t('不限') },
            ]}
          />
        </GroupRow>
      </GroupBox>
      <div className="team-invite-bar">
        <span
          className={cx('team-invite-bar__summary', role === 'admin' && 'team-invite-bar__summary--warn')}
        >
          {role === 'admin' ? <Icon name="warning" size={14} /> : null}
          {t('{role} · {days} 天有效 · {uses}', {
            role: ROLE_LABEL[role],
            days,
            uses: usesText(uses),
          })}
        </span>
        <Button variant="primary" icon="link" loading={busy} onClick={() => void create()}>
          {t('生成并复制链接')}
        </Button>
      </div>
      {created ? (
        <div
          key={created.id}
          className={cx('team-invite-result', created.copied && 'team-invite-result--copied')}
        >
          <div className="team-invite-result__head">
            <span
              className={cx(
                'team-invite-result__status',
                created.copied && 'team-invite-result__status--copied',
              )}
            >
              <Icon name={created.copied ? 'check' : 'link'} size={14} />
              <span>{created.copied ? t('已复制到剪贴板') : t('邀请链接已生成')}</span>
              <span className="team-invite-result__meta">· {created.meta}</span>
            </span>
            <span className="team-invite-result__hint">{t('仅本次显示')}</span>
          </div>
          <div className="team-invite-result__field">
            <code className="gs-mono team-invite-result__url" title={created.url}>
              {created.url}
            </code>
            <Button size="small" icon="copy" onClick={() => void copyCreated()}>
              {t('复制')}
            </Button>
          </div>
        </div>
      ) : null}
      {data?.length ? (
        <div className="team-invites__section">
          <div className="team-invites__head">
            <span>{t('邀请链接#list')}</span>
            <span className="team-invites__count">{data.length}</span>
          </div>
          <GroupBox className={intro ? 'team-rows--intro' : 'team-rows--fade'}>
            {data.map((i) => {
              const st = inviteState(i)
              return (
                <GroupRow
                  key={i.id}
                  className={st.active ? undefined : 'team-invite-row--inactive'}
                  label={
                    <span className="team-invite-row__label">
                      <Tag tone={i.role === 'admin' ? 'orange' : 'gray'}>{ROLE_LABEL[i.role]}</Tag>
                      <span className="team-invite-row__uses">
                        {t('已用 {uses}', {
                          uses: i.maxUses === null ? String(i.uses) : `${i.uses}/${i.maxUses}`,
                        })}
                      </span>
                      {i.id === created?.id ? <Tag tone="green">{t('刚刚生成')}</Tag> : null}
                      {!st.active ? <Tag tone="gray">{st.label}</Tag> : null}
                    </span>
                  }
                  description={st.active ? st.label : undefined}
                >
                  <Button
                    variant="plain"
                    size="small"
                    loading={revokingId === i.id}
                    onClick={() => void revoke(i.id)}
                  >
                    {st.active ? t('撤销') : t('移除')}
                  </Button>
                </GroupRow>
              )
            })}
          </GroupBox>
        </div>
      ) : error ? (
        <Alert variant="error" title={error} onRetry={reload} retryLabel={t('重试')} />
      ) : data ? (
        <EmptyState compact className="team-empty" icon="link" title={t('暂无邀请链接')} />
      ) : (
        <div className="team-invites__loading">
          <Spinner />
        </div>
      )}
    </>
  )
}
