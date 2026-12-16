import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { groupMembers, messages, notifications } from '../../db/schema.js'
import { groupDto } from '../groups/service.js'
import type { MessageMeta, MessageRow } from '../messages/service.js'
import { isArtifactChat, readThread, threadState } from '../threads/service.js'
import { publishResolved, readMentions, readThreadMentions } from './notify.js'

/**
 * @ notifications the user read in 动态 read their messages where they live too: the group or thread is read up to
 * each, so its row stops counting the @ on every device.
 */
export async function readMentionSources(
  ctx: Ctx,
  userId: string,
  rows: (typeof notifications.$inferSelect)[],
) {
  const ids = rows
    .filter((r) => r.type === 'mention')
    .map((r) => String((r.payload as Record<string, unknown>).messageId ?? ''))
  if (!ids.length) return
  const found = await ctx.db
    .select({
      groupId: messages.groupId,
      seq: messages.seq,
      rootId: messages.threadRootId,
      alsoSent: sql<boolean>`${messages.meta}->>'alsoSent' is not null`,
    })
    .from(messages)
    .where(inArray(sql`${messages.id}::text`, ids))
  const groupSeq = new Map<string, number>()
  const threads = new Map<string, { groupId: string; seq: number }>()
  for (const m of found) {
    if (!m.rootId || m.alsoSent) groupSeq.set(m.groupId, Math.max(groupSeq.get(m.groupId) ?? 0, m.seq))
    if (m.rootId) {
      const cur = threads.get(m.rootId)
      threads.set(m.rootId, { groupId: m.groupId, seq: Math.max(cur?.seq ?? 0, m.seq) })
    }
  }
  for (const [groupId, seq] of groupSeq) {
    const moved = await ctx.db
      .update(groupMembers)
      .set({ lastReadSeq: sql`greatest(${groupMembers.lastReadSeq}, ${seq})` })
      .where(
        and(
          eq(groupMembers.groupId, groupId),
          eq(groupMembers.userId, userId),
          sql`${groupMembers.lastReadSeq} < ${seq}`,
        ),
      )
      .returning({ groupId: groupMembers.groupId })
    if (!moved.length) continue
    await readMentions(ctx, userId, groupId, seq)
    ctx.bus.publish([userId], { t: 'group.updated', group: await groupDto(ctx, userId, groupId) })
  }
  for (const [rootId, { groupId, seq }] of threads) {
    await readThread(ctx.db, rootId, userId, seq)
    await readThreadMentions(ctx, userId, rootId, seq)
    ctx.bus.publish([userId], {
      t: 'thread.state',
      ...(await threadState(ctx, { id: rootId, groupId }, userId)),
    })
  }
}

/**
 * Replying in either Feishu or 共工 settles the author's unread messages and @ mentions in that conversation
 * (main timeline, thread, or quoted thread) across every client.
 */
export async function settleReplyRead(ctx: Ctx, userId: string, row: MessageRow) {
  if (!userId || isArtifactChat(row)) return
  const meta = row.meta as MessageMeta
  if (!row.threadRootId || meta.alsoSent) {
    const moved = await ctx.db
      .update(groupMembers)
      .set({ lastReadSeq: sql`greatest(${groupMembers.lastReadSeq}, ${row.seq})` })
      .where(
        and(
          eq(groupMembers.groupId, row.groupId),
          eq(groupMembers.userId, userId),
          sql`${groupMembers.lastReadSeq} < ${row.seq}`,
        ),
      )
      .returning({ groupId: groupMembers.groupId })
    await readMentions(ctx, userId, row.groupId, row.seq)
    if (moved.length)
      ctx.bus.publish([userId], { t: 'group.updated', group: await groupDto(ctx, userId, row.groupId) })
  }
  if (row.threadRootId) {
    await readThread(ctx.db, row.threadRootId, userId, row.seq)
    await readThreadMentions(ctx, userId, row.threadRootId, row.seq)
    const rootMentions = (await ctx.db
      .update(notifications)
      .set({ readAt: ctx.now() })
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.type, 'mention'),
          isNull(notifications.readAt),
          sql`${notifications.payload}->>'messageId' = ${row.threadRootId}`,
        ),
      )
      .returning()) as (typeof notifications.$inferSelect)[]
    if (rootMentions.length) {
      await publishResolved(ctx, userId, rootMentions)
      await readMentionSources(ctx, userId, rootMentions)
    }
    ctx.bus.publish([userId], {
      t: 'thread.state',
      ...(await threadState(ctx, { id: row.threadRootId, groupId: row.groupId }, userId)),
    })
  } else if (meta.quote?.kind === 'message') {
    const [quoted] = await ctx.db
      .select({ id: messages.id, threadRootId: messages.threadRootId })
      .from(messages)
      .where(eq(messages.id, meta.quote.id))
    if (quoted) {
      const qRoot = quoted.threadRootId ?? quoted.id
      await readThread(ctx.db, qRoot, userId, row.seq)
      await readThreadMentions(ctx, userId, qRoot, row.seq)
      const state = await threadState(ctx, { id: qRoot, groupId: row.groupId }, userId)
      if (state.following) ctx.bus.publish([userId], { t: 'thread.state', ...state })
    }
  }
}
