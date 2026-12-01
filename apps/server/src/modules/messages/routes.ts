import { randomUUID } from 'node:crypto'
import {
  AnswerActionsReq,
  type ArtifactContext,
  type BranchMessageRes,
  EditMessageReq,
  parseMentions,
  SendMessageReq,
  type TimelineDto,
  TimelineQuery,
  type UnreadsDto,
} from '@gonggong/protocol'
import { and, asc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { groupMembers, groups, messages } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { artifactGuestBot } from '../artifacts/chat.js'
import { artifactContextNote } from '../artifacts/commands.js'
import { foregroundArtifact, requireArtifact } from '../artifacts/service.js'
import { claimAttachments } from '../attachments/service.js'
import { requireUser } from '../auth/session.js'
import { checkPicks } from '../bots/config.js'
import { agentCommand, commands, parseCommand, runCommand } from '../commands/index.js'
import { mirrorEdit, mirrorUserMessage } from '../feishu/outbound.js'
import { activeBots, findMember, groupDtos, requireMember, requireReader } from '../groups/service.js'
import { pushToAll } from '../notifications/message-push.js'
import { listRuns } from '../runs/dto.js'
import { triggerRuns } from '../runs/trigger.js'
import { currentTeam } from '../teams/service.js'
import { loadMessages } from '../threads/routes.js'
import {
  followOnReply,
  inMainTimeline,
  isArtifactChat,
  publishThread,
  threadRoot,
} from '../threads/service.js'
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
async function canvasContext(ctx: Ctx, groupId: string, userId: string, c: ArtifactContext) {
  const a = await requireArtifact(ctx, c.artifactId, userId)
  if (a.groupId !== groupId) return fail('not_found', '产物不存在')
  return { id: a.id, botId: a.botId, ...(await artifactContextNote(ctx, a, c)) }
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

    app.get('/api/unreads', async (req): Promise<UnreadsDto> => {
      const me = await requireUser(ctx, req)
      const unread = (
        await groupDtos(ctx, me.id, eq(groups.teamId, await currentTeam(ctx, req, me.id)))
      ).filter((g) => g.unread > 0)
      if (!unread.length) return { groups: [] }
      const cursors = new Map(
        (
          await ctx.db
            .select({ groupId: groupMembers.groupId, seq: groupMembers.lastReadSeq })
            .from(groupMembers)
            .where(
              and(
                eq(groupMembers.userId, me.id),
                inArray(
                  groupMembers.groupId,
                  unread.map((g) => g.id),
                ),
              ),
            )
        ).map((r) => [r.groupId, r.seq]),
      )
      const out = await Promise.all(
        unread.map(async (group) => {
          // Counted like `unread`: no events, not mine, main timeline only.
          const ids = await ctx.db
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.groupId, group.id),
                gt(messages.seq, cursors.get(group.id) ?? 0),
                ne(messages.kind, 'event'),
                sql`${messages.authorUserId} is distinct from ${me.id}`,
                inMainTimeline,
              ),
            )
            .orderBy(asc(messages.seq))
            .limit(UNREADS_SHOWN + 1)
          const shown = ids.slice(0, UNREADS_SHOWN).map((r) => r.id)
          const list = shown.length
            ? await loadMessages(ctx, me.id, inArray(messages.id, shown), UNREADS_SHOWN)
            : []
          return { group, messages: list.reverse(), more: ids.length > UNREADS_SHOWN }
        }),
      )
      out.sort((a, b) => (b.group.lastAt ?? '').localeCompare(a.group.lastAt ?? ''))
      return { groups: out.filter((x) => x.messages.length) }
    })

    app.post<{ Params: { id: string } }>('/api/groups/:id/messages', async (req) => {
      const me = await requireUser(ctx, req)
      const input = SendMessageReq.parse(req.body)
      const { group, member } = await requireSender(ctx, req.params.id, me.id, input.threadRootId)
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
      const bots = activeBots(ctx, group.id).execute()
      const target = appendTo ? await appendTarget(ctx, group.id, me.id, appendTo) : null
      // An append joins the run where it runs: its thread, or the main timeline.
      if (target && asked && asked !== target.threadRootId)
        return fail('invalid', '只能在该运行所在的会话里打断并追加')
      const threadRootId = target ? target.threadRootId : asked
      // @所有人: group owner or admins, in the main timeline only.
      const everyone = !threadRootId && (group.createdBy === me.id || !!member?.isAdmin) && mentionsAll(body)
      const root = threadRootId ? await threadRoot(ctx, group.id, threadRootId) : null
      const chat = root && isArtifactChat(root) ? (root.meta as MessageMeta).artifactChat : undefined
      // In an artifact's 画布 AI 对话 every message is about the artifact and goes to its bot.
      const context = artifactContext ?? (chat ? { artifactId: chat } : undefined)
      const canvas = context ? await canvasContext(ctx, group.id, me.id, context) : null
      const [inGroup, quoted, userMentions] = await Promise.all([
        bots,
        quote ? resolveQuote(ctx, group.id, quote) : null,
        everyone ? everyoneBut(ctx, group.id, me.id) : memberMentions(ctx, group.id, body, { bots }),
      ])
      const explicit = parseMentions(body, inGroup)
      // A dm with a single bot needs no @: plain messages and commands are addressed to it.
      const soleDmBot = group.kind === 'dm' && inGroup.length === 1 && !target ? inGroup[0] : undefined
      const parsed = parseCommand(body, inGroup)
      const addressed = parsed && (!parsed.mentions.length && soleDmBot ? [soleDmBot.id] : parsed.mentions)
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
      const fallback = soleDmBot ?? canvasBot
      const mentions = agent?.botIds ?? (!explicit.length && fallback ? [fallback.id] : explicit)
      const picks = await checkPicks(ctx, me, group.id, runOptions, target || command ? [] : mentions)
      const foreground =
        foregroundArtifactId && !canvas && explicit.length && !command && !target
          ? await foregroundArtifact(ctx, group.id, me.id, foregroundArtifactId)
          : null

      // The advisory lock serializes retries/double-clicks carrying the same clientId.
      const { row, created } = await ctx.db.transaction(async (tx) => {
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
        if (existing) return { row: existing, created: false }
        const id = randomUUID()
        const files = await claimAttachments(tx, attachmentIds, {
          uploaderId: me.id,
          groupId: group.id,
          messageId: id,
        })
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
        return { row: inserted, created: true }
      })

      const dto = messageDto(row, me.name)
      if (created) {
        await publishMessage(ctx, dto)
        if (root) await publishThread(ctx, root)
        await notifyMentions(ctx, row, me.name)
        await pushToAll(ctx, row, me.name)
        if (target) await sendAppend(ctx, target, dto)
        else if (command) await runCommand(ctx, { group, user: me, message: row, command, bots: inGroup })
        else if (mentions.length) {
          if (!chat) await mirrorUserMessage(ctx, row, me)
          await triggerRuns(ctx, row)
        } else if (!chat && userMentions.some((id) => id !== me.id)) await mirrorUserMessage(ctx, row, me)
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
