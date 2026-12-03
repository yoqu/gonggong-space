import {
  type RepoDto,
  SYSTEM_PARAM_VIEW,
  TEAM_PARAM_KEYS,
  type TeamDto,
  type TeamGroupDto,
  type TeamOnboardingDto,
  type TeamOnboardingReq,
  type TeamParams,
  type TeamParamsDto,
} from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  Button,
  Dialog,
  EmptyState,
  GroupBox,
  GroupRow,
  NoGroupsArt,
  Presence,
  Select,
  Spinner,
  Stepper,
  Tag,
  TextField,
  useFlash,
} from '../../ui'
import { AuditPanel } from '../admin/AuditPage'
import { McpLayerList, McpSaved, useMcpLayer } from '../config/ConfigPage'
import { SkillLayerList, SkillLayerView } from '../config/SkillLayer'
import { ConversationStatsPanel } from '../conversation-stats/ConversationStatsPanel'
import { InstalledSection, InstallList } from '../market/InstallList'
import { MarketReviewList } from '../market/ReviewList'
import { PluginLayerList } from '../plugins/PluginLayer'
import { SecretLayerList } from '../secrets/SecretLayer'
import { UsageWorkspace } from '../usage/UsageWorkspace'
import { useFirstReveal } from './reveal'
import { teamsApi } from './store'
import { TakeoverDialog } from './TakeoverDialog'
import '../config/config.css'

/** 团队设置 · MCP: the team layer, over the platform one and under each group's (plan D8). */
export function TeamMcpTab({
  team,
  onDirtyChange,
  onSavingChange,
}: {
  team: TeamDto
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const layer = useMcpLayer(`/teams/${team.id}/mcp`)
  useEffect(() => {
    onSavingChange?.(layer.busy)
  }, [layer.busy, onSavingChange])
  useEffect(() => () => onSavingChange?.(false), [onSavingChange])
  return (
    <>
      <div className="gs-note">
        {t('对本团队所有群生效；与平台层同名时以团队层为准，群管理员可在群设置中再覆盖。')}
      </div>
      <McpLayerList layer={layer} tag={t('团队层')} onDirtyChange={onDirtyChange} />
      <McpSaved force={layer.savedForce} />
    </>
  )
}

/** 团队设置 · 密钥: the team layer, over the platform one and under each group's (plan 团队密钥 §9). */
export function TeamSecretsTab({ team }: { team: TeamDto }) {
  const bots = useWorkspace((s) => s.bots).filter((b) => b.teamId === team.id)
  return (
    <>
      <div className="gs-note">
        {t('对本团队所有群生效；Bot 运行时以同名环境变量注入。群管理员可在群设置中用同名密钥覆盖。')}
      </div>
      <SecretLayerList base={`/teams/${team.id}/secrets`} scope="team" bots={bots} />
    </>
  )
}

/** 团队设置 · Skill: the team layer, over the platform one and under each group's. */
export function TeamSkillTab({ team, onClose }: { team: TeamDto; onClose: () => void }) {
  return (
    <>
      <div className="gs-note">
        {t('对本团队所有群生效；与平台层同名时以团队层为准，群管理员可在群设置中再覆盖。')}
      </div>
      <SkillLayerList base={`/teams/${team.id}/skills`} tag={t('团队层')} />
      <InstalledSection base={`/teams/${team.id}`} onLeave={onClose} />
    </>
  )
}

/**
 * 团队设置 · Skill for a member: the team's own skills and what it installed, read-only (changes go through 申请引入
 * in the market).
 */
export function TeamInstallsView({ team }: { team: TeamDto }) {
  return (
    <>
      <div className="gs-note">{t('对本团队所有群生效；由团队管理员维护，你可以在市场里申请引入。')}</div>
      <SkillLayerView base={`/teams/${team.id}/skills`} />
      <InstalledSection base={`/teams/${team.id}`} readOnly />
    </>
  )
}

/** 团队设置 · 仓库: the team's repos, each opening what is installed for groups working in it. */
export function TeamReposTab({ team, readOnly = false }: { team: TeamDto; readOnly?: boolean }) {
  const { data, error, loading, reload } = useGet<RepoDto[]>(`/teams/${team.id}/repos`)
  const intro = useFirstReveal(`repos:${team.id}`, !!data)
  const [open, setOpen] = useState<string | null>(null)
  if (!data)
    return error ? (
      <Alert variant="error" description={error} retrying={loading} onRetry={reload} />
    ) : (
      <Spinner />
    )
  return (
    <>
      <div className="gs-note">{t('对主仓库是它的群生效；优先于团队层，群层可再覆盖。')}</div>
      {data.length ? (
        <GroupBox className={intro ? 'team-rows--intro' : 'team-rows--fade'}>
          {data.map((r) => (
            <GroupRow key={r.id} label={r.name} description={r.key}>
              <Button
                variant="plain"
                size="small"
                aria-label={
                  open === r.id ? t('收起 {name}', { name: r.name }) : t('展开 {name}', { name: r.name })
                }
                onClick={() => setOpen(open === r.id ? null : r.id)}
              >
                {open === r.id ? t('收起') : t('展开')}
              </Button>
            </GroupRow>
          ))}
        </GroupBox>
      ) : (
        <EmptyState compact className="team-empty" icon="folder-git" title={t('团队里还没有仓库')} />
      )}
      {open ? (
        <div key={open} className="team-repo-installs">
          <div className="cfg__eyebrow">
            {t('「{name}」已引入', { name: data.find((r) => r.id === open)?.name ?? '' })}
          </div>
          <InstallList base={`/teams/${team.id}/repos/${open}`} readOnly={readOnly} />
        </div>
      ) : null}
    </>
  )
}

/** 团队设置 · 待审核: the team's market versions waiting for an admin's review. */
export function TeamReviewsTab({ team }: { team: TeamDto }) {
  return <MarketReviewList path={`/market/reviews?teamId=${team.id}`} />
}

/** 团队设置 · 插件: the team layer, over the platform one and under each group's; groups turn them on. */
export function TeamPluginsTab({ team }: { team: TeamDto }) {
  return (
    <>
      <div className="gs-note">
        {t('对本团队所有群可见，群管理员在群设置中启用；与平台层同名时以团队层为准。')}
      </div>
      <PluginLayerList base={`/teams/${team.id}/plugins`} />
    </>
  )
}

const VIEW = new Map(SYSTEM_PARAM_VIEW.map((v) => [v.key, v]))

/** 团队设置 · 参数: the team's overrides; empty fields inherit the platform value shown as placeholder (plan D9). */
export function TeamParamsTab({
  team,
  onDirtyChange,
  onSavingChange,
}: {
  team: TeamDto
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const { data, error, loading, reload } = useGet<TeamParamsDto>(`/teams/${team.id}/params`)
  const [draft, setDraft] = useState<TeamParams | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, flashSaved] = useFlash()
  useEffect(() => {
    if (data) setDraft(data.overrides)
  }, [data])
  const dirty = !!data && !!draft && TEAM_PARAM_KEYS.some((k) => draft[k] !== data.overrides[k])
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    onSavingChange?.(busy)
  }, [busy, onSavingChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => () => onSavingChange?.(false), [onSavingChange])
  if (!data || !draft)
    return error ? (
      <Alert variant="error" description={error} retrying={loading} onRetry={reload} />
    ) : (
      <Spinner />
    )
  const save = async () => {
    setBusy(true)
    if (await attempt(() => teamsApi.update(team.id, { params: draft }))) {
      flashSaved()
      reload()
    }
    setBusy(false)
  }
  return (
    <>
      <GroupBox>
        {TEAM_PARAM_KEYS.map((key) => {
          const view = VIEW.get(key)
          const label = view ? t.text({ key: view.label }) : key
          const unit = view ? t.text({ key: view.unit }) : ''
          return (
            <GroupRow
              key={key}
              label={label}
              description={
                draft[key] === undefined
                  ? t('继承平台值 {value}', { value: `${data.platform[key]} ${unit}` })
                  : undefined
              }
            >
              {draft[key] === undefined ? null : (
                <Button
                  variant="plain"
                  size="small"
                  aria-label={t('{name}：恢复继承', { name: label })}
                  onClick={() =>
                    setDraft(Object.fromEntries(Object.entries(draft).filter(([k]) => k !== key)))
                  }
                >
                  {t('恢复继承')}
                </Button>
              )}
              <Stepper
                live
                aria-label={label}
                unit={unit}
                min={1}
                width={80}
                placeholder={String(data.platform[key])}
                value={draft[key] ?? null}
                onChange={(v) => setDraft({ ...draft, [key]: v })}
                onClear={() => setDraft(Object.fromEntries(Object.entries(draft).filter(([k]) => k !== key)))}
              />
            </GroupRow>
          )
        })}
      </GroupBox>
      <div className="team-actions">
        <Button variant="primary" disabled={!dirty} loading={busy} done={saved} onClick={() => void save()}>
          {busy ? t('保存中…') : saved ? t('已保存') : t('保存')}
        </Button>
      </div>
      <div className="gs-foot">
        {t('留空沿用平台默认值；群管理员可在群设置中再调整群级参数。保存后对新会话生效。')}
      </div>
    </>
  )
}

/** 团队设置 · 新手群: where new members land, the bot they are told to @, and the example questions. */
export function TeamOnboardingTab({
  team,
  onDirtyChange,
  onSavingChange,
}: {
  team: TeamDto
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const { data, error, loading, reload } = useGet<TeamOnboardingDto>(`/teams/${team.id}/onboarding`)
  const [draft, setDraft] = useState<TeamOnboardingReq | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, flashSaved] = useFlash()
  useEffect(() => {
    if (data) setDraft({ groupId: data.groupId, botId: data.botId, examples: data.examples })
  }, [data])
  const dirty =
    !!data &&
    !!draft &&
    (draft.groupId !== data.groupId ||
      draft.botId !== data.botId ||
      draft.examples.some((q, i) => q !== data.examples[i]))
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    onSavingChange?.(busy)
  }, [busy, onSavingChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => () => onSavingChange?.(false), [onSavingChange])
  if (!data || !draft)
    return error ? (
      <Alert variant="error" description={error} retrying={loading} onRetry={reload} />
    ) : (
      <Spinner />
    )
  const options = data.options ?? []
  const bots = options.find((g) => g.id === draft.groupId)?.bots ?? []
  const save = async () => {
    setBusy(true)
    if (await attempt(() => api.put(`/teams/${team.id}/onboarding`, draft))) {
      flashSaved()
      reload()
    }
    setBusy(false)
  }
  return (
    <>
      <GroupBox>
        <GroupRow label={t('新手群')} description={t('新成员加入团队时自动进这个群')}>
          <Select
            label={t('新手群')}
            value={draft.groupId ?? ''}
            options={[
              { value: '', label: t('不设置') },
              ...options.map((g) => ({ value: g.id, label: g.name })),
            ]}
            onChange={(id) =>
              setDraft({
                ...draft,
                groupId: id || null,
                botId: options.find((g) => g.id === id)?.bots[0]?.id ?? null,
              })
            }
          />
        </GroupRow>
        <GroupRow label={t('默认助手 Bot')} description={t('欢迎新成员，并请他们有问题 @ 它')}>
          <Select
            label={t('默认助手 Bot')}
            disabled={!draft.groupId}
            value={draft.botId ?? ''}
            options={[
              { value: '', label: t('不设置') },
              ...bots.map((b) => ({ value: b.id, label: b.name })),
            ]}
            onChange={(id) => setDraft({ ...draft, botId: id || null })}
          />
        </GroupRow>
      </GroupBox>
      <GroupBox>
        {draft.examples.map((q, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: always three fixed slots
          <GroupRow key={i} label={t('示例问题 {n}', { n: i + 1 })}>
            <TextField
              aria-label={t('示例问题 {n}', { n: i + 1 })}
              value={q}
              maxLength={100}
              onChange={(e) =>
                setDraft({ ...draft, examples: draft.examples.map((x, j) => (j === i ? e.target.value : x)) })
              }
            />
          </GroupRow>
        ))}
      </GroupBox>
      <div className="team-actions">
        <Button
          variant="primary"
          disabled={!dirty || draft.examples.some((q) => !q.trim())}
          loading={busy}
          done={saved}
          onClick={() => void save()}
        >
          {busy ? t('保存中…') : saved ? t('已保存') : t('保存')}
        </Button>
      </div>
      <div className="gs-foot">
        {t('已关联飞书的新成员会收到默认助手发来的欢迎卡片，点示例问题即在新手群里提问。')}
      </div>
    </>
  )
}

/** 团队设置 · 群: every group of the team; admins open theirs, view or take over the others (plan D19). */
export function TeamGroupsTab({ team }: { team: TeamDto }) {
  const { data, error, loading, reload } = useGet<TeamGroupDto[]>(`/teams/${team.id}/groups`)
  const intro = useFirstReveal(`groups:${team.id}`, !!data)
  const navigate = useNavigate()
  const [open, setOpen] = useState<TeamGroupDto | null>(null)
  const [taking, setTaking] = useState<TeamGroupDto | null>(null)
  if (!data)
    return error ? (
      <Alert variant="error" description={error} retrying={loading} onRetry={reload} />
    ) : (
      <Spinner />
    )
  const go = (id: string) => navigate(`/g/${id}`)
  return (
    <>
      {data.length ? (
        <GroupBox className={intro ? 'team-rows--intro' : 'team-rows--fade'}>
          {data.map((g) => (
            <GroupRow
              key={g.id}
              label={
                <span className="team-group__name">
                  {g.name}
                  {g.archivedAt ? <Tag tone="gray">{t('已归档')}</Tag> : null}
                </span>
              }
              description={t('{members} 位成员 · {bots} 个 Bot', { members: g.members, bots: g.bots })}
            >
              <span className="team-group__ops">
                <Button variant="plain" size="small" onClick={() => setOpen(g)}>
                  {t('查看成员')}
                </Button>
                {g.archivedAt ? null : g.joined ? (
                  <Button variant="plain" size="small" onClick={() => go(g.id)}>
                    {t('打开')}
                  </Button>
                ) : (
                  <>
                    <Button variant="plain" size="small" onClick={() => go(g.id)}>
                      {t('查看')}
                    </Button>
                    <Button variant="plain" size="small" onClick={() => setTaking(g)}>
                      {t('进群并成为管理员')}
                    </Button>
                  </>
                )}
              </span>
            </GroupRow>
          ))}
        </GroupBox>
      ) : (
        <EmptyState className="team-empty" illustration={<NoGroupsArt />} title={t('团队里还没有群')} />
      )}
      <Presence>
        {open ? (
          <Dialog
            open
            title={t('「{name}」的成员', { name: open.name })}
            width={420}
            onClose={() => setOpen(null)}
            actions={[
              { label: t('完成'), variant: 'primary', onClick: () => setOpen(null), autoFocus: true },
            ]}
          >
            <GroupBox>
              {open.memberNames.map((name) => (
                <GroupRow key={name} label={name}>
                  <Avatar name={name} size={22} />
                </GroupRow>
              ))}
            </GroupBox>
          </Dialog>
        ) : taking ? (
          <TakeoverDialog
            teamId={team.id}
            group={taking}
            onDone={() => go(taking.id)}
            onClose={() => setTaking(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}

/** 团队设置 · 会话统计: the team's conversations, messages and runs. */
export function TeamConversationStatsTab({ team }: { team: TeamDto }) {
  return <ConversationStatsPanel base={`/teams/${team.id}/conversation-stats`} />
}

/** 团队设置 · 用量: the admin console's analytics, scoped to every bot of the team. */
export function TeamUsageTab({ team }: { team: TeamDto }) {
  return <UsageWorkspace base={`/teams/${team.id}/usage`} showTeamFilter={false} />
}

/** 团队设置 · 审计: the team's own rows (audit_logs.team_id). */
export function TeamAuditTab({ team }: { team: TeamDto }) {
  return <AuditPanel base={`/teams/${team.id}/audit`} />
}
