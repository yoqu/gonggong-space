import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ArtifactSubmitRes, RunStart, ServerToDaemon } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { artifactMembers, artifacts, auditLogs, messages, runs, teamMembers } from '../src/db/schema.js'
import { worksSpace } from '../src/modules/artifacts/new-work.js'
import { cardOf } from '../src/modules/artifacts/service.js'
import { schedule } from '../src/modules/runs/scheduler.js'
import { createTestApp, type TestApp } from './support/app.js'
import { artifactWorld, L1 } from './support/artifacts.js'
import { sha } from './support/sync.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-data-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

describe('artifact_list, artifact_get and cross-group checkout', () => {
  async function callTool(runId: string, token: string, name: string, args: Record<string, unknown> = {}) {
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/daemon/runs/${runId}/tools/${name}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { arguments: args },
    })
    return { status: res.statusCode, body: res.json() as { text: string; isError: boolean } }
  }

  async function dispatch(
    w: Awaited<ReturnType<typeof artifactWorld>>,
    o: {
      groupId?: string
      botId?: string
      machineId?: string
      who?: string
      meta?: object
      features?: string[]
    },
  ) {
    const sent: ServerToDaemon[] = []
    const machineId = o.machineId ?? w.A.machine.id
    const groupId = o.groupId ?? w.g.id
    const botId = o.botId ?? w.bot.id
    const who = o.who ?? w.wang.id
    vi.spyOn(t.ctx.hub, 'isOnline').mockImplementation((id) => id === machineId)
    vi.spyOn(t.ctx.hub, 'features').mockReturnValue(o.features ?? ['artifacts'])
    vi.spyOn(t.ctx.hub, 'send').mockImplementation((id, m) => {
      if (id !== machineId) return false
      sent.push(m)
      return true
    })
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId,
        kind: 'user',
        authorUserId: who,
        body: '@bot read',
        meta: o.meta ?? { mentions: [botId] },
      })
      .returning()
    const [run] = await t.db
      .insert(runs)
      .values({
        groupId,
        botId,
        triggerMessageId: m!.id,
        triggerUserId: who,
        originUserId: who,
        status: 'queued',
      })
      .returning()
    await schedule(t.ctx, botId)
    const start = sent.find((x): x is RunStart => x.t === 'run.start')!
    const [row] = await t.db.select().from(runs).where(eq(runs.id, run!.id))
    return { start, run: row! }
  }

  it('artifact_list shows team works readable by the initiator and hides private, other-group and other-team works', async () => {
    const w = await artifactWorld(t)
    const ownGroupWork = await w.artifact({ title: '评价小程序原型', createdBy: w.wang.id })
    const privateOwn = await w.artifact({ title: '我的私密稿', visibility: 'private', createdBy: w.wang.id })
    const privateOther = await w.artifact({
      title: '李建国私密稿',
      visibility: 'private',
      createdBy: w.li.id,
    })
    const archived = await w.artifact({ title: '已归档', createdBy: w.wang.id, archivedAt: new Date() })

    // Another group where wang is NOT a member: team-visible is readable, group-visible is not.
    const teamVisible = await w.artifact({
      groupId: w.g2.id,
      botId: w.other.id,
      title: '团队公开设计',
      visibility: 'team',
      createdBy: w.outsider.id,
    })
    const otherGroupOnly = await w.artifact({
      groupId: w.g2.id,
      botId: w.other.id,
      title: '别群内部稿',
      visibility: 'group',
      createdBy: w.outsider.id,
    })
    // Standalone works space owned by wang.
    const worksGroup = await worksSpace(t.ctx, w.wang.id, w.g.teamId)
    const standalone = await w.artifact({
      groupId: worksGroup.id,
      botId: null,
      title: '独立作品',
      visibility: 'private',
      createdBy: w.wang.id,
    })
    // Another team that wang is ALSO a member of: must stay isolated from this team's bot.
    const otherTeamOwner = await t.seed.user({ name: '他队老板', teamId: null })
    const otherTeam = await t.seed.team({ ownerId: otherTeamOwner.id, name: '其他团队' })
    await t.db.insert(teamMembers).values({ teamId: otherTeam.id, userId: w.wang.id, role: 'member' })
    const otherTeamGroup = await t.seed.group({
      teamId: otherTeam.id,
      createdBy: otherTeamOwner.id,
      memberIds: [w.wang.id],
      name: '他队群',
    })
    const otherTeamWork = await w.artifact({
      groupId: otherTeamGroup.id,
      botId: null,
      title: '他队作品',
      visibility: 'team',
      createdBy: w.wang.id,
    })

    // Run in a second group (gB) where wang is a member.
    const gB = await t.seed.group({ createdBy: w.wang.id, name: '研发群', botIds: [w.bot.id] })
    const live = await w.run([], { groupId: gB.id, originUserId: w.wang.id })

    const all = await callTool(live.id, w.A.token, 'artifact_list', {})
    expect(all.status).toBe(200)
    expect(all.body.isError).toBe(false)
    for (const id of [ownGroupWork.id, privateOwn.id, teamVisible.id, standalone.id])
      expect(all.body.text).toContain(id)
    for (const hidden of [privateOther.id, archived.id, otherGroupOnly.id, otherTeamWork.id])
      expect(all.body.text).not.toContain(hidden)
    // Standalone works group title is masked (not leaked as raw group name).
    expect(all.body.text).not.toContain(worksGroup.name)

    const filtered = await callTool(live.id, w.A.token, 'artifact_list', { q: '评价' })
    expect(filtered.body.text).toContain(ownGroupWork.id)
    expect(filtered.body.text).not.toContain(teamVisible.id)

    const groupOnly = await callTool(live.id, w.A.token, 'artifact_list', { scope: 'group' })
    expect(groupOnly.body.text).not.toContain(ownGroupWork.id)
  })

  it('artifact_get reads overview and file contents across groups by id, /works/<id> URL, or title, with version, slice and binary handling', async () => {
    const w = await artifactWorld(t)
    const a = await w.artifact({ title: '评价小程序原型', createdBy: w.wang.id })
    const r1 = await w.run([a.id], { status: 'succeeded' })
    const v1 = (await w.submit(r1.id, a.id, L1)).json() as ArtifactSubmitRes
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
    await w.put(r1.id, a.id, png)
    const v2Files = {
      ...L1,
      'tokens.css': ':root {\n  --color-primary: #226644;\n  --color-bg: #fafaf8;\n  --radius: 12px;\n}\n',
    }
    for (const content of Object.values(v2Files)) await w.put(r1.id, a.id, content)
    const v2Res = await t.app.inject({
      method: 'POST',
      url: `${w.base(r1.id, a.id)}/versions`,
      headers: w.auth(),
      payload: {
        parentVersionId: v1.versionId,
        submitKey: randomUUID(),
        files: [
          ...Object.entries(v2Files).map(([path, content]) => ({
            path,
            hash: sha(content),
            size: Buffer.byteLength(content),
          })),
          { path: 'assets/logo.png', hash: sha(png), size: png.length },
        ],
      },
    })
    expect(v2Res.statusCode).toBe(200)

    // Another group in the same team where wang asks a different bot (even without artifacts daemon feature).
    const gDev = await t.seed.group({ createdBy: w.wang.id, name: '研发群', botIds: [w.bot.id] })
    const live = await w.run([], { groupId: gDev.id, originUserId: w.wang.id })

    // 1. Overview via full /works/<id> URL
    const urlRes = await callTool(live.id, w.A.token, 'artifact_get', {
      artifact: `https://example.com/works/${a.id}?tab=canvas`,
    })
    expect(urlRes.body.isError).toBe(false)
    expect(urlRes.body.text).toContain('评价小程序原型')
    expect(urlRes.body.text).toContain('v2')
    expect(urlRes.body.text).toContain('home（首页）')
    expect(urlRes.body.text).toContain('tokens.css')
    expect(urlRes.body.text).toContain('screens/home.html')

    // 2. Read file by id (with design/<slug>/ prefix stripped automatically)
    const css = await callTool(live.id, w.A.token, 'artifact_get', {
      artifact: a.id,
      path: `${a.dir}/tokens.css`,
    })
    expect(css.body.isError).toBe(false)
    expect(css.body.text).toContain('--color-primary: #226644;')

    // 3. Read line slice with offset + limit
    const slice = await callTool(live.id, w.A.token, 'artifact_get', {
      artifact: '评价小程序原型',
      path: 'tokens.css',
      offset: 1,
      limit: 2,
    })
    expect(slice.body.isError).toBe(false)
    expect(slice.body.text).toContain('--color-primary: #226644;')
    expect(slice.body.text).toContain('--color-bg: #fafaf8;')
    expect(slice.body.text).not.toContain('--radius')

    // 4. Read past version v1
    const oldCss = await callTool(live.id, w.A.token, 'artifact_get', {
      artifact: a.id,
      path: 'tokens.css',
      version: 1,
    })
    expect(oldCss.body.isError).toBe(false)
    expect(oldCss.body.text).toContain('--color-primary: #155332;')

    // 5. Binary file returns friendly notice instead of raw bytes
    const bin = await callTool(live.id, w.A.token, 'artifact_get', {
      artifact: a.id,
      path: 'assets/logo.png',
    })
    expect(bin.body.isError).toBe(false)
    expect(bin.body.text).toContain('二进制文件')

    // 6. Cross-group read is recorded in audit logs
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.action, 'tool.cross_group_read'))
    expect(
      logs.some((l) => l.groupId === gDev.id && (l.detail as { tool: string }).tool === 'artifact_get'),
    ).toBe(true)

    // 7. artifact_list and artifact_get stay visible even on daemons without the `artifacts` feature
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.id, live.id))
    const { start } = await dispatch(w, { groupId: gDev.id, features: ['plugins'] })
    expect(start.hiddenTools).toContain('artifact_checkout')
    expect(start.hiddenTools).not.toContain('artifact_list')
    expect(start.hiddenTools).not.toContain('artifact_get')
  })

  it('artifact_get enforces permissions (group, team, private, collaborator grant, cross-team) and reads hosted sites', async () => {
    const w = await artifactWorld(t)
    const groupOnly = await w.artifact({ title: '群内稿', visibility: 'group', createdBy: w.wang.id })
    const priv = await w.artifact({ title: '私密稿', visibility: 'private', createdBy: w.wang.id })
    const site = await w.artifact({
      title: '演示站点',
      siteDir: 'sites/demo',
      visibility: 'team',
      createdBy: w.wang.id,
    })
    const r1 = await w.run([groupOnly.id, priv.id, site.id], { status: 'succeeded' })
    await w.submit(r1.id, groupOnly.id, L1)
    await w.submit(r1.id, priv.id, L1)
    await w.submit(r1.id, site.id, { 'index.html': '<h1>site</h1>' })

    // outsider is in g2 (same team), NOT in g
    const outsiderRun = await w.run([], { groupId: w.g2.id, botId: w.other.id, originUserId: w.outsider.id })
    expect(
      (await callTool(outsiderRun.id, w.B.token, 'artifact_get', { artifact: groupOnly.id })).body.isError,
    ).toBe(true)
    expect(
      (await callTool(outsiderRun.id, w.B.token, 'artifact_get', { artifact: priv.id })).body.isError,
    ).toBe(true)

    // Hosted site with team visibility is readable directly by outsider
    const siteHtml = await callTool(outsiderRun.id, w.B.token, 'artifact_get', {
      artifact: site.id,
      path: 'index.html',
    })
    expect(siteHtml.body.isError).toBe(false)
    expect(siteHtml.body.text).toContain('<h1>site</h1>')

    // Granting outsider explicit view access to priv makes it readable
    await t.db.insert(artifactMembers).values({ artifactId: priv.id, userId: w.outsider.id, role: 'view' })
    const granted = await callTool(outsiderRun.id, w.B.token, 'artifact_get', {
      artifact: priv.id,
      path: 'tokens.css',
    })
    expect(granted.body.isError).toBe(false)
    expect(granted.body.text).toContain('--color-primary')

    // Even if wang is in another team, a bot in that other team cannot read team A's work
    const otherOwner = await t.seed.user({ name: '他队主', teamId: null })
    const otherTeam = await t.seed.team({ ownerId: otherOwner.id, name: '别队' })
    await t.db.insert(teamMembers).values({ teamId: otherTeam.id, userId: w.wang.id, role: 'member' })
    const otherTeamBot = await t.seed.bot({
      teamId: otherTeam.id,
      ownerId: w.wang.id,
      name: '他队Bot',
      machineId: w.A.machine.id,
    })
    const otherTeamGroup = await t.seed.group({
      teamId: otherTeam.id,
      createdBy: otherOwner.id,
      memberIds: [w.wang.id],
      botIds: [otherTeamBot.id],
      name: '他队群',
    })
    const crossTeamRun = await w.run([], {
      groupId: otherTeamGroup.id,
      botId: otherTeamBot.id,
      originUserId: w.wang.id,
    })
    expect(
      (await callTool(crossTeamRun.id, w.A.token, 'artifact_get', { artifact: site.id })).body.isError,
    ).toBe(true)
  })

  it('artifact_checkout supports cross-group works as read-only reference without leaking to other groups or allowing writes', async () => {
    const w = await artifactWorld(t)
    const a = await w.artifact({ title: '评价小程序原型', createdBy: w.wang.id })
    const r1 = await w.run([a.id], { status: 'succeeded' })
    const v1 = (await w.submit(r1.id, a.id, L1)).json() as ArtifactSubmitRes

    // Group B has the same bot (w.bot) plus wang
    const gB = await t.seed.group({ createdBy: w.wang.id, name: '开发群', botIds: [w.bot.id] })
    const liveB = await w.run([], { groupId: gB.id, originUserId: w.wang.id })

    // Cross-group checkout by /works/<id> URL
    const res = await callTool(liveB.id, w.A.token, 'artifact_checkout', {
      artifact: `https://example.com/works/${a.id}`,
    })
    expect(res.body.isError).toBe(false)
    expect(res.body.text).toContain(`目录 ${a.dir}/`)
    expect(res.body.text).toContain('只作参考')
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.id, liveB.id))

    // Running the same bot in Group A does NOT consume Group B's checkout request
    const [rowBefore] = await t.db.select().from(artifacts).where(eq(artifacts.id, a.id))
    expect(rowBefore!.checkoutBotIds).toEqual([`${gB.id}:${w.bot.id}`])

    // Next run in Group B checks it out read-only and adds dir to artifactExclude
    const { start: startB, run: runB } = await dispatch(w, { groupId: gB.id })
    expect(startB.artifacts.map((x) => x.id)).toEqual([a.id])
    expect(startB.artifactExclude).toContain(a.dir)
    const roNote = startB.prompt.context.find((c) => c.body.includes('只作参考'))
    expect(roNote?.body).toContain(a.dir)

    // Daemon can fetch manifest and blobs for the checked-out cross-group artifact
    const manifestRes = await t.app.inject({
      url: `/api/daemon/artifacts/${a.id}/versions/${v1.versionId}`,
      headers: w.auth(),
    })
    expect(manifestRes.statusCode).toBe(200)
    const blobRes = await t.app.inject({
      url: `${w.base(runB.id, a.id)}/blobs/${sha(L1['tokens.css'])}`,
      headers: w.auth(),
    })
    expect(blobRes.statusCode).toBe(200)
    expect(blobRes.body).toBe(L1['tokens.css'])

    // Daemon CANNOT submit versions, upload blobs, or overwrite thumbnails for cross-group artifact
    expect((await w.put(runB.id, a.id, 'evil')).statusCode).toBe(403)
    const submitRes = await t.app.inject({
      method: 'POST',
      url: `${w.base(runB.id, a.id)}/versions`,
      headers: w.auth(),
      payload: { parentVersionId: v1.versionId, submitKey: 'bad', files: [] },
    })
    expect(submitRes.statusCode).toBe(403)
    const thumbRes = await t.app.inject({
      method: 'PUT',
      url: `${w.base(runB.id, a.id)}/versions/${v1.versionId}/thumbnail`,
      headers: { ...w.auth(), 'content-type': 'image/png' },
      payload: Buffer.from('png'),
    })
    expect(thumbRes.statusCode).toBe(403)

    // Subsequent run in Group B no longer checks it out, but STILL keeps its dir in artifactExclude for force-sync safety
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.id, runB.id))
    const { start: nextB } = await dispatch(w, { groupId: gB.id })
    expect(nextB.artifacts).toEqual([])
    expect(nextB.artifactExclude).toContain(a.dir)
  })

  it('quoting a shared work card in another group checks it out read-only on the first turn', async () => {
    const w = await artifactWorld(t)
    const a = await w.artifact({ title: '共享原型', visibility: 'team', createdBy: w.wang.id })
    const gB = await t.seed.group({ createdBy: w.outsider.id, name: '研发群', botIds: [w.other.id] })
    const [sharedCard] = await t.db
      .insert(messages)
      .values({
        groupId: gB.id,
        kind: 'event',
        body: '分享了作品',
        meta: { card: await cardOf(t.db, a) },
      })
      .returning()
    const quote = { kind: 'message', id: sharedCard!.id, who: '共工空间', text: '分享了作品' }

    const { start } = await dispatch(w, {
      groupId: gB.id,
      botId: w.other.id,
      machineId: w.B.machine.id,
      who: w.outsider.id,
      meta: { mentions: [w.other.id], quote },
    })
    expect(start.artifacts.map((x) => x.id)).toEqual([a.id])
    expect(start.artifactExclude).toContain(a.dir)
    expect(start.prompt.context.some((c) => c.body.includes('只作参考') && c.body.includes(a.dir))).toBe(true)

    // And if the other machine fetches its manifest, it's allowed
    const r1 = await w.run([a.id], { status: 'succeeded' })
    const v1 = (await w.submit(r1.id, a.id, L1)).json() as ArtifactSubmitRes
    const mRes = await t.app.inject({
      url: `/api/daemon/artifacts/${a.id}/versions/${v1.versionId}`,
      headers: w.auth(w.B.token),
    })
    expect(mRes.statusCode).toBe(200)
    // But machine B cannot overwrite thumbnails of machine A's artifact
    const thumbRes = await t.app.inject({
      method: 'PUT',
      url: `/api/daemon/artifacts/${a.id}/versions/${v1.versionId}/thumbnail`,
      headers: { ...w.auth(w.B.token), 'content-type': 'image/png' },
      payload: Buffer.from('png'),
    })
    expect(thumbRes.statusCode).toBe(403)
  })
})
