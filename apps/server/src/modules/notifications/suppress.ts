import type { NotificationDto, NotifyPrefs } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { users } from '../../db/schema.js'

type IsReading = (userId: string, groupId: string, threadRootId?: string) => boolean

/**
 * Whether the recipient is already looking at what this notification is about on a visible, focused page: its group,
 * or for a thread reply that thread (reading the group's main timeline does not show its threads).
 */
export function isNotificationSuppressed(
  isReading: IsReading,
  userId: string,
  notification: Pick<NotificationDto, 'payload'>,
) {
  const { groupId, threadRootId } = notification.payload
  return (
    typeof groupId === 'string' &&
    isReading(userId, groupId, typeof threadRootId === 'string' ? threadRootId : undefined)
  )
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

/** 勿扰: paused until later, or inside the daily quiet hours (which may cross midnight) in their time zone. */
export function inQuietTime(prefs: NotifyPrefs, now: Date) {
  if (prefs.pausedUntil && new Date(prefs.pausedUntil) > now) return true
  const q = prefs.quietHours
  if (!q) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: q.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const at = part('hour') * 60 + part('minute')
  const start = minutes(q.start)
  const end = minutes(q.end)
  return start <= end ? at >= start && at < end : at >= start || at < end
}

/** Push (browser and Feishu) is held back while the user reads the group or is in 勿扰; in-app rows are not. */
export async function pushSuppressed(
  ctx: Ctx,
  userId: string,
  notification: Pick<NotificationDto, 'payload'>,
) {
  if (isNotificationSuppressed((...a) => ctx.bus.isReading(...a), userId, notification)) return true
  const [user] = await ctx.db.select({ prefs: users.notifyPrefs }).from(users).where(eq(users.id, userId))
  return !!user && inQuietTime(user.prefs, ctx.now())
}
