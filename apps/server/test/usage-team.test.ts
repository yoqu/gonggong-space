import type { UsageFacetsDto, UsageOverviewDto, UsageRunsDto } from '@gonggong/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { messages, runs } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

/** Two teams with a run each; the team page analytics must only see its own team's runs. */
async function world() {
  const owner = await t.seed.user({ name: '团队所有者' })
  const member = await t.seed.user({ name: '普通成员' })
  const outsider = await t.seed.user({ name: '外人', teamId: null })
  const other = await t.seed.team({ ownerId: outsider.id, name: '别的团队', memberIds: [owner.id] })
  const mine = await t.seed.bot({ ownerId: member.id, name: '成员的 Claude' })
  const theirs = await t.seed.bot({ ownerId: outsider.id, name: '外人的 Codex', teamId: other.id })
  const g1 = await t.seed.group({ createdBy: owner.id, name: '本团队群', memberIds: [member.id] })
  const g2 = await t.seed.group({ createdBy: outsider.id, name: '别的群', teamId: other.id })
  const [m1] = await t.db.insert(messages).values({ groupId: g1.id, kind: 'user', body: 'x' }).returning()
  const [m2] = await t.db.insert(messages).values({ groupId: g2.id, kind: 'user', body: 'x' }).returning()
  const now = new Date(Date.now() - 3_600_000)
  const run = (botId: string, msg: typeof m1, origin: string, totalTokens: number) => ({
    groupId: msg!.groupId,
    botId,
    triggerMessageId: msg!.id,
    originUserId: origin,
    triggerUserId: origin,
    status: 'completed',
    usage: { totalTokens, inputTokens: totalTokens, outputTokens: 0 },
    queuedAt: now,
    startedAt: now,
    endedAt: now,
  })
  await t.db.insert(runs).values([run(mine.id, m1, member.id, 1200), run(theirs.id, m2, outsider.id, 9000)])
  const teamId = mine.teamId
  return { owner, member, outsider, teamId, other }
}

const get = async <T>(userId: string, path: string) => client(t, await t.seed.cookie(userId)).get<T>(path)

describe('team usage analytics (/api/teams/:teamId/usage/*)', () => {
  it('gives team admins the whole team, and nothing from other teams', async () => {
    const w = await world()
    const base = `/api/teams/${w.teamId}/usage`
    const overview = await get<UsageOverviewDto>(w.owner.id, `${base}/overview?preset=7d&tz=UTC`)
    expect(overview.status).toBe(200)
    expect(overview.body.kpi.totalTokens).toBe(1200)
    expect(overview.body.kpi.totalRuns).toBe(1)
    const facets = await get<UsageFacetsDto>(w.owner.id, `${base}/facets?preset=7d&tz=UTC`)
    expect(facets.body.bots.map((b) => b.label)).toEqual(['成员的 Claude'])
    const list = await get<UsageRunsDto>(w.owner.id, `${base}/runs?preset=7d&tz=UTC`)
    expect(list.body.items.map((r) => r.botName)).toEqual(['成员的 Claude'])
  })

  it('ignores a teamId query that points elsewhere', async () => {
    const w = await world()
    const res = await get<UsageOverviewDto>(
      w.owner.id,
      `/api/teams/${w.teamId}/usage/overview?preset=7d&tz=UTC&teamId=${w.other.id}`,
    )
    expect(res.body.kpi.totalTokens).toBe(1200)
  })

  it('refuses plain members and outsiders', async () => {
    const w = await world()
    const path = `/api/teams/${w.teamId}/usage/overview?preset=7d&tz=UTC`
    expect((await get(w.member.id, path)).status).toBe(403)
    expect((await get(w.outsider.id, path)).status).toBe(404)
  })
})
