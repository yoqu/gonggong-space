import type { BotDto } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { messages, runs, users } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function seedBotWithRuns(
  entries: { status: 'completed' | 'interrupted'; step: string; endedAt: Date }[],
  opts?: { ownerDisabled?: boolean },
) {
  const owner = await t.seed.user({ name: '主人' })
  const viewer = await t.seed.user({ name: '同事' })
  const m = await t.seed.machine(owner.id, { name: 'mac' })
  const bot = await t.seed.bot({
    ownerId: owner.id,
    name: '测试 Bot',
    machineId: m.machine.id,
    binding: 'bound',
    triggerScope: 'all',
  })
  const g = await t.seed.group({ createdBy: owner.id, memberIds: [owner.id, viewer.id], botIds: [bot.id] })
  const [msg] = await t.db
    .insert(messages)
    .values({ groupId: g.id, kind: 'user', authorUserId: viewer.id, body: '做一版' })
    .returning()
  for (const e of entries) {
    await t.db.insert(runs).values({
      groupId: g.id,
      botId: bot.id,
      triggerMessageId: msg!.id,
      originUserId: viewer.id,
      status: e.status,
      step: e.step,
      endedAt: e.endedAt,
    })
  }
  if (opts?.ownerDisabled) {
    await t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, owner.id))
  }
  const me = client(t, await t.seed.cookie(viewer.id))
  const res = await me.get<BotDto[]>('/api/bots')
  expect(res.status).toBe(200)
  return res.body.find((b) => b.id === bot.id)
}

describe('Bot healthError derivation (GET /api/bots)', () => {
  it('flags billing when the latest ended run failed with insufficient quota or credit balance', async () => {
    const dto = await seedBotWithRuns([
      {
        status: 'interrupted',
        step: 'API error 402: Your credit balance is too low to access the Anthropic API.',
        endedAt: new Date('2026-12-16T08:00:00Z'),
      },
    ])
    expect(dto?.healthError).toBe('billing')
  })

  it('flags suspended when the latest ended run failed with account suspended or owner is disabled', async () => {
    const banned = await seedBotWithRuns([
      {
        status: 'interrupted',
        step: 'Organization has been disabled / account suspended',
        endedAt: new Date('2026-12-16T08:00:00Z'),
      },
    ])
    expect(banned?.healthError).toBe('suspended')

    const disabledOwner = await seedBotWithRuns([], { ownerDisabled: true })
    expect(disabledOwner?.healthError).toBe('suspended')
  })

  it('flags auth when the latest ended run failed with authentication required', async () => {
    const dto = await seedBotWithRuns([
      {
        status: 'interrupted',
        step: 'Authentication required: 尚未登录或登录已过期',
        endedAt: new Date('2026-12-16T08:00:00Z'),
      },
    ])
    expect(dto?.healthError).toBe('auth')
  })

  it('clears healthError once a newer run completes and ignores ordinary stops', async () => {
    const recovered = await seedBotWithRuns([
      {
        status: 'interrupted',
        step: 'insufficient_quota: 余额不足',
        endedAt: new Date('2026-12-16T07:00:00Z'),
      },
      {
        status: 'completed',
        step: '',
        endedAt: new Date('2026-12-16T08:00:00Z'),
      },
    ])
    expect(recovered?.healthError).toBeNull()

    const stopped = await seedBotWithRuns([
      {
        status: 'interrupted',
        step: '被蒋庆手动停止',
        endedAt: new Date('2026-12-16T08:00:00Z'),
      },
    ])
    expect(stopped?.healthError).toBeNull()
    expect(stopped?.ownerRole).toBe('member')
  })

  it('exposes ownerRole as sysadmin for platform bots', async () => {
    const admin = await t.seed.user({ name: '平台超管', role: 'sysadmin' })
    const viewer = await t.seed.user({ name: '同事' })
    const m = await t.seed.machine(admin.id, { name: 'mac' })
    const bot = await t.seed.bot({
      ownerId: admin.id,
      name: '共字君Codex',
      machineId: m.machine.id,
      binding: 'bound',
      triggerScope: 'all',
    })
    const me = client(t, await t.seed.cookie(viewer.id))
    const res = await me.get<BotDto[]>('/api/bots')
    expect(res.status).toBe(200)
    expect(res.body.find((b) => b.id === bot.id)?.ownerRole).toBe('sysadmin')
  })
})
