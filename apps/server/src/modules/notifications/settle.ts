import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { groupMembers, messages, type notifications } from '../../db/schema.js'
import { groupDto } from '../groups/service.js'
import { readThread, threadState } from '../threads/service.js'
import { readMentions, readThreadMentions } from './notify.js'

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
