import {
  type ProtocolKey,
  type RepoAccessReason,
  type RunStatus,
  TERMINAL_RUN_STATUS,
} from '@gonggong/protocol'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, groups, messages, runs, users, workspaceInstances } from '../../db/schema.js'
import { audienceOf } from '../bots/access.js'
import { botRepliesInThreadOf, groupParams } from '../groups/params.js'
import { activeBots } from '../groups/service.js'
import {
  authorName,
  type MessageMeta,
  messageDto,
  postEvent,
  postMessage,
  publishMessage,
} from '../messages/service.js'
import { publishThread, touchThread } from '../threads/service.js'
import { adoptManaged, PAUSING, reasonText } from '../workspaces/provision.js'
import { publishRun, type RunRow } from './dto.js'
import { schedule } from './scheduler.js'
import { runStep } from './step.js'
import { isChainStopped } from './stop.js'

type Target = Pick<typeof bots.$inferSelect, 'binding' | 'ownerId' | 'triggerScope' | 'triggerList'>

/** Why `origin` may not trigger `bot` (spec §3.6), or null when allowed. The owner is always allowed. */
function refusal(bot: Target, origin: string): ProtocolKey | null {
  if (bot.binding !== 'bound') return 'Bot 未绑定或未确认，不能被触发'
  if (origin === bot.ownerId) return null
  const scope = bot.triggerScope
  if (scope === 'all' || (scope === 'list' && bot.triggerList.includes(origin))) return null
  return scope === 'self' ? '该 Bot 仅允许主人触发，未启动运行' : '该 Bot 仅允许指定名单触发，未启动运行'
}

interface Trigger {
  groupId: string
  messageId: string
  botIds: string[]
  originUserId: string
  triggerUserId: string | null
  hop: number
  parentRunId: string | null
  /** The thread the run answers in (plan 话题). */
  threadRootId: string | null
  /** The origin was authorized otherwise (a sync merge turn's decider): only the binding is checked. */
  anyScope?: boolean
}

/**
 * One run per bot in the group; out-of-scope bots get a `forbidden` card instead of a run (fan-out = parallel).
 * Bots still waiting on their owner's workspace choice are not run: the owner is reminded and the message is not
 * replayed (plan W5). One left without any is moved onto a managed directory and runs.
 */
async function createRuns(ctx: Ctx, t: Trigger) {
  if (!t.botIds.length) return
  const targets = await ctx.db
    .select({
      id: bots.id,
      agentKind: bots.agentKind,
      binding: bots.binding,
      machineId: bots.machineId,
      ownerId: bots.ownerId,
      triggerScope: bots.triggerScope,
      triggerList: bots.triggerList,
      name: bots.name,
      ownerName: users.name,
      workspaceState: groupBots.workspaceState,
      workspaceReason: groupBots.workspaceReason,
      activeWorkspaceId: groupBots.activeWorkspaceId,
      // A DM or personal task someone opened with a bot shared with them: the share itself allows it.
      sharedDm: sql<boolean>`${groups.kind} in ('dm', 'task') and ${groups.createdBy} <> ${bots.ownerId}`,
    })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .innerJoin(groups, eq(groups.id, groupBots.groupId))
    .innerJoin(users, eq(users.id, bots.ownerId))
    .where(
      and(
        eq(groupBots.groupId, t.groupId),
        inArray(groupBots.botId, t.botIds),
        isNull(groupBots.removedAt),
        isNull(bots.deletedAt),
      ),
    )
  // A notice in a new thread under the asking message would show nowhere: those go to the group.
  const noticeThread = t.threadRootId === t.messageId ? null : t.threadRootId
  await Promise.all(
    targets.map(async (bot) => {
      const refused = refusal(bot, t.anyScope || bot.sharedDm ? bot.ownerId : t.originUserId)
      if (!refused && !bot.activeWorkspaceId && bot.workspaceState === 'unbound')
        await adoptManaged(ctx, t.groupId, bot, bot.name, noticeThread)
      if (!refused && !bot.activeWorkspaceId && bot.workspaceState === 'confirm')
        return void (await postEvent(
          ctx,
          t.groupId,
          '{bot} 等待 {owner} 确认工作区，本次未执行；确认后重新发起即可',
          { bot: bot.name, owner: bot.ownerName },
          {},
          noticeThread,
        ))
      const reason = bot.workspaceReason as RepoAccessReason | null
      if (
        !refused &&
        !bot.activeWorkspaceId &&
        bot.workspaceState === 'failed' &&
        reason &&
        PAUSING.includes(reason)
      )
        return void (await postEvent(
          ctx,
          t.groupId,
          '{bot} 所在的电脑连不上仓库（{reason}），本次未执行；{owner} 配置后点「重新检查」',
          { bot: bot.name, reason: { key: reasonText(reason) }, owner: bot.ownerName },
          {},
          noticeThread,
        ))
      if (!refused && bot.activeWorkspaceId) {
        const [inst] = await ctx.db
          .select({ state: workspaceInstances.state })
          .from(workspaceInstances)
          .where(eq(workspaceInstances.id, bot.activeWorkspaceId))
        if (!inst || inst.state !== 'ready')
          return void (await postEvent(
            ctx,
            t.groupId,
            '{bot} 当前独立工作区未就绪，本次未执行；请等待完成或切换回其他工作区',
            { bot: bot.name },
            {},
            noticeThread,
          ))
      }
      const [run] = await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${bot.id}))`)
        return tx
          .insert(runs)
          .values({
            groupId: t.groupId,
            botId: bot.id,
            agentKind: bot.agentKind,
            triggerMessageId: t.messageId,
            triggerUserId: t.triggerUserId,
            originUserId: t.originUserId,
            audience: audienceOf(bot, t.originUserId, bot.sharedDm),
            parentRunId: t.parentRunId,
            threadRootId: t.threadRootId,
            hop: t.hop,
            status: refused ? 'forbidden' : 'queued',
            ...(refused ? runStep(refused) : { step: '' }),
            queuedAt: ctx.now(),
            endedAt: refused ? ctx.now() : null,
          })
          .returning()
      })
      if (!refused) await schedule(ctx, bot.id)
      else if (run) {
        await touchThread(ctx, run.threadRootId)
        await publishRun(ctx, run)
      }
    }),
  )
}

/**
 * Called by the chat module right after a user message is stored. Creates one run per mentioned bot
 * (message.meta.mentions) that is in the group, then dispatches it. `anyScope`: see Trigger.
 */
export async function triggerRuns(
  ctx: Ctx,
  message: typeof messages.$inferSelect,
  o: { anyScope?: boolean } = {},
): Promise<void> {
  const author = message.authorUserId
  if (!author) return
  await createRuns(ctx, {
    ...o,
    groupId: message.groupId,
    messageId: message.id,
    botIds: [...new Set((message.meta as { mentions?: string[] }).mentions ?? [])],
    originUserId: author,
    triggerUserId: author,
    hop: 1,
    parentRunId: null,
    threadRootId: await replyThread(ctx, message),
  })
}

/** Where a run for `message` answers: its thread, or a new one under it when the chat puts bot replies in threads. */
async function replyThread(ctx: Ctx, message: typeof messages.$inferSelect) {
  if (message.threadRootId) return message.threadRootId
  if ((message.meta as MessageMeta).replyInThread) return message.id
  const [group] = await ctx.db
    .select({ params: groups.params })
    .from(groups)
    .where(eq(groups.id, message.groupId))
  return group && botRepliesInThreadOf(group.params) ? message.id : null
}

/**
 * A fresh hop-1 run of `botIds` for the (edited) user message `message` (plan F8). `threadRootId`: where the run it
 * redoes answered, kept even if the chat's 回复进话题 setting changed since.
 */
export async function rerunFor(
  ctx: Ctx,
  message: typeof messages.$inferSelect,
  botIds: string[],
  threadRootId?: string | null,
) {
  const author = message.authorUserId
  if (!author) return
  await createRuns(ctx, {
    groupId: message.groupId,
    messageId: message.id,
    botIds,
    originUserId: author,
    triggerUserId: author,
    hop: 1,
    parentRunId: null,
    threadRootId: threadRootId === undefined ? await replyThread(ctx, message) : threadRootId,
  })
}

/** Whether `messageId` already started a run: a repeated follow-up pass must not start it again. */
export async function hasRun(ctx: Ctx, groupId: string, messageId: string) {
  const [hit] = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.groupId, groupId), eq(runs.triggerMessageId, messageId)))
    .limit(1)
  return !!hit
}

/**
 * Relay (spec §4.6): the bots a completed run handed off to (hand_off) run as the next hop, each triggered by a message
 * of the parent bot that @-s it with the task, authorized against the chain's human initiator. A hand-off to another
 * group posts there, naming the source group, as long as both bots are still in it.
 */
export async function triggerChain(ctx: Ctx, parent: RunRow): Promise<void> {
  if (parent.status !== 'completed' || !parent.handoffs.length || (await isChainStopped(ctx, parent))) return
  const [group] = await ctx.db
    .select({ name: groups.name, params: groups.params, teamId: groups.teamId })
    .from(groups)
    .where(eq(groups.id, parent.groupId))
  const hop = parent.hop + 1
  if (!group || hop > (await groupParams(ctx, group)).chainMaxHops) return
  const names = async (groupId: string) =>
    new Map((await activeBots(ctx, groupId)).map((b) => [b.id, b.name]))
  const own = await names(parent.groupId)
  // Repeatable: a hop whose relay message or run already exists is not created again.
  for (const [i, h] of parent.handoffs.entries()) {
    const groupId = h.groupId ?? parent.groupId
    const present = h.groupId ? await names(h.groupId) : own
    const name = present.get(h.botId)
    if (!name || (h.groupId && !present.has(parent.botId))) continue
    const relayOf = `${parent.id}:${i}`
    const [prior] = await ctx.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.groupId, groupId), sql`${messages.meta}->>'relayOf' = ${relayOf}`))
    if (prior && (await hasRun(ctx, groupId, prior.id))) continue
    const from = h.groupId ? `来自「${group.name}」群：` : ''
    // A hop in the same group goes on in the parent's thread, or in the one thread_create opened for it, or in the
    // main timeline it was handed to.
    const threadRootId = h.threadRootId ?? (h.groupId || h.toMain ? null : parent.threadRootId)
    const messageId =
      prior?.id ??
      (
        await postMessage(ctx, {
          groupId,
          kind: 'bot',
          authorBotId: parent.botId,
          body: `@${name} ${from}${h.task}${h.report ? `\n\n（做完自动交回「${own.get(parent.botId)}」）` : ''}`,
          meta: { mentions: [h.botId], relayOf },
          threadRootId,
        })
      ).id
    if (!prior && threadRootId) await publishThread(ctx, { id: threadRootId, groupId })
    await createRuns(ctx, {
      groupId,
      messageId,
      botIds: [h.botId],
      originUserId: parent.originUserId,
      triggerUserId: null,
      hop,
      parentRunId: parent.id,
      threadRootId,
    })
  }
}

const REPORT_REPLY_MAX = 3000
const UNFINISHED_NOTE: Partial<Record<RunRow['status'], string>> = {
  interrupted: '（中途中断）',
  expired: '（没有执行：Bot 离线超时）',
}

/**
 * Report back (hand_off report): once every reporting hop of `parent` ended, however it ended, the handing bot runs
 * again on one message carrying their replies. Called when a run ends, for its parent's hops and its own hops that
 * never started; repeatable: the advisory lock and the reportOf message keep it to one.
 */
export async function settleReports(ctx: Ctx, run: RunRow): Promise<void> {
  await settleReport(ctx, run)
  if (!run.parentRunId) return
  const [parent] = await ctx.db.select().from(runs).where(eq(runs.id, run.parentRunId))
  if (parent) await settleReport(ctx, parent)
}

async function settleReport(ctx: Ctx, parent: RunRow) {
  const reporting = parent.handoffs.flatMap((h, i) => (h.report ? [{ h, i }] : []))
  if (parent.status !== 'completed' || !reporting.length || (await isChainStopped(ctx, parent))) return
  const names = new Map((await activeBots(ctx, parent.groupId)).map((b) => [b.id, b.name]))
  const parentName = names.get(parent.botId)
  if (!parentName) return
  const settled = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`report:${parent.id}`}))`)
    const [prior] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.groupId, parent.groupId), sql`${messages.meta}->>'reportOf' = ${parent.id}`))
    if (prior) return { message: prior, from: null, fresh: false }
    const parts: string[] = []
    let from: RunRow | null = null
    for (const { h, i } of reporting) {
      const name = names.get(h.botId) ?? '已离开的 Bot'
      const [relay] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.groupId, parent.groupId),
            sql`${messages.meta}->>'relayOf' = ${`${parent.id}:${i}`}`,
          ),
        )
      const [hop] = relay
        ? await tx
            .select()
            .from(runs)
            .where(and(eq(runs.triggerMessageId, relay.id), eq(runs.botId, h.botId)))
        : []
      if (relay && !hop) return null
      if (hop && !TERMINAL_RUN_STATUS.includes(hop.status as RunStatus)) return null
      if (!hop) {
        parts.push(`【${name}】（没有开始：Bot 已不在群里）`)
        continue
      }
      from ??= hop
      if (hop.status === 'forbidden') {
        parts.push(`【${name}】（没有执行：${hop.step}）`)
        continue
      }
      const [reply] = await tx
        .select({ body: messages.body, seq: messages.seq })
        .from(messages)
        .where(eq(messages.runId, hop.id))
        .orderBy(desc(messages.seq))
        .limit(1)
      const text = reply?.body.trim()
        ? reply.body.length > REPORT_REPLY_MAX
          ? `${reply.body.slice(0, REPORT_REPLY_MAX)}…（完整内容见 #${reply.seq}）`
          : reply.body.trim()
        : '（没有回复）'
      parts.push(`【${name}】${UNFINISHED_NOTE[hop.status] ?? ''}\n${text}`)
    }
    const [message] = await tx
      .insert(messages)
      .values({
        groupId: parent.groupId,
        kind: 'bot',
        authorBotId: from?.botId ?? reporting[0]!.h.botId,
        body: `@${parentName} 交回结果：\n\n${parts.join('\n\n')}`,
        meta: { mentions: [parent.botId], reportOf: parent.id },
        threadRootId: parent.threadRootId,
      })
      .returning()
    return { message: message!, from, fresh: true }
  })
  if (!settled || (await hasRun(ctx, parent.groupId, settled.message.id))) return
  if (settled.fresh) {
    await publishMessage(ctx, messageDto(settled.message, await authorName(ctx, settled.message)))
    await touchThread(ctx, parent.threadRootId)
  }
  await createRuns(ctx, {
    groupId: parent.groupId,
    messageId: settled.message.id,
    botIds: [parent.botId],
    originUserId: parent.originUserId,
    triggerUserId: null,
    hop: parent.hop + 2,
    parentRunId: settled.from?.id ?? parent.id,
    threadRootId: parent.threadRootId,
  })
}
