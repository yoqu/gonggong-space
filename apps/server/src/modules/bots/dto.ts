import {
  AgentState,
  BOT_AVATARS,
  type BotAvatar,
  type BotDto,
  type BotHealthError,
  type MachineDto,
  type SystemInfo,
} from '@gonggong/protocol'
import { and, asc, count, desc, eq, inArray, isNull, ne, type SQL, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  botMemories,
  botShares,
  bots,
  groupBots,
  groups,
  installs,
  machines,
  mcpServers,
  plugins,
  runs,
  teamMembers,
  users,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { teamOfBot, teamUserIds } from '../teams/service.js'
import { avatarUrl } from '../users/dto.js'
import { defaultGitEmail } from './git.js'

type BotRow = typeof bots.$inferSelect
type MachineRow = typeof machines.$inferSelect

/** Values from retired looks read as the default character. */
const botRole = (avatar: string | null): BotAvatar =>
  (BOT_AVATARS as readonly string[]).includes(avatar ?? '') ? (avatar as BotAvatar) : 'role-gong'

// Rows written before AgentState (AgentInfo, a subset) read with the new fields' defaults.
const AgentStates = AgentState.array()
export const machineAgents = (m: MachineRow): AgentState[] => AgentStates.parse(m.agents)
const machineDisplayName = (m: { label: string | null; name: string }) => m.label ?? m.name

export const machineDto = (ctx: Ctx, m: MachineRow): MachineDto => ({
  id: m.id,
  ownerId: m.ownerId,
  name: machineDisplayName(m),
  hostname: m.name,
  os: m.os as MachineDto['os'],
  arch: m.arch,
  system: m.system as SystemInfo | null,
  online: ctx.hub.isOnline(m.id),
  agents: machineAgents(m),
  daemonVersion: m.daemonVersion,
  lastSeenAt: m.lastSeenAt?.toISOString() ?? null,
  features: ctx.hub.features(m.id),
  boundAt: m.boundAt.toISOString(),
  createdAt: m.createdAt.toISOString(),
})

function presence(
  ctx: Ctx,
  bot: BotRow,
  agent: AgentState | undefined,
  running: boolean,
): BotDto['presence'] {
  if (bot.binding !== 'bound') return bot.binding as BotDto['binding'] & BotDto['presence']
  if (!bot.machineId || !agent) return 'agent_missing'
  if (!ctx.hub.isOnline(bot.machineId)) return 'offline'
  return running ? 'running' : 'online'
}

const BILLING_ERROR_RE =
  /(?:insufficient[_ -]?(?:quota|balance|credit|funds)|credit balance|billing|payment required|\b402\b|out of credits|quota exceeded|exceeded.*quota|plan.*expired|subscription.*expired|欠费|余额不足|额度(?:已用完|耗尽|不足)|套餐(?:已)?过期)/i
const SUSPENDED_ERROR_RE =
  /(?:account.*(?:suspended|disabled|banned|deactivated|terminated)|organization.*(?:suspended|disabled)|api[_ -]?key.*(?:revoked|disabled)|user.*(?:banned|suspended)|停用|已禁用|已封禁|封号)/i
const AUTH_ERROR_RE =
  /(?:authentication required|"category"\s*:\s*"auth"|尚未登录或登录已过期|invalid[_ -]?api[_ -]?key|unauthorized|\b401\b|token.*expired|登录已过期|鉴权失败)/i

/** Classifies a terminal interrupted run's error text into a bot availability fault, or null for ordinary stops. */
export function classifyRunHealthError(step: string): BotHealthError | null {
  if (!step) return null
  if (BILLING_ERROR_RE.test(step)) return 'billing'
  if (SUSPENDED_ERROR_RE.test(step)) return 'suspended'
  if (AUTH_ERROR_RE.test(step)) return 'auth'
  return null
}

/** Live (non-deleted) bots matching `where`, with owner/machine names and derived presence. */
export async function listBotDtos(ctx: Ctx, where?: SQL): Promise<BotDto[]> {
  const rows = await ctx.db
    .select({
      bot: bots,
      ownerName: users.name,
      ownerRole: users.role,
      ownerDisabled: users.disabledAt,
      machine: machines,
    })
    .from(bots)
    .innerJoin(users, eq(users.id, bots.ownerId))
    .leftJoin(machines, eq(machines.id, bots.machineId))
    .where(and(isNull(bots.deletedAt), where))
    .orderBy(asc(bots.createdAt))
  if (!rows.length) return []
  const ids = rows.map((r) => r.bot.id)
  const [busy, latestEnded, memberships, shares, memCounts, mcpCounts, installCounts] = await Promise.all([
    ctx.db
      .selectDistinct({ botId: runs.botId })
      .from(runs)
      .where(and(inArray(runs.botId, ids), eq(runs.status, 'running'))),
    ctx.db
      .selectDistinctOn([runs.botId], { botId: runs.botId, status: runs.status, step: runs.step })
      .from(runs)
      .where(and(inArray(runs.botId, ids), inArray(runs.status, ['completed', 'interrupted'])))
      .orderBy(runs.botId, sql`${runs.endedAt} desc nulls last`, desc(runs.queuedAt)),
    ctx.db
      .select({ botId: groupBots.botId, n: count() })
      .from(groupBots)
      .innerJoin(groups, eq(groups.id, groupBots.groupId))
      .where(
        and(
          inArray(groupBots.botId, ids),
          isNull(groupBots.removedAt),
          eq(groupBots.guest, false),
          isNull(groups.archivedAt),
        ),
      )
      .groupBy(groupBots.botId),
    ctx.db
      .select({ botId: botShares.botId, userId: botShares.userId })
      .from(botShares)
      .where(inArray(botShares.botId, ids))
      .orderBy(asc(botShares.createdAt)),
    ctx.db
      .select({ botId: botMemories.botId, n: count() })
      .from(botMemories)
      .where(and(inArray(botMemories.botId, ids), isNull(botMemories.archivedAt)))
      .groupBy(botMemories.botId),
    ctx.db
      .select({ botId: mcpServers.botId, n: count() })
      .from(mcpServers)
      .where(and(eq(mcpServers.scope, 'bot'), inArray(mcpServers.botId, ids), eq(mcpServers.enabled, true)))
      .groupBy(mcpServers.botId),
    ctx.db
      .select({ botId: installs.scopeId, type: plugins.type, n: count() })
      .from(installs)
      .innerJoin(plugins, eq(plugins.id, installs.listingId))
      .where(
        and(
          eq(installs.scope, 'bot'),
          inArray(installs.scopeId, ids),
          eq(installs.enabled, true),
          ne(plugins.status, 'banned'),
        ),
      )
      .groupBy(installs.scopeId, plugins.type),
  ])
  const running = new Set(busy.map((r) => r.botId))
  const healthByBot = new Map<string, BotHealthError | null>()
  for (const r of latestEnded) {
    healthByBot.set(r.botId, r.status === 'interrupted' ? classifyRunHealthError(r.step) : null)
  }
  const groupCount = new Map(memberships.map((r) => [r.botId, r.n]))
  const memoryCount = new Map(memCounts.map((r) => [r.botId, r.n]))
  const mcpCount = new Map(mcpCounts.flatMap((r) => (r.botId ? [[r.botId, r.n] as const] : [])))
  const connectorCount = new Map<string, number>()
  const skillCount = new Map<string, number>()
  for (const r of installCounts) {
    if (r.type === 'skill') skillCount.set(r.botId, r.n)
    else connectorCount.set(r.botId, r.n)
  }
  return rows.map(({ bot, ownerName, ownerRole, ownerDisabled, machine }) => {
    const agent = machine
      ? machineAgents(machine).find((a) => a.kind === bot.agentKind && a.available)
      : undefined
    const healthError: BotHealthError | null = ownerDisabled ? 'suspended' : (healthByBot.get(bot.id) ?? null)
    return {
      id: bot.id,
      teamId: bot.teamId,
      name: bot.name,
      ownerId: bot.ownerId,
      ownerName,
      ownerRole: ownerRole as BotDto['ownerRole'],
      agentKind: bot.agentKind as BotDto['agentKind'],
      avatar: botRole(bot.avatar),
      followAgent: bot.avatar === 'role-agent',
      avatarUrl: avatarUrl(bot.avatarImage),
      machineId: bot.machineId,
      machineName: machine ? machineDisplayName(machine) : null,
      binding: bot.binding as BotDto['binding'],
      presence: presence(ctx, bot, agent, running.has(bot.id)),
      healthError,
      systemPrompt: bot.systemPrompt,
      tier: bot.tier as BotDto['tier'],
      triggerScope: bot.triggerScope as BotDto['triggerScope'],
      triggerList: bot.triggerList,
      access: bot.access,
      concurrency: bot.concurrency,
      createdBy: bot.createdBy,
      defaultWorkspace: bot.defaultWorkspace,
      agentVersion: agent?.version ?? null,
      agentMinVersion: agent?.minVersion ?? null,
      groupCount: groupCount.get(bot.id) ?? 0,
      model: bot.model,
      effort: bot.effort,
      catalog: agent?.catalog ?? null,
      approval: bot.approval as BotDto['approval'],
      allowlist: bot.allowlist,
      alwaysAllow: bot.alwaysAllow,
      aiReview: bot.aiReview,
      gitName: bot.gitName,
      gitEmail: bot.gitEmail,
      gitDefaultEmail: defaultGitEmail(bot.id),
      agentSettings: bot.agentSettings,
      sharedWith: shares.filter((s) => s.botId === bot.id).map((s) => s.userId),
      memoryMaintenanceEnabled: bot.memoryMaintenanceEnabled,
      memoryMaintenanceCron: bot.memoryMaintenanceCron,
      memoryMaintenanceTz: bot.memoryMaintenanceTz,
      inactivityDays: bot.inactivityDays,
      memoryCount: memoryCount.get(bot.id) ?? 0,
      connectorCount: connectorCount.get(bot.id) ?? 0,
      mcpCount: mcpCount.get(bot.id) ?? 0,
      skillCount: skillCount.get(bot.id) ?? 0,
    }
  })
}

export async function botDto(ctx: Ctx, row: Pick<BotRow, 'id'>) {
  const [dto] = await listBotDtos(ctx, eq(bots.id, row.id))
  return dto ?? fail('not_found', 'Bot 不存在')
}

/** Pushes `bot.updated` for every live bot matching `where` to its team (bots are visible team-wide). */
export async function publishBots(ctx: Ctx, where: SQL) {
  const [list, audience] = await Promise.all([
    listBotDtos(ctx, where),
    ctx.db
      .select({ botId: bots.id, userId: teamMembers.userId })
      .from(bots)
      .innerJoin(teamMembers, eq(teamMembers.teamId, bots.teamId))
      .innerJoin(users, and(eq(users.id, teamMembers.userId), isNull(users.disabledAt)))
      .where(where),
  ])
  for (const bot of list)
    ctx.bus.publish(
      audience.filter((a) => a.botId === bot.id).map((a) => a.userId),
      { t: 'bot.updated', bot },
    )
  return list
}

export async function publishBot(ctx: Ctx, id: string) {
  const [bot] = await publishBots(ctx, eq(bots.id, id))
  return bot ?? fail('not_found', 'Bot 不存在')
}

export async function publishBotRemoved(ctx: Ctx, botId: string) {
  ctx.bus.publish(await teamUserIds(ctx, await teamOfBot(ctx, botId)), { t: 'bot.removed', botId })
}
