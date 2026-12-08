import {
  AGENT_META,
  type AgentKind,
  agentConfigLabel,
  type BotDto,
  type BotRole,
  type BotRunOptions,
  clientRunsAgent,
  compareVersions,
  type MachineDto,
  type TriggerScope,
} from '@gonggong/protocol'
import { refreshNotifCount, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api, avatarForm } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { type AvatarStatus, toast } from '../../ui'

export const BINDING_LABEL: Record<BotDto['binding'], string> = {
  bound: t('已绑定'),
  pending_confirm: t('待确认'),
  pending_bind: t('待绑定'),
}

export const PRESENCE: Record<BotDto['presence'], { label: string; color: string }> = {
  online: { label: t('在线空闲'), color: 'var(--system-green)' },
  running: { label: t('运行中'), color: 'var(--system-blue)' },
  offline: { label: t('离线'), color: 'var(--system-gray)' },
  agent_missing: { label: t('Agent 缺失'), color: 'var(--system-orange)' },
  pending_bind: { label: t('不可触发'), color: 'var(--system-gray)' },
  pending_confirm: { label: t('不可触发'), color: 'var(--system-gray)' },
}

// Busy is blue, not the avatar's red busy (red reads as an error); not triggerable shows as offline.
const DOT: Record<BotDto['presence'], AvatarStatus> = {
  online: 'online',
  running: 'running',
  offline: 'offline',
  agent_missing: 'away',
  pending_bind: 'offline',
  pending_confirm: 'offline',
}

/** Avatar props for a bot's presence dot; none for a deleted bot. */
export const presenceBadge = (b: Pick<BotDto, 'presence'> | undefined) =>
  b ? { status: DOT[b.presence], statusLabel: PRESENCE[b.presence].label } : {}

const SHORT_STATE: Partial<Record<BotDto['presence'], string>> = {
  online: t('在线'),
  running: t('运行中'),
  offline: t('离线'),
  agent_missing: t('Agent 缺失'),
}

/** Sidebar line, e.g. `wanglei-mbp · 在线`, or the binding state while not bound; missing parts are left out. */
export const botStateText = (b: BotDto) =>
  b.binding === 'bound'
    ? [b.machineName, SHORT_STATE[b.presence]].filter(Boolean).join(' · ')
    : BINDING_LABEL[b.binding]

/** Head of a DM's subtitle: `mbp · 离线 · 仅你和你的 Bot · `. */
export const dmLead = (bots: BotDto[], botId: string | undefined, sharer: string | undefined) => {
  const b = bots.find((x) => x.id === botId)
  return (
    (b ? `${botStateText(b)} · ` : '') +
    (sharer ? t('{owner} 共享的 Bot · ', { owner: sharer }) : t('仅你和你的 Bot · '))
  )
}

/** The same line under its machine (机器与 Bot), the agent in place of the machine: `Claude Code · 在线`. */
export const botStateUnderMachine = (b: BotDto) =>
  b.binding === 'bound'
    ? [AGENT_META[b.agentKind].name, SHORT_STATE[b.presence]].filter(Boolean).join(' · ')
    : BINDING_LABEL[b.binding]

export const agentLine = (b: BotDto) =>
  [AGENT_META[b.agentKind].name, b.agentVersion].filter(Boolean).join(' ')
export const agentCliVersion = (b: BotDto) =>
  b.agentVersion ? `${AGENT_META[b.agentKind].cli} ${b.agentVersion}` : '--'

/** The reported CLI is older than the bundled ACP adapter supports. */
export const agentOutdated = (b: BotDto) =>
  !!b.agentVersion && !!b.agentMinVersion && compareVersions(b.agentVersion, b.agentMinVersion) < 0

export const reportedAgent = (m: MachineDto, kind: AgentKind) =>
  m.agents.find((a) => a.kind === kind && a.available)

/** Offline and never reported: whether an agent is installed is not known yet (待检测, not 未安装). */
export const agentsUndetected = (m: MachineDto) => !m.online && m.agents.length === 0

/** Why an agent on a machine is not ready yet: never probed while offline vs. probed and not installed. */
export const agentUnavailableText = (
  machine: MachineDto | undefined,
  agent: string,
  machineName = machine?.name ?? '',
) =>
  machine && agentsUndetected(machine)
    ? t('{machine} 还没上线检测 {agent}，上线并检测到后自动可用。', { machine: machineName, agent })
    : t('{machine} 未上报 {agent}。在这台电脑安装并重新检测后自动可用。', { machine: machineName, agent })

/**
 * Whether a machine's client can run an agent: one from before the agent was added never offers it. Features are
 * known only while the machine is connected, so an agent the client has reported counts too (offline, reconnecting).
 */
export const clientRuns = (m: MachineDto | null | undefined, kind: AgentKind) =>
  !m || clientRunsAgent(m.features, kind) || m.agents.some((a) => a.kind === kind)

const saveBot = (bot: BotDto) => {
  useWorkspace.getState().applyEvent({ t: 'bot.updated', bot })
  return bot
}

/** PATCH /bots/:id; approval rules, AI review and the git identity are the owner's alone (plan J9). */
export type BotPatch = Partial<
  Pick<
    BotDto,
    | 'name'
    | 'agentKind'
    | 'systemPrompt'
    | 'tier'
    | 'triggerScope'
    | 'triggerList'
    | 'access'
    | 'model'
    | 'effort'
    | 'concurrency'
    | 'alwaysAllow'
    | 'aiReview'
    | 'gitName'
    | 'gitEmail'
    | 'agentSettings'
    | 'memoryMaintenanceEnabled'
    | 'memoryMaintenanceCron'
    | 'memoryMaintenanceTz'
    | 'inactivityDays'
  > & { avatar: BotRole; provider: string }
>

export const botsApi = {
  create: (body: {
    name: string
    ownerId: string
    agentKind: AgentKind
    machineId: string | null
    systemPrompt: string
    avatar: BotRole
    model: string | null
    effort: string | null
    provider?: string
  }) => api.post<BotDto>('/bots', body).then(saveBot),
  update: (id: string, body: BotPatch) => api.patch<BotDto>(`/bots/${id}`, body).then(saveBot),
  uploadAvatar: (id: string, image: Blob) =>
    api.put<BotDto>(`/bots/${id}/avatar`, avatarForm(image)).then(saveBot),
  removeAvatar: (id: string) => api.del<BotDto>(`/bots/${id}/avatar`).then(saveBot),
  share: (id: string, userIds: string[]) => api.put<BotDto>(`/bots/${id}/shares`, { userIds }).then(saveBot),
  setDefaultWorkspace: (id: string, path: string | null) =>
    api.put<BotDto>(`/bots/${id}/default-workspace`, { path }).then(saveBot),
  remove: async (id: string) => {
    await api.del(`/bots/${id}`)
    useWorkspace.getState().applyEvent({ t: 'bot.removed', botId: id })
  },
  confirm: async (id: string) => {
    const bot = saveBot(await api.post<BotDto>(`/bots/${id}/confirm`))
    await refreshNotifCount()
    return bot
  },
}

export const confirmBot = (id: string) =>
  botsApi
    .confirm(id)
    .then((b) => toast({ type: 'success', message: t('{name} 已确认', { name: b.name }) }))
    .catch(toastError)

export const TRIGGER_SCOPE_LABEL: Record<TriggerScope, string> = {
  all: t('任何群成员'),
  list: t('指定名单'),
  self: t('仅本人'),
}

/** Candidate bots by name, in order; removed ones read 已移出. */
export function useBotNames(botIds: string[]) {
  const bots = useWorkspace((s) => s.bots)
  return botIds.map((id) => bots.find((b) => b.id === id)?.name ?? t('已移出'))
}

/** Candidates in order, each with its own model and thought level when configured. */
export const botsText = (s: { botIds: string[]; runOptions: BotRunOptions }, names: string[]) =>
  s.botIds
    .map((id, i) => {
      const pick = s.runOptions[id]
      const name = names[i] ?? ''
      return pick
        ? `${name}（${agentConfigLabel(null, pick.model ?? null, pick.effort ?? null, (key) => t.text({ key }))}）`
        : name
    })
    .join(' → ')
