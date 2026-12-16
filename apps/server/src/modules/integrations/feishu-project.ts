import { type FeishuProjectChatDto, FeishuProjectChatReq, publicRepoUrl, repoKey } from '@gonggong/protocol'
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import {
  bots,
  feishuChats,
  feishuIdentities,
  groupBots,
  groupMembers,
  groupRepos,
  groups,
  machineRepos,
  repos,
  teamMembers,
  teamSections,
  users,
} from '../../db/schema.js'
import { translator } from '../../i18n/index.js'
import { audit } from '../../lib/audit.js'
import { fail, HttpError } from '../../lib/errors.js'
import { mainApp } from '../feishu/apps.js'
import { botsInChat, pullBotIntoChat } from '../feishu/chats.js'
import { FeishuError } from '../feishu/client.js'
import { credsOf } from '../feishu/gateway.js'
import { boundGroupOf, syncFromFeishu } from '../feishu/members.js'
import { markBound } from '../feishu/mirror.js'
import { assertBindable, createGroup, liveBots } from '../groups/create.js'
import { forgetGroupParams } from '../groups/params.js'
import { normalizeWorkBranch } from '../groups/repo.js'
import { activeBots, latestGroupSeq, publishGroup } from '../groups/service.js'
import { setNotice } from '../groups/settings.js'
import { forgetMembers, postEvent } from '../messages/service.js'
import { isManagedWorkspacePath, recordRepo } from '../repos/service.js'
import { publishDirectory } from '../team-sections/routes.js'
import { ABSOLUTE } from '../workspaces/cd.js'
import { ensureWorkspace, joinWorkspace, onlineMachine } from '../workspaces/provision.js'
import { RESET_SESSION } from '../workspaces/state.js'
import { feishuProjectBotRoutes } from './feishu-project-bots.js'
import { integrationTeam } from './tokens.js'

const zt = translator('zh')

function workItemNotice(workItem: { name: string; url: string }): string {
  const name = workItem.name.trim()
  const url = workItem.url.trim()
  return [name ? zt('需求：{name}', { name }) : '', url].filter(Boolean).join('\n')
}

/** Feishu failing is worth retrying, unlike a bad request. */
const feishu = <T>(call: Promise<T>) =>
  call.catch((err) =>
    err instanceof FeishuError
      ? fail('unavailable', '飞书调用失败：{reason}', { reason: err.message })
      : Promise.reject(err),
  )

/** Who owns the new group: the chat's owner when they are an enabled member of the team, else its earliest admin. */
async function ownerOf(ctx: Ctx, teamId: string, ownerUnionId: string | undefined) {
  const inTeam = and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, users.id))
  const [owner] = ownerUnionId
    ? await ctx.db
        .select({ id: users.id, name: users.name })
        .from(feishuIdentities)
        .innerJoin(users, eq(users.id, feishuIdentities.userId))
        .innerJoin(teamMembers, inTeam)
        .where(and(eq(feishuIdentities.unionId, ownerUnionId), isNull(users.disabledAt)))
    : []
  if (owner) return owner
  const [admin] = await ctx.db
    .select({ id: users.id, name: users.name })
    .from(teamMembers)
    .innerJoin(users, inTeam)
    .where(and(eq(teamMembers.teamId, teamId), ne(teamMembers.role, 'member'), isNull(users.disabledAt)))
    .orderBy(sql`${teamMembers.role} <> 'owner'`, asc(teamMembers.joinedAt))
    .limit(1)
  return admin ?? fail('conflict', '团队没有可用的管理员')
}

type Req = z.output<typeof FeishuProjectChatReq>

/** The 团队分区 named `name` in the team; an unknown name is refused rather than filed nowhere. */
async function teamSectionId(ctx: Ctx, teamId: string, name: string) {
  const [row] = await ctx.db
    .select({ id: teamSections.id })
    .from(teamSections)
    .where(and(eq(teamSections.teamId, teamId), eq(teamSections.name, name)))
    .orderBy(asc(teamSections.position), asc(teamSections.createdAt))
    .limit(1)
  return row?.id ?? fail('invalid', '团队分区「{name}」不存在', { name })
}

/** Team bots by name; unknown or deleted names are left out. */
async function botsNamed(ctx: Ctx, teamId: string, names: string[]) {
  if (!names.length) return []
  const rows = await ctx.db
    .select({ id: bots.id })
    .from(bots)
    .where(and(eq(bots.teamId, teamId), inArray(bots.name, names), isNull(bots.deletedAt)))
  return rows.map((r) => r.id)
}

/** The newest directory on the machine known to hold the repo, outside 共工's managed workspaces. */
async function localClone(ctx: Ctx, teamId: string, machineId: string, url: string) {
  const key = repoKey(url)
  if (!key) return null
  const rows = await ctx.db
    .select({ path: machineRepos.path })
    .from(machineRepos)
    .innerJoin(repos, eq(repos.id, machineRepos.repoId))
    .where(and(eq(machineRepos.machineId, machineId), eq(repos.teamId, teamId), eq(repos.key, key)))
    .orderBy(desc(machineRepos.seenAt))
  return rows.find((r) => !isManagedWorkspacePath(r.path))?.path ?? null
}

/**
 * Each bot's workspace in a new group, so none waits for its owner to confirm one: the directory asked for when its
 * machine is online (its daemon still checks it, a refusal falls back to managed), else the owner's known clone of
 * the repo, else null (a managed clone with a repo, the bot's default directory or a managed one without).
 * `skipped`: bots whose asked-for directory could not be used.
 */
async function workspacesFor(ctx: Ctx, teamId: string, botIds: string[], req: Req) {
  const rows = botIds.length
    ? await ctx.db
        .select({ id: bots.id, name: bots.name, machineId: bots.machineId })
        .from(bots)
        .where(inArray(bots.id, botIds))
    : []
  const preferWorktree = req.useWorktree ?? Boolean(req.repo?.workBranch?.trim())
  const chosen: Record<string, string | null> = {}
  const skipped: { name: string; path: string }[] = []
  for (const bot of rows) {
    const online = onlineMachine(ctx, bot.machineId)
    const asked = req.botWorkspaces?.[bot.name]
    if (asked && online && ABSOLUTE.test(asked)) {
      chosen[bot.id] = asked
      continue
    }
    if (asked) skipped.push({ name: bot.name, path: asked })
    chosen[bot.id] =
      (!preferWorktree && online && req.repo && (await localClone(ctx, teamId, online, req.repo.url))) || null
  }
  return { chosen, skipped }
}

const sameRepo = (a: string, b: string) => {
  const ka = repoKey(a)
  const kb = repoKey(b)
  return ka && kb ? ka === kb : a.trim() === b.trim()
}

/** Updates an existing group's fixed work branch in place when the integration sends one for its primary repo. */
async function applyWorkBranch(ctx: Ctx, groupId: string, req: Req) {
  if (!req.repo?.workBranch?.trim()) return
  const [group] = await ctx.db.select({ mode: groups.mode }).from(groups).where(eq(groups.id, groupId))
  if (!group || group.mode === 'force') return
  const [primary] = await ctx.db
    .select()
    .from(groupRepos)
    .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))
  if (!primary || !sameRepo(primary.url, req.repo.url)) return
  const workBranch = normalizeWorkBranch(req.repo.workBranch, primary.baseBranch)
  if (!workBranch || (primary.workBranch ?? null) === workBranch) return
  await ctx.db.update(groupRepos).set({ workBranch }).where(eq(groupRepos.id, primary.id))
  await postEvent(ctx, groupId, '群将工作分支设为 {workBranch}', { workBranch })
  const managedBots = await ctx.db
    .select({
      id: bots.id,
      name: bots.name,
      machineId: bots.machineId,
      workspaceState: groupBots.workspaceState,
    })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(
      and(
        eq(groupBots.groupId, groupId),
        eq(groupBots.workspaceKind, 'managed'),
        isNull(groupBots.activeWorkspaceId),
        isNull(groupBots.removedAt),
        eq(groupBots.guest, false),
        isNull(bots.deletedAt),
      ),
    )
  for (const bot of managedBots) {
    if (bot.workspaceState === 'confirm' || bot.workspaceState === 'unbound') continue
    await ensureWorkspace(ctx, groupId, bot)
  }
  await publishGroup(ctx, groupId)
}

/** The bound group of the chat; another team's group reads as a conflict. */
async function existing(ctx: Ctx, teamId: string, chatId: string) {
  const bound = await boundGroupOf(ctx, chatId)
  if (!bound) return null
  if (bound.teamId !== teamId) return fail('forbidden', '该飞书群已关联其他团队的群')
  return bound.id
}

/** Section and settings asked for, applied to a new or an already bound group alike. */
async function apply(ctx: Ctx, teamId: string, groupId: string, req: Req, sectionId: string | undefined) {
  const params = {
    ...(req.replyStyle && { replyStyle: req.replyStyle }),
    ...(req.botRepliesInThread !== undefined && { botRepliesInThread: req.botRepliesInThread }),
  }
  const set = {
    ...(sectionId ? { teamSectionId: sectionId } : req.section ? { defaultSection: req.section } : {}),
    ...(Object.keys(params).length
      ? { params: sql`${groups.params} || ${JSON.stringify(params)}::jsonb` }
      : {}),
  }
  if (!Object.keys(set).length) return
  await ctx.db.update(groups).set(set).where(eq(groups.id, groupId))
  forgetGroupParams(ctx.db, groupId)
  await publishGroup(ctx, groupId)
  if (sectionId) await publishDirectory(ctx, teamId)
}

async function postSkippedWorkspaces(
  ctx: Ctx,
  groupId: string,
  skipped: { name: string; path: string }[] | undefined,
) {
  for (const b of skipped ?? []) {
    await postEvent(ctx, groupId, '{bot} · 指定的工作目录 {path} 暂不可用，已自动改用其他工作区', {
      bot: b.name,
      path: b.path,
    })
  }
}

/**
 * Syncs settings onto an already bound group, backfills missing primary repo / empty notice (e.g. a group created
 * manually from Feishu before integration sync completed), and updates workBranch in place when same repo.
 */
async function syncExistingGroup(
  ctx: Ctx,
  teamId: string,
  groupId: string,
  req: Req,
  sectionId: string | undefined,
) {
  await apply(ctx, teamId, groupId, req, sectionId)
  const [group] = await ctx.db
    .select({ id: groups.id, mode: groups.mode, notice: groups.notice, createdBy: groups.createdBy })
    .from(groups)
    .where(eq(groups.id, groupId))
  if (!group) return

  const hadNotice = Boolean(group.notice?.trim())
  let changed = false

  const notice = workItemNotice(req.workItem)
  if (!hadNotice && notice) {
    await setNotice(ctx, groupId, notice, group.createdBy)
    changed = true
  }

  const allRepos = await ctx.db.select().from(groupRepos).where(eq(groupRepos.groupId, groupId))
  const primary = allRepos.find((r) => r.isPrimary)
  if (primary) {
    await applyWorkBranch(ctx, groupId, req)
  } else if (req.repo && group.mode !== 'force') {
    const url = req.repo.url.trim()
    const branch = req.repo.branch.trim()
    assertBindable(ctx, url, branch)
    const workBranch = normalizeWorkBranch(req.repo.workBranch, branch)
    if (!allRepos.some((r) => !r.isPrimary && sameRepo(r.url, url))) {
      const resetRows = await ctx.db.transaction(async (tx) => {
        await tx.insert(groupRepos).values({ groupId, url, baseBranch: branch, workBranch })
        return tx
          .update(groupBots)
          .set({
            workspaceKind: 'managed',
            cdPath: null,
            workspaceState: 'pending',
            workspacePath: null,
            workspaceError: null,
            workspaceReason: null,
            gitStatus: null,
            ...RESET_SESSION,
          })
          .where(
            and(
              eq(groupBots.groupId, groupId),
              isNull(groupBots.activeWorkspaceId),
              isNull(groupBots.removedAt),
              eq(groupBots.guest, false),
            ),
          )
          .returning({ botId: groupBots.botId })
      })
      await postEvent(ctx, groupId, '群绑定仓库 {url} · 基准分支 {branch} · 分区模式', {
        url: publicRepoUrl(url),
        branch,
      })
      await recordRepo(ctx, { url, branch, teamId, userId: group.createdBy })
      const resetIdSet = new Set(resetRows.map((r) => r.botId))
      const botsToProvision = (await activeBots(ctx, groupId)).filter((b) => resetIdSet.has(b.id))
      if (botsToProvision.length) {
        const prepared = req.autoPrepareWorkspace
          ? await workspacesFor(
              ctx,
              teamId,
              botsToProvision.map((b) => b.id),
              req,
            )
          : null
        for (const b of botsToProvision) {
          await joinWorkspace(ctx, groupId, b, {
            joined: false,
            ...(prepared && { chosen: prepared.chosen[b.id] ?? null }),
          })
        }
        await postSkippedWorkspaces(ctx, groupId, prepared?.skipped)
      }
      changed = true
    }
  }

  // Only backfill default bots for a bare group that has never had an integration notice or any active bots.
  if (!hadNotice && req.botNames?.length) {
    const currentBots = await activeBots(ctx, groupId)
    if (currentBots.length === 0) {
      const wantedIds = await botsNamed(ctx, teamId, req.botNames)
      const picked = await liveBots(ctx, teamId, wantedIds)
      if (picked.length) {
        const prepared = req.autoPrepareWorkspace
          ? await workspacesFor(
              ctx,
              teamId,
              picked.map((b) => b.id),
              req,
            )
          : null
        const ownerIds = [...new Set(picked.map((b) => b.ownerId))]
        const lastReadSeq = ownerIds.length ? await latestGroupSeq(ctx.db, groupId) : 0
        await ctx.db.transaction(async (tx) => {
          for (const b of picked) {
            await tx
              .insert(groupBots)
              .values({ groupId, botId: b.id })
              .onConflictDoUpdate({
                target: [groupBots.groupId, groupBots.botId],
                set: { removedAt: null, guest: false, addedAt: ctx.now() },
              })
          }
          if (ownerIds.length) {
            await tx
              .insert(groupMembers)
              .values(ownerIds.map((userId) => ({ groupId, userId, lastReadSeq })))
              .onConflictDoNothing()
          }
        })
        forgetMembers(groupId)
        for (const b of picked) {
          await joinWorkspace(ctx, groupId, b, {
            joined: true,
            ...(prepared && { chosen: prepared.chosen[b.id] ?? null }),
          })
        }
        await postSkippedWorkspaces(ctx, groupId, prepared?.skipped)
        await pullBotIntoChat(ctx, groupId)
        changed = true
      }
    }
  }

  if (changed) await publishGroup(ctx, groupId)
}

/**
 * 飞书项目: the plugin pulls the main app into a work item's Feishu chat, then asks for its 共工 group. Built like
 * 从飞书群创建 (bound chat, linked team users, team bots already in the chat) without a person signed in.
 */
export function feishuProjectRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    feishuProjectBotRoutes(ctx, app)
    app.post('/api/integrations/feishu-project/chats', async (req): Promise<FeishuProjectChatDto> => {
      const teamId = integrationTeam(ctx.config.feishuProjectTokens, req)
      const body = FeishuProjectChatReq.parse(req.body)
      const { feishuChatId: chatId, workItem } = body
      const sectionId = body.teamSection ? await teamSectionId(ctx, teamId, body.teamSection) : undefined
      const found = await existing(ctx, teamId, chatId)
      if (found) {
        await syncExistingGroup(ctx, teamId, found, body, sectionId)
        return { groupId: found, created: false }
      }

      const main = (await mainApp(ctx)) ?? fail('unavailable', '系统管理员尚未接入飞书')
      const chat = await feishu(ctx.feishu.api.getChat(credsOf(main), chatId))
      if (!chat) return fail('conflict', '共工机器人不在该飞书群中')
      const members = await feishu(ctx.feishu.api.chatMembers(credsOf(main), chatId))
      const owner = await ownerOf(ctx, teamId, chat.ownerUnionId)
      const botIds = [
        ...new Set([
          ...(await botsInChat(ctx, teamId, chatId)),
          ...(await botsNamed(ctx, teamId, body.botNames ?? [])),
        ]),
      ]
      const name = (chat.name || workItem.name || chatId).slice(0, 60)
      const prepared = body.autoPrepareWorkspace ? await workspacesFor(ctx, teamId, botIds, body) : null
      let groupId: string
      try {
        groupId = await createGroup(
          ctx,
          owner,
          teamId,
          {
            name,
            kind: 'group',
            memberIds: [],
            botIds,
            repo: body.repo ?? null,
            ...(prepared && { workspaces: prepared.chosen }),
          },
          async (tx, id) => {
            const [row] = await tx
              .insert(feishuChats)
              .values({ groupId: id, chatId, name: chat.name, boundBy: owner.id, createdAt: ctx.now() })
              .onConflictDoNothing()
              .returning()
            if (!row) fail('conflict', '该飞书群已关联其他群')
          },
          true,
        )
      } catch (err) {
        // A concurrent call bound the chat first: answer as the retry it is.
        const raced =
          err instanceof HttpError && err.code === 'conflict' && (await existing(ctx, teamId, chatId))
        if (raced) {
          await syncExistingGroup(ctx, teamId, raced, body, sectionId)
          return { groupId: raced, created: false }
        }
        throw err
      }
      await apply(ctx, teamId, groupId, body, sectionId)
      markBound(ctx, groupId)
      const notice = workItemNotice(workItem)
      if (notice) await setNotice(ctx, groupId, notice, owner.id)
      await syncFromFeishu(ctx, { id: groupId, teamId }, members)
      await postSkippedWorkspaces(ctx, groupId, prepared?.skipped)
      await pullBotIntoChat(ctx, groupId)
      await publishGroup(ctx, groupId)
      await audit(ctx, {
        category: 'admin',
        actorUserId: owner.id,
        teamId,
        groupId,
        action: 'feishu.project.create_group',
        detail: { chatId, name, workItem },
      })
      return { groupId, created: true }
    })
  }
}
