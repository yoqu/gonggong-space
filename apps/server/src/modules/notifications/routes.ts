import {
  AWAITING_NOTIFICATION_TYPES,
  type NotificationDto,
  type NotificationUnreadDto,
  PushSubscriptionReq,
  unreadCutoff,
} from '@gonggong/protocol'
import { and, count, desc, eq, inArray, isNotNull, isNull, not, or } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { notifications, pushSubscriptions } from '../../db/schema.js'
import { locale } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { idParam } from '../../lib/ids.js'
import { requireUser } from '../auth/session.js'
import { currentTeam } from '../teams/service.js'
import { readAllThreadsInTeam } from '../threads/service.js'
import {
  badgeNotificationAt,
  knownNotification,
  notificationDto,
  publishRemoved,
  publishResolved,
  withGroupTitles,
} from './notify.js'
import { vapidKeys } from './push.js'
import { readMentionSources } from './settle.js'

const LIMIT = 100
/** The badge stops counting here (shown as 99+), so a long-ignored inbox costs no more than a busy one. */
const UNREAD_CAP = 100

export function notificationRoutes(ctx: Ctx) {
  /** The current team's notifications plus platform-level ones, which show in every team. */
  const inTeam = async (req: FastifyRequest, userId: string) =>
    or(eq(notifications.teamId, await currentTeam(ctx, req, userId)), isNull(notifications.teamId))

  /** What the center lists, and so what the badge counts. */
  const listed = async (req: FastifyRequest, userId: string) =>
    and(eq(notifications.userId, userId), knownNotification, await inTeam(req, userId))

  return async (app: FastifyInstance) => {
    app.get('/api/notifications', async (req) => {
      const user = await requireUser(ctx, req)
      const rows = await ctx.db
        .select()
        .from(notifications)
        .where(await listed(req, user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(LIMIT)
      const payloads = await withGroupTitles(
        ctx,
        rows.map((r) => r.payload as NotificationDto['payload']),
      )
      const cutoff = unreadCutoff(user.notifyPrefs, ctx.now())
      return rows.map((r, i) => notificationDto({ ...r, payload: payloads[i] }, cutoff))
    })

    app.get('/api/notifications/unread', async (req): Promise<NotificationUnreadDto> => {
      const user = await requireUser(ctx, req)
      const unread = ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(await listed(req, user.id), badgeNotificationAt(ctx.now())))
        .limit(UNREAD_CAP)
        .as('unread')
      const [row] = await ctx.db.select({ n: count() }).from(unread)
      return { n: row?.n ?? 0 }
    })

    app.post<{ Params: { id: string } }>('/api/notifications/:id/read', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const id = idParam(req.params.id, '通知不存在')
      const [row] = await ctx.db
        .update(notifications)
        .set({ readAt: ctx.now() })
        .where(and(eq(notifications.id, id), eq(notifications.userId, user.id), isNull(notifications.readAt)))
        .returning()
      if (row) {
        await publishResolved(ctx, user.id, [row])
        await readMentionSources(ctx, user.id, [row])
      } else {
        const [known] = await ctx.db
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.id, id), eq(notifications.userId, user.id)))
        if (!known) fail('not_found', '通知不存在')
      }
      return reply.status(204).send()
    })

    app.post('/api/notifications/read-all', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, user.id)
      const rows = await ctx.db
        .update(notifications)
        .set({ readAt: ctx.now() })
        .where(
          and(
            eq(notifications.userId, user.id),
            isNull(notifications.readAt),
            or(eq(notifications.teamId, teamId), isNull(notifications.teamId)),
          ),
        )
        .returning()
      if (rows.length) {
        await publishResolved(ctx, user.id, rows)
        await readMentionSources(ctx, user.id, rows)
      }
      await readAllThreadsInTeam(ctx, user.id, teamId)
      return reply.status(204).send()
    })

    app.delete('/api/notifications/read', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const rows = await ctx.db
        .delete(notifications)
        .where(
          and(
            eq(notifications.userId, user.id),
            isNotNull(notifications.readAt),
            await inTeam(req, user.id),
            not(
              and(
                inArray(notifications.type, [...AWAITING_NOTIFICATION_TYPES]),
                isNull(notifications.resolvedAt),
              )!,
            ),
          ),
        )
        .returning({ id: notifications.id })
      await publishRemoved(
        ctx,
        user.id,
        rows.map((r) => r.id),
      )
      return reply.status(204).send()
    })

    app.delete<{ Params: { id: string } }>('/api/notifications/:id', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const id = idParam(req.params.id, '通知不存在')
      const [row] = await ctx.db
        .delete(notifications)
        .where(and(eq(notifications.id, id), eq(notifications.userId, user.id)))
        .returning({ id: notifications.id })
      if (!row) return fail('not_found', '通知不存在')
      await publishRemoved(ctx, user.id, [row.id])
      return reply.status(204).send()
    })

    app.get('/api/push/key', async (req) => {
      await requireUser(ctx, req)
      return { publicKey: (await vapidKeys(ctx)).publicKey }
    })

    /** One row per browser endpoint: a browser re-subscribing under another account moves over to it. */
    app.post('/api/push/subscriptions', async (req, reply) => {
      const user = await requireUser(ctx, req)
      const { endpoint, keys } = PushSubscriptionReq.parse(req.body)
      await ctx.db
        .insert(pushSubscriptions)
        .values({ userId: user.id, endpoint, keys, locale: locale() })
        .onConflictDoUpdate({
          target: pushSubscriptions.endpoint,
          set: { userId: user.id, keys, locale: locale() },
        })
      return reply.status(204).send()
    })

    app.delete<{ Querystring: { endpoint?: string } }>('/api/push/subscriptions', async (req, reply) => {
      const user = await requireUser(ctx, req)
      await ctx.db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, user.id),
            eq(pushSubscriptions.endpoint, req.query.endpoint ?? ''),
          ),
        )
      return reply.status(204).send()
    })
  }
}
