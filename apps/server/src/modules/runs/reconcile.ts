import { and, asc, eq, inArray, isNotNull, isNull, max, notExists, notInArray, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, messages, runEvents, runs, threadSessions } from '../../db/schema.js'
import { isUuid } from '../../lib/ids.js'
import { publishBots } from '../bots/dto.js'
import { requeueAppends } from '../messages/append.js'
import type { MessageMeta } from '../messages/service.js'
import { forgetRedactors } from '../secrets/resolve.js'
import { LIVE, publishRun, type RunRow } from './dto.js'
import { schedule } from './scheduler.js'
import { runStep } from './step.js'
import { stoppedDone, teardownRun } from './stop.js'
import { forgetStream } from './streams.js'

function parseTimestamp(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  return value instanceof Date ? value : new Date(value)
}

/**
 * On hello: requeue unstarted unstopped runs explicitly handed off across a protocol upgrade (`requeueRuns`), then end
 * remaining live runs missing from `activeRuns` as interrupted and settle any already-stopped live runs cleanly.
 */
export async function reconcileRuns(
  ctx: Ctx,
  machineId: string,
  activeRuns: string[],
  requeueRuns: string[] = [],
) {
  const validActive = activeRuns.filter(isUuid)
  const toRequeue = [...new Set(requeueRuns)].filter((id) => isUuid(id) && !validActive.includes(id))

  let requeued: RunRow[] = []
  if (toRequeue.length) {
    const candidates = await ctx.db
      .select({
        run: runs,
        seq: messages.seq,
        meta: messages.meta,
        thread: messages.threadRootId,
      })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .innerJoin(messages, eq(messages.id, runs.triggerMessageId))
      .where(
        and(
          eq(bots.machineId, machineId),
          inArray(runs.id, toRequeue),
          inArray(runs.status, LIVE),
          isNull(runs.stoppedBy),
          notExists(ctx.db.select({ id: runEvents.id }).from(runEvents).where(eq(runEvents.runId, runs.id))),
        ),
      )
      .orderBy(asc(messages.seq))

    if (candidates.length) {
      const botIds = [...new Set(candidates.map((c) => c.run.botId))].sort()
      requeued = await ctx.db.transaction(async (tx) => {
        for (const botId of botIds) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${botId}))`)
        }
        const updated: { row: RunRow; thread: string | null; detached: boolean }[] = []
        for (const cand of candidates) {
          const [row] = await tx
            .update(runs)
            .set({ status: 'queued', step: '', stepI18n: null, startedAt: null })
            .where(
              and(
                eq(runs.id, cand.run.id),
                inArray(runs.status, LIVE),
                isNull(runs.stoppedBy),
                notExists(
                  tx.select({ id: runEvents.id }).from(runEvents).where(eq(runEvents.runId, runs.id)),
                ),
              ),
            )
            .returning()
          if (!row) continue
          const meta = cand.meta as MessageMeta
          updated.push({
            row,
            thread: row.threadRootId ?? cand.thread ?? null,
            detached: !!(meta.scheduleOf || meta.webhookOf),
          })
        }
        const seenSessions = new Set<string>()
        for (const { row, thread, detached } of updated) {
          if (detached) continue
          const sessionKey = `${row.groupId}:${row.botId}:${thread ?? 'main'}`
          if (seenSessions.has(sessionKey)) continue
          seenSessions.add(sessionKey)
          const [prev] = await tx
            .select({ seq: max(messages.seq), at: max(runs.startedAt) })
            .from(runs)
            .innerJoin(messages, eq(messages.id, runs.triggerMessageId))
            .where(
              and(
                eq(runs.groupId, row.groupId),
                eq(runs.botId, row.botId),
                isNotNull(runs.startedAt),
                thread ? eq(runs.threadRootId, thread) : isNull(runs.threadRootId),
                sql`coalesce(${messages.meta}->>'scheduleOf', '') = ''`,
                sql`coalesce(${messages.meta}->>'webhookOf', '') = ''`,
              ),
            )
          const prevSeq = prev?.seq ?? 0
          const prevAt = parseTimestamp(prev?.at)
          const restoreReason =
            row.newSessionReason && row.newSessionReason !== 'first' ? row.newSessionReason : undefined
          if (thread) {
            const [ts] = await tx
              .select({ sessionId: threadSessions.sessionId })
              .from(threadSessions)
              .where(and(eq(threadSessions.rootMessageId, thread), eq(threadSessions.botId, row.botId)))
            if (prev?.seq == null && !ts?.sessionId && !restoreReason) {
              await tx
                .delete(threadSessions)
                .where(
                  and(
                    eq(threadSessions.rootMessageId, thread),
                    eq(threadSessions.botId, row.botId),
                    isNull(threadSessions.sessionId),
                  ),
                )
            } else {
              await tx
                .update(threadSessions)
                .set({
                  contextSeq: sql`least(${threadSessions.contextSeq}, ${prevSeq})`,
                  memoryAt: prevAt
                    ? sql`least(${threadSessions.memoryAt}, ${prevAt.toISOString()}::timestamptz)`
                    : null,
                  ...(restoreReason && { newSessionReason: restoreReason }),
                })
                .where(and(eq(threadSessions.rootMessageId, thread), eq(threadSessions.botId, row.botId)))
            }
          } else {
            await tx
              .update(groupBots)
              .set({
                contextSeq: sql`least(${groupBots.contextSeq}, ${prevSeq})`,
                knowledgeAt: prevAt
                  ? sql`least(${groupBots.knowledgeAt}, ${prevAt.toISOString()}::timestamptz)`
                  : null,
                memoryAt: prevAt
                  ? sql`least(${groupBots.memoryAt}, ${prevAt.toISOString()}::timestamptz)`
                  : null,
                ...(restoreReason && { newSessionReason: restoreReason }),
              })
              .where(and(eq(groupBots.groupId, row.groupId), eq(groupBots.botId, row.botId)))
          }
        }
        return updated.map((u) => u.row)
      })
      for (const row of requeued) {
        await forgetStream(row.id)
        forgetRedactors(row.id)
        await requeueAppends(ctx, row, 0)
        await publishRun(ctx, row)
      }
    }
  }

  const lost = await ctx.db
    .update(runs)
    .set({ status: 'interrupted', ...runStep('共工客户端重启，本轮已中断'), endedAt: ctx.now() })
    .where(
      and(
        inArray(runs.status, LIVE),
        inArray(runs.botId, ctx.db.select({ id: bots.id }).from(bots).where(eq(bots.machineId, machineId))),
        validActive.length ? notInArray(runs.id, validActive) : undefined,
      ),
    )
    .returning()
  for (const run of lost) {
    let settledRun = run
    if (run.stoppedBy) {
      const patch = await stoppedDone(ctx, run, {
        outcome: 'interrupted',
        filesChanged: 0,
        git: null,
        sync: null,
      })
      if (patch.step !== undefined || patch.stepI18n !== undefined) {
        const [updated] = await ctx.db.update(runs).set(patch).where(eq(runs.id, run.id)).returning()
        if (updated) settledRun = updated
      }
    }
    await teardownRun(ctx, settledRun, { voidReason: 'ended', publishBot: false })
  }
  for (const botId of new Set([...requeued, ...lost].map((r) => r.botId))) {
    await publishBots(ctx, eq(bots.id, botId))
  }
  if (ctx.hub.isOnline(machineId)) {
    for (const botId of new Set(requeued.map((r) => r.botId))) {
      await schedule(ctx, botId)
    }
  }
}
