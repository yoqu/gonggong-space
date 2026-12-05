import type {
  GroupDto,
  MessageDto,
  NotificationDto,
  NotificationUnreadDto,
  TeamDto,
  ThreadInboxDto,
  WebEvent,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupMembers } from '../src/db/schema.js'
import { notify } from '../src/modules/notifications/notify.js'
import { isNotificationSuppressed } from '../src/modules/notifications/suppress.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function setup() {
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const g = await t.seed.group({ createdBy: wang.id, memberIds: [li.id] })
  const as = async (id: string) => client(t, await t.seed.cookie(id))
  const seen: WebEvent[] = []
  t.ctx.bus.attach(li.id, (e) => seen.push(e))
  return { wang, li, g, asWang: await as(wang.id), asLi: await as(li.id), seen }
}

const send = (c: ReturnType<typeof client>, groupId: string, body: string, threadRootId?: string) =>
  c.post<MessageDto>(`/api/groups/${groupId}/messages`, {
    body,
    clientId: `c-${Math.random()}`,
    ...(threadRootId && { threadRootId }),
  })
const notes = async (c: ReturnType<typeof client>) =>
  (await c.get<NotificationDto[]>('/api/notifications')).body
const badge = async (c: ReturnType<typeof client>) =>
  (await c.get<NotificationUnreadDto>('/api/notifications/unread')).body.n
const groupOf = async (c: ReturnType<typeof client>, id: string) =>
  (await c.get<GroupDto[]>('/api/groups')).body.find((g) => g.id === id)

describe('动态 badge', () => {
  it('counts what asks something of me, not outcomes', async () => {
    const s = await setup()
    await notify(t.ctx, s.li.id, 'chain_done', { groupId: s.g.id, hops: 2 })
    await notify(t.ctx, s.li.id, 'join_decided', { groupId: s.g.id })
    expect(await badge(s.asLi)).toBe(0)
    await send(s.asWang, s.g.id, '@李建国 看下')
    expect(await badge(s.asLi)).toBe(1)
    expect(await notes(s.asLi)).toHaveLength(3)
  })

  it('a team counts unread DMs and 动态, not unread group chatter or muted DMs', async () => {
    const s = await setup()
    await send(s.asWang, s.g.id, '大家好')
    await send(s.asWang, s.g.id, '@李建国 看下')
    const team = async () => (await s.asLi.get<TeamDto[]>('/api/teams')).body[0]!.unread
    expect(await team()).toBe(1)
    await notify(t.ctx, s.li.id, 'chain_done', { groupId: s.g.id, hops: 2 })
    expect(await team()).toBe(1)
  })
})

describe('一处清处处清', () => {
  it('reading an @ in 动态 reads its group up to it, on every device', async () => {
    const s = await setup()
    const m = (await send(s.asWang, s.g.id, '@李建国 看下')).body
    await send(s.asWang, s.g.id, '后面这条')
    const [n] = await notes(s.asLi)
    expect((await s.asLi.post(`/api/notifications/${n!.id}/read`)).status).toBe(204)
    expect(s.seen).toContainEqual(
      expect.objectContaining({
        t: 'notification.resolved',
        unread: 0,
        notifications: [expect.objectContaining({ id: n!.id })],
      }),
    )
    const g = await groupOf(s.asLi, s.g.id)
    expect(g).toMatchObject({ mentionCount: 0, unread: 1 })
    const [member] = await t.db.select().from(groupMembers).where(eq(groupMembers.userId, s.li.id))
    expect(member!.lastReadSeq).toBe(m.seq)
    expect(s.seen.some((e) => e.t === 'group.updated')).toBe(true)
  })

  it('全部标为已读 and deleting are told to every device', async () => {
    const s = await setup()
    await send(s.asWang, s.g.id, '@李建国 一')
    await notify(t.ctx, s.li.id, 'chain_done', { groupId: s.g.id, hops: 2 })
    await s.asLi.post('/api/notifications/read-all')
    expect(s.seen.filter((e) => e.t === 'notification.resolved').at(-1)).toMatchObject({ unread: 0 })
    expect((await groupOf(s.asLi, s.g.id))?.mentionCount).toBe(0)
    const [a, b] = await notes(s.asLi)
    await s.asLi.del(`/api/notifications/${a!.id}`)
    expect(s.seen.at(-1)).toEqual({ t: 'notification.removed', ids: [a!.id], unread: 0 })
    await s.asLi.del('/api/notifications/read')
    expect(s.seen.at(-1)).toEqual({ t: 'notification.removed', ids: [b!.id], unread: 0 })
  })

  it('unfollowing a thread settles its @ of me', async () => {
    const s = await setup()
    const root = (await send(s.asWang, s.g.id, '话题开头')).body
    await send(s.asWang, s.g.id, '@李建国 话题里找你', root.id)
    expect(await badge(s.asLi)).toBe(1)
    await s.asLi.put(`/api/messages/${root.id}/thread/follow`, { following: false })
    expect(await badge(s.asLi)).toBe(0)
  })

  it('recalling a message drops the @ it raised, words and all', async () => {
    const s = await setup()
    const m = (await send(s.asWang, s.g.id, '@李建国 发错了')).body
    const [n] = await notes(s.asLi)
    await s.asWang.post(`/api/messages/${m.id}/recall`)
    expect(await notes(s.asLi)).toEqual([])
    expect(s.seen).toContainEqual({ t: 'notification.removed', ids: [n!.id], unread: 0 })
  })
})

describe('push suppression', () => {
  it('reading a group holds back its main-timeline pushes, a thread’s only while that thread is open', () => {
    const reading = { groupId: 'g1', threadRootId: 'r1' as string | null }
    const isReading = (_u: string, groupId: string, threadRootId?: string) =>
      reading.groupId === groupId && (!threadRootId || reading.threadRootId === threadRootId)
    const n = (payload: Record<string, unknown>) => ({ payload })
    expect(isNotificationSuppressed(isReading, 'u', n({ groupId: 'g1' }))).toBe(true)
    expect(isNotificationSuppressed(isReading, 'u', n({ groupId: 'g1', threadRootId: 'r1' }))).toBe(true)
    expect(isNotificationSuppressed(isReading, 'u', n({ groupId: 'g1', threadRootId: 'r2' }))).toBe(false)
    reading.threadRootId = null
    expect(isNotificationSuppressed(isReading, 'u', n({ groupId: 'g1', threadRootId: 'r1' }))).toBe(false)
  })

  it('the bus knows which thread a connection shows', () => {
    const reading = { groupId: 'g1', threadRootId: 'r1' }
    t.ctx.bus.attach(
      'u1',
      () => {},
      undefined,
      () => reading,
    )
    expect(t.ctx.bus.isReading('u1', 'g1')).toBe(true)
    expect(t.ctx.bus.isReading('u1', 'g1', 'r1')).toBe(true)
    expect(t.ctx.bus.isReading('u1', 'g1', 'r2')).toBe(false)
    expect(t.ctx.bus.isReading('u1', 'g2')).toBe(false)
  })
})

describe('GET /api/threads?unread=true', () => {
  it('returns only unread followed threads even when newer followed threads are already read', async () => {
    const s = await setup()
    const older = (await send(s.asWang, s.g.id, '旧话题')).body
    await send(s.asWang, s.g.id, '@李建国 请看旧话题', older.id)
    const newer = (await send(s.asWang, s.g.id, '新话题')).body
    await send(s.asWang, s.g.id, '@李建国 请看新话题', newer.id)
    await s.asLi.put(`/api/messages/${newer.id}/thread/read`, {})

    const all = (await s.asLi.get<ThreadInboxDto>('/api/threads')).body.threads
    expect(all.map((x) => x.root.id)).toEqual([newer.id, older.id])

    const onlyUnread = (await s.asLi.get<ThreadInboxDto>('/api/threads?unread=true&limit=1')).body.threads
    expect(onlyUnread.map((x) => x.root.id)).toEqual([older.id])
    expect(onlyUnread[0]?.state.unread).toBe(1)
  })
})
