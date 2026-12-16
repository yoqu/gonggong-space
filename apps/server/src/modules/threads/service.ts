import { TERMINAL_RUN_STATUS, type ThreadStateDto, type ThreadSummary } from '@gonggong/protocol'
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/client.js'
import { groups, messages, runs, statusIn, threadFollows } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { type MessageRow, memberIds } from '../messages/service.js'
import { readThreadMentions, withinUnreadWindow } from '../notifications/notify.js'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
const PARTICIPANTS = 3

/**
 * A terminal run in a thread that produced no bot reply message (failed, stopped, expired, refused, or empty):
 * counts as a reply so the root keeps its thread entry, except unstarted runs voided only because the triggering
 * message was recalled.
 */
export const standaloneThreadRun = and(
  statusIn(runs.status, TERMINAL_RUN_STATUS),
  sql`not exists (select 1 from messages m where m.run_id = ${runs.id} and m.kind = 'bot' and m.recalled_at is null)`,
  sql`not (${runs.status} = 'expired' and ${runs.startedAt} is null and exists (select 1 from messages tm where tm.id = ${runs.triggerMessageId} and tm.recalled_at is not null))`,
)

/** The root a reply in `groupId` may hang under: a user or bot message of the group that is not a reply itself. */
export async function threadRoot(ctx: Ctx, groupId: string, rootId: string) {
  const [root] = isUuid(rootId)
    ? await ctx.db
        .select()
        .from(messages)
        .where(and(eq(messages.id, rootId), eq(messages.groupId, groupId)))
    : []
  if (!root) return fail('not_found', '消息不存在')
  if (isArtifactChat(root)) return root
  if (root.threadRootId || root.kind === 'event') return fail('invalid', '只能在群里的普通消息下回复话题')
  return root
}

/**
 * The root of an artifact's 画布 AI 对话 (artifacts/chat.ts) is its own reply: nobody follows it, and it never shows in
 * the group, 话题 or Feishu.
 */
export const isArtifactChat = (m: { id: string; threadRootId: string | null }) => m.threadRootId === m.id

/** Reply summaries of the roots among `rootIds` that have replies. */
export async function threadSummaries(
  ctx: Ctx,
  rootIds: string[],
  /** Adds this user's unread and @ to each summary. */
  viewerId?: string,
): Promise<Map<string, ThreadSummary>> {
  const out = new Map<string, ThreadSummary>()
  if (!rootIds.length) return out
  const author = sql<string>`coalesce(${messages.authorUserId}, ${messages.authorBotId})`
  const inThreads = and(
    inArray(messages.threadRootId, rootIds),
    isNull(messages.recalledAt),
    // A card someone has to act on counts: a thread whose run only asked for one still needs its entry.
    or(
      ne(messages.kind, 'event'),
      sql`${messages.meta} ?| array['secretCard','connectorCard','card','progress']`,
    ),
  )
  const inThreadRuns = and(inArray(runs.threadRootId, rootIds), standaloneThreadRun)
  const runAt = sql<Date>`coalesce(${runs.endedAt}, ${runs.queuedAt})`
  const toDate = (v: string | Date) => new Date(v)
  const [totals, authors, runTotals, runAuthors] = await Promise.all([
    ctx.db
      .select({
        rootId: messages.threadRootId,
        n: sql<number>`count(*)`.mapWith(Number),
        last: sql<Date>`max(${messages.createdAt})`.mapWith(toDate),
      })
      .from(messages)
      .where(inThreads)
      .groupBy(messages.threadRootId),
    ctx.db
      .select({
        rootId: messages.threadRootId,
        author,
        firstAt: sql<Date>`min(${messages.createdAt})`.mapWith(toDate),
        firstSeq: sql<number>`min(${messages.seq})`.mapWith(Number),
      })
      .from(messages)
      .where(and(inThreads, sql`${author} is not null`))
      .groupBy(messages.threadRootId, author),
    ctx.db
      .select({
        rootId: runs.threadRootId,
        n: sql<number>`count(*)`.mapWith(Number),
        last: sql<Date>`max(${runAt})`.mapWith(toDate),
      })
      .from(runs)
      .where(inThreadRuns)
      .groupBy(runs.threadRootId),
    ctx.db
      .select({
        rootId: runs.threadRootId,
        author: runs.botId,
        firstAt: sql<Date>`min(${runAt})`.mapWith(toDate),
      })
      .from(runs)
      .where(inThreadRuns)
      .groupBy(runs.threadRootId, runs.botId),
  ])
  const states = viewerId ? await threadStates(ctx, rootIds, viewerId) : new Map<string, ThreadStateDto>()
  const merge = (rootId: string | null, n: number, last: Date) => {
    if (!rootId) return
    const cur = out.get(rootId)
    if (cur) {
      cur.replyCount += n
      if (last.getTime() > Date.parse(cur.lastReplyAt)) cur.lastReplyAt = last.toISOString()
      return
    }
    const mine = states.get(rootId)
    out.set(rootId, {
      replyCount: n,
      lastReplyAt: last.toISOString(),
      participants: [],
      ...(viewerId && { unread: mine?.unread ?? 0, mentioned: mine?.mentioned ?? false }),
    })
  }
  for (const t of totals) merge(t.rootId, t.n, t.last)
  for (const r of runTotals) merge(r.rootId, r.n, r.last)
  const combined = [
    ...authors.map((a) => ({ rootId: a.rootId, author: a.author, at: a.firstAt.getTime(), seq: a.firstSeq })),
    ...runAuthors.map((a) => ({
      rootId: a.rootId,
      author: a.author,
      at: a.firstAt.getTime(),
      seq: Number.MAX_SAFE_INTEGER,
    })),
  ].sort((a, b) => a.at - b.at || a.seq - b.seq)
  for (const a of combined) {
    const s = a.rootId ? out.get(a.rootId) : undefined
    if (s && s.participants.length < PARTICIPANTS && !s.participants.includes(a.author))
      s.participants.push(a.author)
  }
  return out
}

/** `userId`'s state of each of the threads `rootIds`; threads they never followed are absent. */
export async function threadStates(ctx: Ctx, rootIds: string[], userId: string) {
  const out = new Map<string, ThreadStateDto>()
  if (!rootIds.length) return out
  const rows = await ctx.db
    .select(stateColumnsAt(ctx.now()))
    .from(threadFollows)
    .where(and(inArray(threadFollows.rootMessageId, rootIds), eq(threadFollows.userId, userId)))
  for (const r of rows) out.set(r.rootId, stateDto(r))
  return out
}

/**
 * After a reply: its author and the members it @s follow the thread (again), the root's author unless they opted
 * out; the author has read up to it.
 */
export async function followOnReply(tx: Tx, root: MessageRow, reply: MessageRow, mentioned: string[]) {
  const values = (userIds: string[]) =>
    userIds.map((userId) => ({ rootMessageId: root.id, userId, groupId: root.groupId }))
  if (root.authorUserId)
    await tx
      .insert(threadFollows)
      .values(values([root.authorUserId]))
      .onConflictDoNothing()
  const joining = [...new Set([...(reply.authorUserId ? [reply.authorUserId] : []), ...mentioned])]
  if (joining.length)
    await tx
      .insert(threadFollows)
      .values(values(joining))
      .onConflictDoUpdate({
        target: [threadFollows.rootMessageId, threadFollows.userId],
        // Back from a pause: what came in meanwhile counts as read, from this reply on is new.
        set: {
          following: true,
          lastReadSeq: sql`case when ${threadFollows.following} then ${threadFollows.lastReadSeq}
            else greatest(${threadFollows.lastReadSeq}, ${reply.seq - 1}) end`,
        },
      })
  if (reply.authorUserId) await readThread(tx, root.id, reply.authorUserId, reply.seq)
}

export async function readThread(db: Tx | Db, rootId: string, userId: string, seq: number) {
  await db
    .update(threadFollows)
    .set({ lastReadSeq: sql`greatest(${threadFollows.lastReadSeq}, ${seq})` })
    .where(and(eq(threadFollows.rootMessageId, rootId), eq(threadFollows.userId, userId)))
}

// Replies by others after the follower's read mark within their unread window; an unfollowed thread counts nothing.
// A bot's reply to a run the follower started counts as an @ to them.
export function stateColumnsAt(now?: Date) {
  const window = withinUnreadWindow(sql`m.created_at`, threadFollows.userId, now)
  return {
    rootId: threadFollows.rootMessageId,
    groupId: threadFollows.groupId,
    following: threadFollows.following,
    lastReadSeq: threadFollows.lastReadSeq,
    unread:
      sql<number>`(select count(*) from messages m where m.thread_root_id = ${threadFollows.rootMessageId}
    and m.seq > ${threadFollows.lastReadSeq} and m.author_user_id is distinct from ${threadFollows.userId}
    and m.recalled_at is null and m.kind <> 'event' and ${window})`.mapWith(Number),
    mentioned: sql<boolean>`coalesce((select true from messages m where m.thread_root_id = ${threadFollows.rootMessageId}
    and m.seq > ${threadFollows.lastReadSeq} and m.author_user_id is distinct from ${threadFollows.userId}
    and m.recalled_at is null and ${window} and (m.meta->'userMentions' @> jsonb_build_array(${threadFollows.userId})
      or exists (select 1 from runs r where r.id = m.run_id and r.trigger_user_id = ${threadFollows.userId})) limit 1), false)`,
  }
}

export const stateColumns = stateColumnsAt()

export const stateDto = (r: {
  rootId: string
  groupId: string
  following: boolean
  lastReadSeq: number
  unread: number
  mentioned: boolean
}): ThreadStateDto => ({
  rootId: r.rootId,
  groupId: r.groupId,
  following: r.following,
  lastReadSeq: r.lastReadSeq,
  unread: r.following ? r.unread : 0,
  mentioned: r.following && r.mentioned,
})

/** `userId`'s state of the thread; not following it when they never did. */
export async function threadState(ctx: Ctx, root: Pick<MessageRow, 'id' | 'groupId'>, userId: string) {
  const [row] = await ctx.db
    .select(stateColumnsAt(ctx.now()))
    .from(threadFollows)
    .where(and(eq(threadFollows.rootMessageId, root.id), eq(threadFollows.userId, userId)))
  return row
    ? stateDto(row)
    : {
        rootId: root.id,
        groupId: root.groupId,
        following: false,
        lastReadSeq: 0,
        unread: 0,
        mentioned: false,
      }
}

/** After a reply came or went: the root's summary to every member, each follower's own state to them. */
export async function publishThread(ctx: Ctx, root: Pick<MessageRow, 'id' | 'groupId'>) {
  const [summary, followers] = await Promise.all([
    threadSummaries(ctx, [root.id]),
    ctx.db
      .select({ ...stateColumnsAt(ctx.now()), userId: threadFollows.userId })
      .from(threadFollows)
      .where(and(eq(threadFollows.rootMessageId, root.id), eq(threadFollows.following, true)))
      .orderBy(asc(threadFollows.createdAt)),
  ])
  ctx.bus.publish(await memberIds(ctx, root.groupId), {
    t: 'thread.updated',
    groupId: root.groupId,
    rootId: root.id,
    thread: summary.get(root.id) ?? null,
  })
  for (const f of followers) ctx.bus.publish([f.userId], { t: 'thread.state', ...stateDto(f) })
}

/** Marks all unread followed threads of `userId` in live groups of `teamId` read and notifies their clients. */
export async function readAllThreadsInTeam(ctx: Ctx, userId: string, teamId: string) {
  const lastSeq = sql<number>`coalesce((select max(m.seq) from messages m where m.thread_root_id = ${threadFollows.rootMessageId}), 0)`
  const rows = await ctx.db
    .select({
      rootId: threadFollows.rootMessageId,
      groupId: threadFollows.groupId,
      lastSeq,
    })
    .from(threadFollows)
    .innerJoin(groups, eq(groups.id, threadFollows.groupId))
    .where(
      and(
        eq(threadFollows.userId, userId),
        eq(threadFollows.following, true),
        eq(groups.teamId, teamId),
        isNull(groups.archivedAt),
        sql`${lastSeq} > ${threadFollows.lastReadSeq}`,
      ),
    )
  for (const r of rows) {
    await readThread(ctx.db, r.rootId, userId, r.lastSeq)
    await readThreadMentions(ctx, userId, r.rootId, r.lastSeq)
    ctx.bus.publish([userId], {
      t: 'thread.state',
      ...(await threadState(ctx, { id: r.rootId, groupId: r.groupId }, userId)),
    })
  }
}

/** Refreshes the root's thread summary when activity lands under `rootId` without a regular reply message. */
export async function touchThread(ctx: Ctx, rootId: string | null | undefined) {
  if (!rootId) return
  const [root] = await ctx.db.select().from(messages).where(eq(messages.id, rootId))
  if (root && !isArtifactChat(root)) await publishThread(ctx, root)
}

/** Thread replies not also sent to the group live in their thread only. */
export const inMainTimeline = sql`(${messages.threadRootId} is null or ${messages.meta}->>'alsoSent' is not null)`
