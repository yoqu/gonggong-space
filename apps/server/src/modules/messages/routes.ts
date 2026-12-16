import { randomUUID } from 'node:crypto'
import {
  AnswerActionsReq,
  type ArtifactContext,
  type BranchMessageRes,
  EditMessageReq,
  type PersonalWorkspaceConfig,
  parseMentions,
  SendMessageReq,
  type TimelineDto,
  TimelineQuery,
} from '@gonggong/protocol'
import { and, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import {
  botShares,
  bots as botsTable,
  groupBots,
  groups,
  messages,
  personalTasks,
  threadSessions,
} from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { artifactGuestBot } from '../artifacts/chat.js'
import { artifactContextNote } from '../artifacts/commands.js'
import { foregroundArtifact, requireArtifact, viewArtifact } from '../artifacts/service.js'
import { claimAttachments } from '../attachments/service.js'
import { requireUser } from '../auth/session.js'
import { assertCanConfigure, assertPick, checkPicks, isEmptyPick, pickCatalog } from '../bots/config.js'
import { agentCommand, commands, parseCommand, runCommand } from '../commands/index.js'
import { mirrorEdit, mirrorUserMessage } from '../feishu/outbound.js'
import { activeBots, findMember, requireMember, requireReader } from '../groups/service.js'
import { pushToAll } from '../notifications/message-push.js'
import { settleReplyRead } from '../notifications/settle.js'
import {
  assertBotMatchesWorkspace,
  assertTaskWorkspaceSwitchSafe,
  effectiveTaskWorkspace,
  requireUsableBot,
  syncPersonalTask,
} from '../personal/service.js'
import { deriveStage1Title } from '../personal/title.js'
import { listRuns } from '../runs/dto.js'
import { triggerRuns } from '../runs/trigger.js'
import { loadMessages } from '../threads/routes.js'
import {
  followOnReply,
  inMainTimeline,
  isArtifactChat,
  publishThread,
  threadRoot,
} from '../threads/service.js'
import { cancelPendingWorkspace, requestCd } from '../workspaces/provision.js'
import { publishBotState, RESET_SESSION } from '../workspaces/state.js'
import { answerActions } from './actions.js'
import { appendTarget, sendAppend } from './append.js'
import { branchMessage } from './branch.js'
import { editMessage } from './edit.js'
import { chatArtifactOf } from './guests.js'
import { everyoneBut, memberMentions, mentionsAll, notifyMentions } from './mentions.js'
import { resolveQuote } from './quote.js'
import { hideMessage, recallMessage } from './recall.js'
import { type MessageMeta, type MessageRow, messageDto, publishMessage } from './service.js'

/**
 * A member of the group, or someone outside it who may change the artifact whose 画布 AI 对话 `threadRootId` is
 * (作品权限): they talk there and nowhere else in the group.
 */
async function requireSender(
  ctx: Ctx,
  groupId: string,
  userId: string,
  threadRootId: string | null | undefined,
) {
  const m = await findMember(ctx, groupId, userId)
  if (m) return m
  const artifactId = threadRootId ? chatArtifactOf(await threadRoot(ctx, groupId, threadRootId)) : undefined
  if (!artifactId) return requireMember(ctx, groupId, userId)
  await requireArtifact(ctx, artifactId, userId)
  const [group] = await ctx.db.select().from(groups).where(eq(groups.id, groupId))
  return { group: group ?? fail('not_found', '群不存在'), member: null }
}

/** The artifact a composer message is about, in this group, with the selection as the agent reads it. */
async function canvasContext(
  ctx: Ctx,
  groupId: string,
  userId: string,
  c: ArtifactContext,
  allowViewOnly: boolean,
) {
  const { a, access } = allowViewOnly
    ? await viewArtifact(ctx, c.artifactId, userId)
    : { a: await requireArtifact(ctx, c.artifactId, userId), access: 'edit' as const }
  if (a.groupId !== groupId) return fail('not_found', '产物不存在')
  const built = await artifactContextNote(ctx, a, c)
  const note =
    access === 'view'
      ? `[只读参考：发起人对该产物只有查看权限，只读取内容作参考，不要修改产物文件]\n${built.note}`
      : built.note
  return { id: a.id, botId: a.botId, canvas: built.canvas, note }
}

/** 全部未读 shows a group's first unread messages up to this many; the rest are read in the group. */
const UNREADS_SHOWN = 20

export function messageRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.get<{ Params: { id: string } }>('/api/groups/:id/timeline', async (req): Promise<TimelineDto> => {
      const me = await requireUser(ctx, req)
      await requireReader(ctx, req.params.id, me.id)
      const { before, limit } = TimelineQuery.parse(req.query)
      const page = (
        await loadMessages(
          ctx,
          me.id,
          and(
            eq(messages.groupId, req.params.id),
            before ? lt(messages.seq, before) : undefined,
            inMainTimeline,
          ),
          limit,
        )
      ).reverse()
      return {
        messages: page,
        runs: await listRuns(
          ctx,
          req.params.id,
          page.map((m) => m.id),
          !before,
        ),
      }
    })

    app.post<{ Params: { id: string } }>('/api/groups/:id/messages', async (req) => {
      const me = await requireUser(ctx, req)
      const input = SendMessageReq.parse(req.body)
      const { group, member } = await requireSender(ctx, req.params.id, me.id, input.threadRootId)
      const taskRow =
        group.kind === 'task'
          ? ((await ctx.db.select().from(personalTasks).where(eq(personalTasks.groupId, group.id)))[0] ??
            null)
          : null
      if (group.kind === 'task' && (!taskRow || taskRow.ownerId !== me.id)) {
        return fail('not_found', '任务不存在')
      }
      const {
        body,
        clientId,
        attachmentIds,
        quote,
        appendTo,
        runOptions,
        artifactContext,
        foregroundArtifactId,
        threadRootId: asked,
        alsoSent,
        botId: picked,
        replyInThread,
      } = input
      if (!body.trim() && !attachmentIds.length) return fail('invalid', '消息不能为空')
      let taskTargetBot: typeof botsTable.$inferSelect | undefined
      let accessibleTaskBots: (typeof botsTable.$inferSelect)[] = []
      let effectiveWs: PersonalWorkspaceConfig = { kind: 'none' }
      let projectLocal: { kind: 'local'; machineId: string; path: string } | null = null
      let missingBots: (typeof botsTable.$inferSelect)[] = []
      const staleTaskBotIds: string[] = []
      const retryCdBotIds: string[] = []
      const inGroupInitial = await activeBots(ctx, group.id).execute()

      if (taskRow) {
        effectiveWs = await effectiveTaskWorkspace(ctx, taskRow)
        if (effectiveWs.kind === 'local') projectLocal = effectiveWs
        accessibleTaskBots = await ctx.db
          .select()
          .from(botsTable)
          .where(
            and(
              eq(botsTable.teamId, group.teamId),
              isNull(botsTable.deletedAt),
              or(
                eq(botsTable.ownerId, me.id),
                sql`exists (select 1 from ${botShares} where ${botShares.botId} = ${botsTable.id} and ${botShares.userId} = ${me.id})`,
              ),
            ),
          )
        if (picked) {
          taskTargetBot = await requireUsableBot(ctx, me.id, group.teamId, picked)
          if (projectLocal) assertBotMatchesWorkspace(taskTargetBot, me.id, projectLocal)
        } else if (taskRow.primaryBotId) {
          taskTargetBot = accessibleTaskBots.find((b) => b.id === taskRow.primaryBotId)
        }
        if (!taskTargetBot) {
          taskTargetBot = accessibleTaskBots.find((ab) => inGroupInitial.some((ig) => ig.id === ab.id))
        }
        const explicitTaskMentions = parseMentions(body, accessibleTaskBots)
        const toAttach = [
          ...(taskTargetBot ? [taskTargetBot] : []),
          ...accessibleTaskBots.filter((b) => explicitTaskMentions.includes(b.id)),
        ]
        const seenAttach = new Set<string>()
        missingBots = toAttach.filter((b) => {
          if (seenAttach.has(b.id)) return false
          seenAttach.add(b.id)
          return !inGroupInitial.some((ig) => ig.id === b.id)
        })
      }

      const bots = Promise.resolve([
        ...inGroupInitial,
        ...missingBots.map((b) => ({ id: b.id, name: b.name, ownerId: b.ownerId, machineId: b.machineId })),
      ])
      const target = appendTo ? await appendTarget(ctx, group.id, me.id, appendTo) : null
      // An append joins the run where it runs: its thread, or the main timeline.
      if (target && asked && asked !== target.threadRootId)
        return fail('invalid', '只能在该运行所在的会话里打断并追加')
      const threadRootId = target ? target.threadRootId : asked
      // @所有人: group owner or admins, in the main timeline only (never in personal tasks).
      const everyone =
        group.kind !== 'task' &&
        !threadRootId &&
        (group.createdBy === me.id || !!member?.isAdmin) &&
        mentionsAll(body)
      const root = threadRootId ? await threadRoot(ctx, group.id, threadRootId) : null
      const chat = root && isArtifactChat(root) ? (root.meta as MessageMeta).artifactChat : undefined
      // In an artifact's 画布 AI 对话 every message is about the artifact and goes to its bot.
      const context = artifactContext ?? (chat ? { artifactId: chat } : undefined)
      const canvas = context ? await canvasContext(ctx, group.id, me.id, context, !chat) : null
      const [inGroup, quoted, userMentions] = await Promise.all([
        bots,
        quote ? resolveQuote(ctx, group.id, quote) : null,
        everyone ? everyoneBut(ctx, group.id, me.id) : memberMentions(ctx, group.id, body, { bots }),
      ])
      const explicit = parseMentions(body, inGroup)
      // A dm with a single bot (or a personal task's primary/selected bot) needs no @: plain messages and commands address it.
      const soleDmBot = group.kind === 'dm' && inGroup.length === 1 && !target ? inGroup[0] : undefined
      const directTaskBot = group.kind === 'task' && !target ? taskTargetBot : undefined
      const parsed = parseCommand(body, inGroup)
      const fallbackCommandBot = soleDmBot ?? directTaskBot
      const addressed =
        parsed && (!parsed.mentions.length && fallbackCommandBot ? [fallbackCommandBot.id] : parsed.mentions)
      const command =
        parsed && addressed && commands.get(parsed.name) ? { ...parsed, mentions: addressed } : null
      const agent =
        parsed && addressed && !command && !target
          ? await agentCommand(ctx, group.id, parsed, addressed, inGroup)
          : null
      // A plain message sent with the canvas selected goes to the artifact's bot, as if it were @-ed.
      // …or, in its 画布 AI 对话, to the AI picked under the input.
      const canvasBotId = chat && picked ? picked : canvas?.botId
      const canvasBot =
        canvas && !parsed && !target
          ? (inGroup.find((b) => b.id === canvasBotId) ??
            (chat && picked ? await artifactGuestBot(ctx, group, picked) : null) ??
            inGroup.find((b) => b.id === canvas.botId))
          : undefined
      const fallback = soleDmBot ?? canvasBot ?? directTaskBot
      const mentions =
        agent?.botIds ??
        (group.kind === 'task' && !target && !command && explicit.length > 0 && picked && directTaskBot
          ? [...new Set([...explicit, directTaskBot.id])]
          : !explicit.length && fallback
            ? [fallback.id]
            : explicit)
      const pickTargets = target || command ? [] : mentions
      if (taskRow) {
        const sendBotIds = [
          ...new Set([...(picked ? [picked] : []), ...(target ? [] : command ? command.mentions : mentions)]),
        ]
        for (const bid of sendBotIds) {
          const bot = await requireUsableBot(ctx, me.id, group.teamId, bid)
          if (projectLocal) assertBotMatchesWorkspace(bot, me.id, projectLocal)
        }
        if (sendBotIds.length) {
          const activeGb = await ctx.db
            .select({
              botId: groupBots.botId,
              workspaceKind: groupBots.workspaceKind,
              cdPath: groupBots.cdPath,
              workspaceState: groupBots.workspaceState,
            })
            .from(groupBots)
            .where(
              and(
                eq(groupBots.groupId, group.id),
                inArray(groupBots.botId, sendBotIds),
                isNull(groupBots.removedAt),
              ),
            )
          const gbMap = new Map(activeGb.map((r) => [r.botId, r]))
          for (const bid of sendBotIds) {
            const gb = gbMap.get(bid)
            if (!gb) continue
            const isStale = projectLocal
              ? gb.workspaceKind !== 'cd' || gb.cdPath !== projectLocal.path
              : gb.workspaceKind === 'cd' || gb.cdPath !== null
            if (isStale) staleTaskBotIds.push(bid)
            else if (
              projectLocal &&
              gb.cdPath === projectLocal.path &&
              (gb.workspaceState === 'failed' || gb.workspaceState === 'pending')
            ) {
              retryCdBotIds.push(bid)
            }
          }
          if (staleTaskBotIds.length) {
            await assertTaskWorkspaceSwitchSafe(ctx, [group.id], me.id, effectiveWs)
          }
        }
      }
      const existingPickTargets = pickTargets.filter((id) => !missingBots.some((b) => b.id === id))
      const picks = await checkPicks(ctx, me, group.id, runOptions, existingPickTargets)
      for (const b of missingBots) {
        if (!pickTargets.includes(b.id)) continue
        const pick = runOptions[b.id]
        if (!pick || isEmptyPick(pick)) continue
        await assertCanConfigure(ctx, me, b, group.id)
        assertPick(await pickCatalog(ctx, b), pick, b.model)
        picks[b.id] = pick
      }
      const foreground =
        foregroundArtifactId && !canvas && explicit.length && !command && !target
          ? await foregroundArtifact(ctx, group.id, me.id, foregroundArtifactId)
          : null

      // The advisory lock serializes retries/double-clicks carrying the same clientId.
      const { row, created, updatedBotRows, cdBotIds } = await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${group.id}:${me.id}:${clientId}`}))`)
        const [existing] = await tx
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.groupId, group.id),
              eq(messages.authorUserId, me.id),
              sql`${messages.meta}->>'clientId' = ${clientId}`,
            ),
          )
        if (existing) {
          return {
            row: existing,
            created: false,
            updatedBotRows: [] as (typeof groupBots.$inferSelect)[],
            cdBotIds: [] as string[],
          }
        }
        const id = randomUUID()
        const files = await claimAttachments(tx, attachmentIds, {
          uploaderId: me.id,
          groupId: group.id,
          messageId: id,
        })
        const changedRows: (typeof groupBots.$inferSelect)[] = []
        const cdTargets: string[] = []
        if (taskRow) {
          const now = ctx.now()
          const targetFields = projectLocal
            ? {
                workspaceKind: 'cd',
                cdPath: projectLocal.path,
                workspacePath: null,
                gitStatus: null,
                workspaceError: null,
                workspaceReason: null,
                workspaceState: 'pending',
                ...RESET_SESSION,
                newSessionReason: 'config_changed',
              }
            : {
                workspaceKind: 'managed',
                cdPath: null,
                workspacePath: null,
                gitStatus: null,
                workspaceError: null,
                workspaceReason: null,
                workspaceState: 'ready',
                ...RESET_SESSION,
                newSessionReason: 'config_changed',
              }
          for (const b of missingBots) {
            const [saved] = await tx
              .insert(groupBots)
              .values({ groupId: group.id, botId: b.id, ...targetFields, addedAt: now })
              .onConflictDoUpdate({
                target: [groupBots.groupId, groupBots.botId],
                set: { removedAt: null, guest: false, addedAt: now, ...targetFields },
              })
              .returning()
            if (saved) changedRows.push(saved)
            if (projectLocal) cdTargets.push(b.id)
          }
          if (staleTaskBotIds.length) {
            const staleUpdated = await tx
              .update(groupBots)
              .set(targetFields)
              .where(and(eq(groupBots.groupId, group.id), inArray(groupBots.botId, staleTaskBotIds)))
              .returning()
            changedRows.push(...staleUpdated)
            await tx
              .update(threadSessions)
              .set({ sessionId: null, newSessionReason: 'config_changed', updatedAt: now })
              .where(
                and(
                  inArray(threadSessions.botId, staleTaskBotIds),
                  inArray(
                    threadSessions.rootMessageId,
                    tx.select({ id: messages.id }).from(messages).where(eq(messages.groupId, group.id)),
                  ),
                ),
              )
            if (projectLocal) cdTargets.push(...staleTaskBotIds)
          }
          if (retryCdBotIds.length && projectLocal) {
            const retried = await tx
              .update(groupBots)
              .set({ workspaceState: 'pending', workspaceError: null, workspaceReason: null })
              .where(
                and(
                  eq(groupBots.groupId, group.id),
                  inArray(groupBots.botId, retryCdBotIds),
                  eq(groupBots.workspaceState, 'failed'),
                ),
              )
              .returning()
            changedRows.push(...retried)
            cdTargets.push(...retryCdBotIds)
          }
          const targetMode = projectLocal ? 'local' : 'none'
          const botChanged = Boolean(picked && taskTargetBot && picked !== taskRow.primaryBotId)
          if (botChanged || taskRow.workspaceMode !== targetMode) {
            await tx
              .update(personalTasks)
              .set({
                ...(botChanged && taskTargetBot && { primaryBotId: taskTargetBot.id }),
                workspaceMode: targetMode,
                updatedAt: now,
              })
              .where(eq(personalTasks.groupId, group.id))
          }
        }
        const meta: MessageMeta = {
          mentions,
          ...(userMentions.length > 0 && { userMentions }),
          ...(everyone && { mentionsAll: true }),
          clientId,
          ...(command && !target && { command: command.name }),
          // `command` also keeps it out of later group context.
          ...(agent && { command: parsed?.name, agentCommand: agent.text }),
          ...(target && { appendTo: target.runId }),
          ...(Object.keys(picks).length > 0 && { runOptions: picks }),
          ...(canvas && { artifactRefs: [canvas.id], artifactNote: canvas.note, canvas: canvas.canvas }),
          ...(foreground && { artifactForeground: foreground }),
          ...(root && alsoSent && !chat && { alsoSent: true }),
          ...(!root && replyInThread && { replyInThread: true }),
        }
        if (files.length) meta.attachments = files
        if (quoted) meta.quote = quoted
        const [inserted] = (await tx
          .insert(messages)
          .values({
            id,
            groupId: group.id,
            kind: 'user',
            authorUserId: me.id,
            body,
            meta,
            threadRootId: root?.id,
          })
          .returning()) as [MessageRow]
        if (root && !chat) await followOnReply(tx, root, inserted, userMentions)
        return {
          row: inserted,
          created: true,
          updatedBotRows: changedRows,
          cdBotIds: [...new Set(cdTargets)],
        }
      })

      const dto = messageDto(row, me.name)
      if (created) {
        for (const gbRow of updatedBotRows) {
          if (taskRow && !projectLocal) cancelPendingWorkspace(ctx, group.id, gbRow.botId)
          await publishBotState(ctx, gbRow)
        }
        if (projectLocal && cdBotIds.length) {
          for (const bid of cdBotIds) {
            await requestCd(ctx, { groupId: group.id, botId: bid, path: projectLocal.path })
          }
        }
        await publishMessage(ctx, dto)
        if (root) await publishThread(ctx, root)
        await notifyMentions(ctx, row, me.name)
        await pushToAll(ctx, row, me.name)
        if (member) await settleReplyRead(ctx, me.id, row)
        if (target) await sendAppend(ctx, target, dto)
        else if (command) await runCommand(ctx, { group, user: me, message: row, command, bots: inGroup })
        else if (mentions.length) {
          if (!chat) await mirrorUserMessage(ctx, row, me)
          await triggerRuns(ctx, row)
        } else if (!chat && userMentions.some((id) => id !== me.id)) await mirrorUserMessage(ctx, row, me)
        if (taskRow) {
          if (!taskRow.titleLocked && group.name === t('新对话') && body.trim()) {
            const derived = deriveStage1Title(body)
            if (derived && derived !== group.name) {
              await ctx.db.update(groups).set({ name: derived }).where(eq(groups.id, group.id))
            }
          }
          await syncPersonalTask(ctx, group.id, { alwaysPublish: true })
        }
      }
      return dto
    })

    app.post<{ Params: { id: string } }>(
      '/api/messages/:id/branch',
      async (req): Promise<BranchMessageRes> => ({
        groupId: await branchMessage(ctx, await requireUser(ctx, req), req.params.id),
      }),
    )

    app.post<{ Params: { id: string } }>('/api/messages/:id/actions', async (req) =>
      answerActions(ctx, await requireUser(ctx, req), req.params.id, AnswerActionsReq.parse(req.body)),
    )

    app.post<{ Params: { id: string } }>('/api/messages/:id/recall', async (req) =>
      recallMessage(ctx, await requireUser(ctx, req), req.params.id),
    )

    app.patch<{ Params: { id: string } }>('/api/messages/:id', async (req) => {
      const me = await requireUser(ctx, req)
      const dto = await editMessage(ctx, me, req.params.id, EditMessageReq.parse(req.body).body)
      await mirrorEdit(ctx, dto, me.name)
      return dto
    })

    app.post<{ Params: { id: string } }>('/api/messages/:id/hide', async (req, reply) => {
      await hideMessage(ctx, (await requireUser(ctx, req)).id, req.params.id)
      return reply.status(204).send()
    })
  }
}
