import { randomUUID } from 'node:crypto'
import {
  AGENT_META,
  type AgentKind,
  type BotOwnerDto,
  type BotPlaceDto,
  type BotRecentDto,
  BotSharesReq,
  CreateBotReq,
  clientRunsAgent,
  type DaemonBotDto,
  effortName,
  fitEffort,
  GroupBotConfigReq,
  GroupBotTierReq,
  INHERIT_PROVIDER,
  modelName,
  type Tier,
  UpdateBotReq,
} from '@gonggong/protocol'
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { requireMachine } from '../../daemon/auth.js'
import {
  bots,
  feishuApps,
  groupBots,
  groupRepos,
  groups,
  machines,
  runs,
  teamMembers,
  teams,
  threadSessions,
  users,
} from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { fail } from '../../lib/errors.js'
import { idParam, isUuid } from '../../lib/ids.js'
import { assertNotDemo } from '../admin/params.js'
import { requireUser, type SessionUser } from '../auth/session.js'
import { reloadFeishu } from '../feishu/gateway.js'
import { teamParams } from '../groups/params.js'
import { publishDmsOf } from '../groups/service.js'
import { postEvent } from '../messages/service.js'
import { notify } from '../notifications/notify.js'
import { UNFINISHED } from '../runs/dto.js'
import { stepI18nOf } from '../runs/step.js'
import { stopRuns } from '../runs/stop.js'
import { leaveBots } from '../sync/switch.js'
import { currentTeam, requireTeam } from '../teams/service.js'
import { publishBotState, RESET_SESSION, splitExtras, updateBotState } from '../workspaces/state.js'
import { normalizeAllowlist } from './allowlist.js'
import { confirmBot } from './binding.js'
import { botCapabilities } from './capabilities.js'
import {
  assertBotAgentSettings,
  assertCanConfigure,
  assertPick,
  choiceCatalog,
  pickCatalog,
  providersCmd,
} from './config.js'
import { botDto, listBotDtos, machineDto, publishBot, publishBotRemoved, publishBots } from './dto.js'
import { setShares } from './shares.js'
import { applyTier, assertTierAllowed, TIER_LABEL } from './tier.js'

type BotRow = typeof bots.$inferSelect
type IdParams = { Params: { id: string } }

export async function loadBot(ctx: Ctx, rawId: string) {
  const id = idParam(rawId, 'Bot 不存在')
  const [bot] = await ctx.db
    .select()
    .from(bots)
    .where(and(eq(bots.id, id), isNull(bots.deletedAt)))
  return bot ?? fail('not_found', 'Bot 不存在')
}

async function assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
  const [taken] = await ctx.db
    .select({ id: bots.id })
    .from(bots)
    .where(and(eq(bots.name, name), isNull(bots.deletedAt), exceptId ? ne(bots.id, exceptId) : undefined))
  if (taken) fail('conflict', '名称「{name}」已被占用', { name })
}

/** Trigger lists name members of the bot's team. */
async function assertUsers(ctx: Ctx, teamId: string, ids: string[]) {
  const unique = [...new Set(ids)]
  if (!unique.length) return
  const found = unique.every(isUuid)
    ? await ctx.db
        .select({ id: teamMembers.userId })
        .from(teamMembers)
        .where(and(eq(teamMembers.teamId, teamId), inArray(teamMembers.userId, unique)))
    : []
  if (found.length !== unique.length) fail('invalid', '指定名单包含不存在的成员')
}

export const canManage = (user: { id: string; role: string }, bot: { ownerId: string }) =>
  user.id === bot.ownerId || user.role === 'sysadmin'

export function assertCanManage(user: SessionUser, bot: BotRow) {
  if (!canManage(user, bot)) fail('forbidden', '只有 Bot 主人或系统管理员可以修改该 Bot')
}

/** Sysadmin actions on someone else's bot are audited (spec 9: all admin operations). */
export async function auditForeign(
  ctx: Ctx,
  user: SessionUser,
  bot: BotRow,
  action: string,
  detail: object = {},
) {
  if (user.id !== bot.ownerId)
    await audit(ctx, {
      category: 'admin',
      actorUserId: user.id,
      teamId: bot.teamId,
      action,
      detail: { botId: bot.id, name: bot.name, ownerId: bot.ownerId, ...detail },
    })
}

export function botRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    const pending = new Set<Promise<unknown>>()
    const onMachine = (machineId: string) => {
      const p = publishBots(ctx, eq(bots.machineId, machineId))
        .catch((err) => app.log.error(err))
        .finally(() => pending.delete(p))
      pending.add(p)
    }
    ctx.hub.on('online', onMachine)
    ctx.hub.on('offline', onMachine)
    app.addHook('onClose', async () => {
      ctx.hub.off('online', onMachine)
      ctx.hub.off('offline', onMachine)
      await Promise.all(pending)
    })

    app.get('/api/bots', async (req) => {
      const user = await requireUser(ctx, req)
      return listBotDtos(ctx, eq(bots.teamId, await currentTeam(ctx, req, user.id)))
    })

    app.get('/api/bots/owners', async (req): Promise<BotOwnerDto[]> => {
      const user = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, user.id)
      const owners = await ctx.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .innerJoin(teamMembers, and(eq(teamMembers.userId, users.id), eq(teamMembers.teamId, teamId)))
        .where(and(isNull(users.disabledAt), user.role === 'sysadmin' ? undefined : eq(users.id, user.id)))
        .orderBy(asc(users.createdAt))
      const owned = await ctx.db
        .select()
        .from(machines)
        .where(
          and(
            inArray(
              machines.ownerId,
              owners.map((o) => o.id),
            ),
            isNull(machines.revokedAt),
          ),
        )
        .orderBy(asc(machines.createdAt))
      return owners.map((o) => ({
        ...o,
        machines: owned.filter((m) => m.ownerId === o.id).map((m) => machineDto(ctx, m)),
      }))
    })

    app.get('/api/bots/recent', async (req): Promise<BotRecentDto[]> => {
      const user = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, user.id)
      // Per group like /activity, so runs_group_bot_started is read instead of every run of the bot.
      const lastUsedAt = sql<Date | null>`max((select max(r.started_at) from runs r
        where r.group_id = ${groupBots.groupId} and r.bot_id = ${groupBots.botId}))`.mapWith(runs.startedAt)
      const rows = await ctx.db
        .select({ botId: groupBots.botId, lastUsedAt })
        .from(groupBots)
        .innerJoin(bots, eq(bots.id, groupBots.botId))
        .where(and(eq(bots.ownerId, user.id), eq(bots.teamId, teamId), isNull(bots.deletedAt)))
        .groupBy(groupBots.botId)
      return rows
        .flatMap((r) => (r.lastUsedAt ? [{ botId: r.botId, lastUsedAt: r.lastUsedAt.toISOString() }] : []))
        .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
    })

    app.get<IdParams>('/api/bots/:id', async (req) => {
      const user = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      await requireTeam(ctx, user.id, bot.teamId)
      return botDto(ctx, bot)
    })

    app.get<{ Params: { id: string }; Querystring: { groupId?: string } }>(
      '/api/bots/:id/capabilities',
      async (req) => {
        const user = await requireUser(ctx, req)
        return botCapabilities(ctx, user, req.params.id, req.query.groupId)
      },
    )

    app.get<IdParams>('/api/bots/:id/activity', async (req): Promise<BotPlaceDto[]> => {
      const user = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      if (!canManage(user, bot)) fail('forbidden', '仅 Bot 主人或系统管理员可查看该 Bot 的工作情况')
      const places = await ctx.db
        .select({
          groupId: groups.id,
          groupName: groups.name,
          groupKind: groups.kind,
          workspacePath: groupBots.workspacePath,
          extraDirs: groupBots.extraDirs,
          repoPaths: groupBots.repoPaths,
          activeWorkspaceId: groupBots.activeWorkspaceId,
          // Per group, so runs_group_bot_started reads one row instead of every run of the bot.
          lastRunAt: sql`(select max(r.started_at) from runs r
            where r.group_id = ${groupBots.groupId} and r.bot_id = ${groupBots.botId})`.mapWith(
            runs.startedAt,
          ),
        })
        .from(groupBots)
        .innerJoin(groups, eq(groups.id, groupBots.groupId))
        .where(
          and(
            eq(groupBots.botId, bot.id),
            isNull(groupBots.removedAt),
            eq(groupBots.guest, false),
            isNull(groups.archivedAt),
          ),
        )
      const live = await ctx.db
        .select({
          id: runs.id,
          groupId: runs.groupId,
          status: runs.status,
          step: runs.step,
          stepI18n: runs.stepI18n,
          startedAt: runs.startedAt,
        })
        .from(runs)
        .where(and(eq(runs.botId, bot.id), inArray(runs.status, UNFINISHED)))
        .orderBy(desc(runs.queuedAt))
      const extras = places.length
        ? await ctx.db
            .select({ id: groupRepos.id, groupId: groupRepos.groupId })
            .from(groupRepos)
            .where(
              and(
                inArray(
                  groupRepos.groupId,
                  places.map((p) => p.groupId),
                ),
                eq(groupRepos.isPrimary, false),
              ),
            )
        : []
      const dtos = places.map(({ extraDirs, repoPaths, activeWorkspaceId, ...p }): BotPlaceDto => {
        const run = live.find((r) => r.groupId === p.groupId)
        const mine = extras.filter((r) => r.groupId === p.groupId)
        return {
          ...p,
          dirs: splitExtras(mine, { extraDirs, repoPaths, activeWorkspaceId }).extraDirs,
          groupKind: p.groupKind as BotPlaceDto['groupKind'],
          lastRunAt: p.lastRunAt?.toISOString() ?? null,
          run: run
            ? {
                id: run.id,
                status: run.status as NonNullable<BotPlaceDto['run']>['status'],
                step: run.step,
                ...stepI18nOf(run),
                startedAt: run.startedAt?.toISOString() ?? null,
              }
            : null,
        }
      })
      return dtos.sort((a, b) => +!a.run - +!b.run || (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''))
    })

    app.post('/api/bots', async (req) => {
      const user = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, user.id)
      const body = CreateBotReq.parse(req.body)
      const name = body.name.trim()
      if (!name) fail('invalid', '名称不能为空')
      if (body.ownerId !== user.id && user.role !== 'sysadmin') fail('forbidden', '成员只能为自己创建 Bot')
      const [owner] = isUuid(body.ownerId)
        ? await ctx.db
            .select({ id: users.id })
            .from(users)
            .innerJoin(teamMembers, and(eq(teamMembers.userId, users.id), eq(teamMembers.teamId, teamId)))
            .where(and(eq(users.id, body.ownerId), isNull(users.disabledAt)))
        : []
      if (!owner) return fail('invalid', 'Bot 主人不存在或已停用')
      const ownerMachines = await ctx.db
        .select({ id: machines.id })
        .from(machines)
        .where(and(eq(machines.ownerId, owner.id), isNull(machines.revokedAt)))
      if (body.machineId === null) {
        if (ownerMachines.length) fail('invalid', '请选择运行电脑')
      } else if (!ownerMachines.some((m) => m.id === body.machineId)) {
        fail('invalid', '选中的电脑不属于 Bot 主人或已解绑')
      }
      await assertNameFree(ctx, name)
      const provider = body.provider ?? INHERIT_PROVIDER
      if (provider !== INHERIT_PROVIDER && (owner.id !== user.id || !body.machineId))
        fail('forbidden', '只能在自己的电脑上设置 Bot 的供应商')
      if (body.model || body.effort) {
        const catalog = body.machineId
          ? await choiceCatalog(ctx, { machineId: body.machineId, agentKind: body.agentKind }, provider)
          : null
        assertPick(catalog, { model: body.model, effort: body.effort }, null)
      }
      // The machine takes the choice first: a provider it rejects leaves no bot behind.
      const id = randomUUID()
      if (provider !== INHERIT_PROVIDER && body.machineId) {
        await providersCmd(ctx, body.machineId, {
          action: 'use',
          agent: body.agentKind,
          botId: id,
          choice: provider,
        })
      }

      const binding = !body.machineId ? 'pending_bind' : owner.id === user.id ? 'bound' : 'pending_confirm'
      const [bot] = (await ctx.db
        .insert(bots)
        .values({
          id,
          teamId,
          name,
          ownerId: owner.id,
          agentKind: body.agentKind,
          machineId: body.machineId,
          binding,
          systemPrompt: body.systemPrompt,
          avatar: body.avatar,
          model: body.model,
          effort: body.effort,
          concurrency: (await teamParams(ctx.db, teamId)).botConcurrencyDefault,
          createdBy: user.id,
        })
        .returning()) as [BotRow]
      if (binding === 'pending_confirm')
        await notify(ctx, owner.id, 'bot_confirm', { botId: bot.id, botName: name, byName: user.name })
      await auditForeign(ctx, user, bot, 'bot.create')
      if (provider !== INHERIT_PROVIDER)
        await audit(ctx, {
          category: 'admin',
          actorUserId: user.id,
          action: 'bot.provider',
          detail: { machineId: bot.machineId, botId: bot.id },
        })
      return publishBot(ctx, bot.id)
    })

    app.patch<IdParams>('/api/bots/:id', async (req) => {
      const user = await requireUser(ctx, req)
      const { provider, ...body } = UpdateBotReq.parse(req.body)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(user, bot)
      // Plan J9: what runs unattended on the owner's machine is the owner's call alone.
      const agentChanged = body.agentKind !== undefined && body.agentKind !== bot.agentKind
      if (agentChanged && user.id !== bot.ownerId) fail('forbidden', 'Agent 类型只有 Bot 主人能修改')
      if (provider !== undefined) {
        if (user.id !== bot.ownerId) fail('forbidden', '只有 Bot 主人可以设置其供应商')
        if (!bot.machineId) return fail('conflict', 'Bot 尚未绑定电脑')
        const [m] = await ctx.db
          .select({ ownerId: machines.ownerId })
          .from(machines)
          .where(and(eq(machines.id, bot.machineId), isNull(machines.revokedAt)))
        if (!m) return fail('conflict', 'Bot 尚未绑定电脑')
        if (m.ownerId !== user.id) fail('forbidden', '只能在自己的电脑上设置 Bot 的供应商')
      }
      const nextAgent = (body.agentKind ?? bot.agentKind) as AgentKind
      if (
        agentChanged &&
        bot.machineId &&
        ctx.hub.isOnline(bot.machineId) &&
        !clientRunsAgent(ctx.hub.features(bot.machineId), nextAgent)
      )
        fail('conflict', '请先升级该机器的共工客户端以支持 {agent}', { agent: AGENT_META[nextAgent].name })
      if ((body.alwaysAllow !== undefined || body.aiReview !== undefined) && user.id !== bot.ownerId)
        fail('forbidden', '审批方式只有 Bot 主人能修改')
      if ((body.gitName !== undefined || body.gitEmail !== undefined) && user.id !== bot.ownerId)
        fail('forbidden', 'Git 提交身份只有 Bot 主人能修改')
      if (body.agentSettings !== undefined) {
        if (user.id !== bot.ownerId) fail('forbidden', 'Agent 设置只有 Bot 主人能修改')
        assertBotAgentSettings(nextAgent, body.agentSettings)
      } else if (agentChanged) {
        body.agentSettings = {}
      }
      if (body.alwaysAllow) body.alwaysAllow = normalizeAllowlist(body.alwaysAllow)
      await assertTierAllowed(ctx, body.tier, body.access)
      const name = body.name?.trim()
      if (name !== undefined) {
        if (!name) fail('invalid', '名称不能为空')
        await assertNameFree(ctx, name, bot.id)
      }
      if (body.triggerList) {
        body.triggerList = [...new Set(body.triggerList)]
        await assertUsers(ctx, bot.teamId, body.triggerList)
      }
      if (body.model !== undefined || body.effort !== undefined) {
        const catalog =
          provider !== undefined && bot.machineId
            ? await choiceCatalog(ctx, { machineId: bot.machineId, agentKind: nextAgent }, provider)
            : await pickCatalog(ctx, { ...bot, agentKind: nextAgent })
        const baseModel = agentChanged ? null : bot.model
        const baseEffort = agentChanged ? null : bot.effort
        assertPick(catalog, { model: body.model, effort: body.effort }, baseModel)
        // A new model keeps the old level only if it offers it.
        if (body.model !== undefined && body.effort === undefined)
          body.effort = fitEffort(catalog, body.model, baseEffort) === baseEffort ? baseEffort : null
      }
      if (agentChanged) {
        if (body.model === undefined) body.model = null
        if (body.effort === undefined) body.effort = null
      }
      if (provider !== undefined && bot.machineId) {
        await providersCmd(ctx, bot.machineId, {
          action: 'use',
          agent: nextAgent,
          botId: bot.id,
          choice: provider,
        })
      } else if (
        agentChanged &&
        bot.machineId &&
        ctx.hub.isOnline(bot.machineId) &&
        ctx.hub.features(bot.machineId).includes('providers')
      ) {
        // Switching agentKind without an explicit provider resets any stale per-bot provider override.
        await providersCmd(ctx, bot.machineId, {
          action: 'use',
          agent: nextAgent,
          botId: bot.id,
          choice: INHERIT_PROVIDER,
        })
      }
      const values = { ...body, ...(name !== undefined && { name }) }
      if (Object.keys(values).length) await ctx.db.update(bots).set(values).where(eq(bots.id, bot.id))
      if (provider !== undefined)
        await audit(ctx, {
          category: 'admin',
          actorUserId: user.id,
          action: 'bot.provider',
          detail: { machineId: bot.machineId, botId: bot.id },
        })
      if (agentChanged) {
        const resetGroups = await ctx.db
          .update(groupBots)
          .set({
            ...RESET_SESSION,
            newSessionReason: 'config_changed',
            agentCommands: [],
            model: null,
            effort: null,
          })
          .where(eq(groupBots.botId, bot.id))
          .returning()
        for (const row of resetGroups) if (!row.removedAt) await publishBotState(ctx, row)
        await ctx.db
          .update(threadSessions)
          .set({ sessionId: null, newSessionReason: 'config_changed', updatedAt: ctx.now() })
          .where(eq(threadSessions.botId, bot.id))
      }
      await auditForeign(ctx, user, bot, 'bot.update', { changes: body })
      const from = { alwaysAllow: bot.alwaysAllow, aiReview: bot.aiReview }
      const approval = {
        alwaysAllow: body.alwaysAllow ?? bot.alwaysAllow,
        aiReview: body.aiReview ?? bot.aiReview,
      }
      if (JSON.stringify(approval) !== JSON.stringify(from))
        await audit(ctx, {
          category: 'admin',
          actorUserId: user.id,
          teamId: bot.teamId,
          action: 'bot.approval',
          detail: {
            botId: bot.id,
            name: bot.name,
            from,
            to: approval,
          },
        })
      const accessChanged =
        body.access &&
        (body.access.trusted !== bot.access.trusted || body.access.others !== bot.access.others)
      // A new trigger list moves people between levels only from their next run.
      if ((body.tier && body.tier !== bot.tier) || accessChanged)
        await applyTier(ctx, user.id, bot.id, undefined, { bot })
      if (name !== undefined && name !== bot.name) await publishDmsOf(ctx, bot.id)
      return publishBot(ctx, bot.id)
    })

    app.put<IdParams>('/api/bots/:id/shares', async (req) => {
      const user = await requireUser(ctx, req)
      const { userIds } = BotSharesReq.parse(req.body)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(user, bot)
      const changes = await setShares(ctx, user, bot, userIds)
      if (changes.added.length || changes.removed.length)
        await auditForeign(ctx, user, bot, 'bot.share', changes)
      return publishBot(ctx, bot.id)
    })

    app.put<{ Params: { id: string; botId: string } }>(
      '/api/groups/:id/bots/:botId/tier',
      async (req, reply) => {
        const user = await requireUser(ctx, req)
        const { tier } = GroupBotTierReq.parse(req.body)
        const bot = await loadBot(ctx, req.params.botId)
        const groupId = idParam(req.params.id, '群不存在')
        const [gb] = await ctx.db
          .select({ tier: groupBots.tier })
          .from(groupBots)
          .where(
            and(eq(groupBots.groupId, groupId), eq(groupBots.botId, bot.id), isNull(groupBots.removedAt)),
          )
        if (!gb) return fail('not_found', '该 Bot 不在群内')
        assertCanManage(user, bot)
        await assertTierAllowed(ctx, tier)
        if (gb.tier === tier) return reply.status(204).send()
        await updateBotState(ctx, groupId, bot.id, { tier })
        await auditForeign(ctx, user, bot, 'bot.groupTier', { groupId, tier })
        await postEvent(
          ctx,
          groupId,
          tier
            ? '{user} 将 {bot} 在本群的审批方式设为「{tier}」'
            : '{user} 将 {bot} 在本群的审批方式恢复为跟随全局（{tier}）',
          { user: user.name, bot: bot.name, tier: { key: TIER_LABEL[tier ?? (bot.tier as Tier)] } },
        )
        await applyTier(ctx, user.id, bot.id, groupId, { groupTier: gb.tier })
        return reply.status(204).send()
      },
    )

    app.put<{ Params: { id: string; botId: string } }>(
      '/api/groups/:id/bots/:botId/config',
      async (req, reply) => {
        const user = await requireUser(ctx, req)
        const { model, effort } = GroupBotConfigReq.parse(req.body)
        const bot = await loadBot(ctx, req.params.botId)
        const groupId = idParam(req.params.id, '群不存在')
        const [gb] = await ctx.db
          .select({ model: groupBots.model, effort: groupBots.effort })
          .from(groupBots)
          .where(
            and(eq(groupBots.groupId, groupId), eq(groupBots.botId, bot.id), isNull(groupBots.removedAt)),
          )
        if (!gb) return fail('not_found', '该 Bot 不在群内')
        await assertCanConfigure(ctx, user, bot, groupId)
        const catalog = model || effort ? await pickCatalog(ctx, bot) : null
        assertPick(catalog, { model, effort }, bot.model)
        if (gb.model === model && gb.effort === effort) return reply.status(204).send()
        await updateBotState(ctx, groupId, bot.id, { model, effort })
        const now = model ?? bot.model
        const picked = fitEffort(catalog, now, effort ?? bot.effort)
        const params = {
          user: user.name,
          bot: bot.name,
          model: now === null ? { key: '默认模型' } : modelName(catalog, now),
          ...(picked && { effort: { key: effortName(picked) } }),
        }
        await postEvent(
          ctx,
          groupId,
          !(model || effort)
            ? '{user} 将 {bot} 在本群的模型恢复为跟随 Bot 默认'
            : picked
              ? '{user} 将 {bot} 在本群的模型设为 {model} · {effort}'
              : '{user} 将 {bot} 在本群的模型设为 {model}',
          params,
        )
        return reply.status(204).send()
      },
    )

    app.post<IdParams>('/api/bots/:id/confirm', async (req) => {
      const user = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      if (user.id !== bot.ownerId) fail('forbidden', '只有电脑主人可以确认')
      if (bot.binding !== 'pending_confirm') fail('conflict', '该 Bot 无需确认')
      return confirmBot(ctx, bot)
    })

    app.delete<IdParams>('/api/bots/:id', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(user, bot)
      await assertNotDemo(ctx, user)
      await ctx.db.update(bots).set({ deletedAt: ctx.now() }).where(eq(bots.id, bot.id))
      await ctx.db
        .update(groupBots)
        .set({ removedAt: ctx.now() })
        .where(and(eq(groupBots.botId, bot.id), isNull(groupBots.removedAt)))
      const unfinished = await ctx.db
        .selectDistinct({ groupId: runs.groupId })
        .from(runs)
        .where(and(eq(runs.botId, bot.id), inArray(runs.status, UNFINISHED)))
      for (const { groupId } of unfinished) await stopRuns(ctx, { groupId, botIds: [bot.id] }, user)
      await leaveBots(ctx, [bot.id])
      await ctx.db.delete(feishuApps).where(eq(feishuApps.botId, bot.id))
      await reloadFeishu(ctx)
      await auditForeign(ctx, user, bot, 'bot.delete')
      await publishBotRemoved(ctx, bot.id)
      await publishDmsOf(ctx, bot.id)
      return reply.status(204).send()
    })

    // ── daemon (machine token) ───────────────────────────────────────────────
    app.get('/api/daemon/bots', async (req) => {
      const machine = await requireMachine(ctx, req)
      const [list, names] = await Promise.all([
        listBotDtos(ctx, eq(bots.machineId, machine.id)),
        ctx.db
          .selectDistinct({ id: teams.id, name: teams.name })
          .from(teams)
          .innerJoin(bots, eq(bots.teamId, teams.id))
          .where(eq(bots.machineId, machine.id)),
      ])
      const teamName = new Map(names.map((n) => [n.id, n.name]))
      return list.map(
        (b): DaemonBotDto => ({ ...b, teamName: teamName.get(b.teamId) ?? fail('not_found', '团队不存在') }),
      )
    })
  }
}
