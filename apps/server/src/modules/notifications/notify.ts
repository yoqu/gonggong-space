import {
  type AwaitingNotificationType,
  DEFAULT_UNREAD_EXPIRY_DAYS,
  type NotificationDto,
  NotificationType,
  PUSHED_NOTIFICATION_TYPES,
  QUIET_NOTIFICATION_TYPES,
} from '@gonggong/protocol'
import { and, count, eq, inArray, isNull, notInArray, type SQL, type SQLWrapper, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { messages, notifications } from '../../db/schema.js'
import { groupTitles } from '../groups/title.js'
import { teamOfBot, teamOfGroup } from '../teams/service.js'
import { mirrorNotificationRead, sendFeishuNotice } from './feishu.js'
import { sendPush } from './push.js'

type Row = typeof notifications.$inferSelect

/** Rows of retired types (the lock era's 'lock') stay stored but are neither listed nor counted. */
export const knownNotification = inArray(notifications.type, NotificationType.options)

/** True when `createdAt` falls inside `userId`'s `unreadExpireDays` window (`0` = unlimited). */
export function withinUnreadWindow(createdAt: SQL | SQLWrapper, userId: SQL | SQLWrapper, now?: Date) {
  const days = sql`coalesce((select (u.notify_prefs->>'unreadExpireDays')::int from users u where u.id = ${userId}), ${DEFAULT_UNREAD_EXPIRY_DAYS})`
  const clock = now ? sql`${now.toISOString()}::timestamptz` : sql`now()`
  return sql`(${days} <= 0 or ${createdAt} >= ${clock} - make_interval(days => ${days}))`
}

/** What the 动态 badge counts: unread rows of known types within the expiry window that ask something of the reader. */
export const badgeNotificationAt = (now?: Date) =>
  and(
    knownNotification,
    notInArray(notifications.type, [...QUIET_NOTIFICATION_TYPES]),
    isNull(notifications.readAt),
    withinUnreadWindow(notifications.createdAt, notifications.userId, now),
  )

export const badgeNotification = badgeNotificationAt()

export const notificationDto = (n: Row, cutoff?: Date | null): NotificationDto => {
  const readAt = n.readAt ?? (cutoff && n.createdAt < cutoff ? cutoff : null)
  return {
    id: n.id,
    teamId: n.teamId,
    type: n.type as NotificationDto['type'],
    payload: n.payload as NotificationDto['payload'],
    readAt: readAt?.toISOString() ?? null,
    resolvedAt: n.resolvedAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
  }
}

/** Payloads name the group as it is titled now (a DM follows its Bot's current name). */
export async function withGroupTitles(ctx: Ctx, payloads: NotificationDto['payload'][]) {
  const titles = await groupTitles(
    ctx,
    payloads.map((p) => String(p.groupId ?? '')),
  )
  return payloads.map((p) => {
    const title = titles.get(String(p.groupId ?? ''))
    return title === undefined ? p : { ...p, groupName: title }
  })
}

/**
 * Stores an in-app notification for one user, pushes it live and, for actionable types, to their browsers and Feishu.
 * `teamId` files it under that team (null: every team); by default the team of the payload's group or bot.
 */
export async function notify(
  ctx: Ctx,
  userId: string,
  type: NotificationDto['type'],
  payload: NotificationDto['payload'],
  teamId?: string | null,
) {
  const [titled] = await withGroupTitles(ctx, [payload])
  if (teamId === undefined)
    teamId = payload.groupId
      ? await teamOfGroup(ctx, String(payload.groupId))
      : payload.botId
        ? await teamOfBot(ctx, String(payload.botId))
        : null
  const [row] = (await ctx.db
    .insert(notifications)
    .values({ userId, teamId, type, payload: titled })
    .returning()) as [Row]
  const dto = notificationDto(row)
  ctx.bus.publish([userId], { t: 'notification.new', notification: dto })
  // Push delivery can be slow; it must not hold up the flow that raised the notification.
  if (!PUSHED_NOTIFICATION_TYPES.includes(type)) return
  void sendPush(ctx, userId, dto).catch((e) => console.warn('web push failed:', e))
  void sendFeishuNotice(ctx, userId, dto).catch((e) => console.warn('feishu notice failed:', e))
}

/**
 * The requests these notifications asked about were settled: mark them handled (and read) for every recipient.
 * `groupId` narrows payloads keyed by something not unique across groups (a bot); `patch` adds to their payloads.
 */
export async function resolveNotifications(
  ctx: Ctx,
  type: AwaitingNotificationType,
  key:
    | 'approvalId'
    | 'questionSetId'
    | 'conflictId'
    | 'botId'
    | 'requestId'
    | 'operationId'
    | 'versionId'
    | 'trustId',
  ids: string[],
  groupId?: string,
  patch?: Record<string, unknown>,
) {
  if (!ids.length) return
  const now = ctx.now()
  const rows = (await ctx.db
    .update(notifications)
    .set({
      ...(patch ? { payload: sql`${notifications.payload} || ${JSON.stringify(patch)}::jsonb` } : {}),
      resolvedAt: now,
      readAt: sql`coalesce(${notifications.readAt}, ${now.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(notifications.type, type),
        isNull(notifications.resolvedAt),
        inArray(sql`${notifications.payload}->>${key}`, ids),
        groupId === undefined ? undefined : sql`${notifications.payload}->>'groupId' = ${groupId}`,
      ),
    )
    .returning()) as Row[]
  for (const userId of new Set(rows.map((r) => r.userId))) {
    await publishResolved(
      ctx,
      userId,
      rows.filter((r) => r.userId === userId),
    )
  }
}

/** Marks `userId`'s unread notifications matching `where` read and tells all their connections. */
async function readWhere(ctx: Ctx, userId: string, where: SQL | undefined) {
  const rows = (await ctx.db
    .update(notifications)
    .set({ readAt: ctx.now() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), where))
    .returning()) as Row[]
  if (rows.length) await publishResolved(ctx, userId, rows)
}

/** Reading a group up to `seq` also reads the @ notifications of the messages it covered. */
export const readMentions = (ctx: Ctx, userId: string, groupId: string, seq: number) =>
  readWhere(
    ctx,
    userId,
    and(
      eq(notifications.type, 'mention'),
      sql`${notifications.payload}->>'groupId' = ${groupId}`,
      // An @ in a thread is settled by reading the thread (readThreadMentions).
      sql`exists (select 1 from ${messages} where ${messages.id}::text = ${notifications.payload}->>'messageId' and ${messages.groupId} = ${groupId} and ${messages.seq} <= ${seq}
        and (${messages.threadRootId} is null or ${messages.meta}->>'alsoSent' is not null))`,
    ),
  )

/** Marks `userId`'s 被 @ notifications for replies of the thread up to `seq` (all when omitted) read. */
export const readThreadMentions = (ctx: Ctx, userId: string, rootId: string, seq = Number.MAX_SAFE_INTEGER) =>
  readWhere(
    ctx,
    userId,
    and(
      eq(notifications.type, 'mention'),
      sql`exists (select 1 from ${messages} where ${messages.id}::text = ${notifications.payload}->>'messageId' and ${messages.threadRootId} = ${rootId} and ${messages.seq} <= ${seq})`,
    ),
  )

/** The saved message was done, removed or rescheduled: the reminder that fired for it has nothing left to say. */
export const readReminders = (ctx: Ctx, userId: string, messageId: string) =>
  readWhere(
    ctx,
    userId,
    and(eq(notifications.type, 'reminder'), sql`${notifications.payload}->>'messageId' = ${messageId}`),
  )

/** A recalled message no longer @s anyone, and its words must not outlive it in their 动态. */
export async function dropRecalledMentions(ctx: Ctx, messageId: string) {
  const rows = await ctx.db
    .delete(notifications)
    .where(and(eq(notifications.type, 'mention'), sql`${notifications.payload}->>'messageId' = ${messageId}`))
    .returning({ id: notifications.id, userId: notifications.userId })
  for (const userId of new Set(rows.map((r) => r.userId)))
    await publishRemoved(
      ctx,
      userId,
      rows.filter((r) => r.userId === userId).map((r) => r.id),
    )
}

/** `userId`'s 动态 badge over every team (clients of several teams re-count their own). */
async function badge(ctx: Ctx, userId: string) {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), badgeNotificationAt(ctx.now())))
  return row?.n ?? 0
}

export async function publishResolved(ctx: Ctx, userId: string, rows: Row[]) {
  ctx.bus.publish([userId], {
    t: 'notification.resolved',
    notifications: rows.map((r) => notificationDto(r)),
    unread: await badge(ctx, userId),
  })
  void mirrorNotificationRead(ctx, rows).catch((e) => console.warn('feishu read mirror:', e))
}

export async function publishRemoved(ctx: Ctx, userId: string, ids: string[]) {
  if (ids.length)
    ctx.bus.publish([userId], { t: 'notification.removed', ids, unread: await badge(ctx, userId) })
}
