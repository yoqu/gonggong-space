import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ArtifactCard,
  type ArtifactSubmitRes,
  AUTO_DESIGN_SYSTEM,
  type CreationRes,
  type GroupDesignSystemDto,
  type GroupPluginDto,
  groupDesignSystemKey,
  type MessageDto,
  PROTOCOL_VERSION,
  type RunStart,
  type ServerToDaemon,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { artifacts, artifactVersions, bots, messages, plugins, runs } from '../src/db/schema.js'
import { saveSysParams } from '../src/modules/admin/params.js'
import { BUILTIN_PLUGINS, syncBuiltinPlugins } from '../src/modules/plugins/builtin.js'
import { schedule } from '../src/modules/runs/scheduler.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { artifactWorld, L1 } from './support/artifacts.js'
import { client } from './support/http.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-data-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

describe('RunStart.artifacts', () => {
  async function dispatch(
    w: Awaited<ReturnType<typeof artifactWorld>>,
    meta: object,
    features = ['artifacts'],
    who = w.wang.id,
  ) {
    const sent: ServerToDaemon[] = []
    vi.spyOn(t.ctx.hub, 'isOnline').mockImplementation((id) => id === w.A.machine.id)
    vi.spyOn(t.ctx.hub, 'features').mockReturnValue(features)
    vi.spyOn(t.ctx.hub, 'send').mockImplementation((id, m) => {
      if (id !== w.A.machine.id) return false
      sent.push(m)
      return true
    })
    const [m] = await t.db
      .insert(messages)
      .values({ groupId: w.g.id, kind: 'user', authorUserId: who, body: '@小王的 Claude 改一下', meta })
      .returning()
    const [run] = await t.db
      .insert(runs)
      .values({
        groupId: w.g.id,
        botId: w.bot.id,
        triggerMessageId: m!.id,
        triggerUserId: who,
        originUserId: who,
        status: 'queued',
      })
      .returning()
    await schedule(t.ctx, w.bot.id)
    const start = sent.find((x): x is RunStart => x.t === 'run.start')!
    const [row] = await t.db.select().from(runs).where(eq(runs.id, run!.id))
    return { start, run: row! }
  }

  it("sends the trigger's artifacts first, then the bot's own up to 20, and every directory to exclude", async () => {
    const w = await artifactWorld(t)
    const old = new Date('2026-01-01T00:00:00Z')
    const own = []
    for (let i = 0; i < 21; i++)
      own.push(await w.artifact({ updatedAt: new Date(old.getTime() + (i + 1) * 60_000) }))
    const target = await w.artifact({ botId: null, updatedAt: old })
    const others = await w.artifact({ botId: w.other.id })
    const archived = await w.artifact({ archivedAt: new Date(), updatedAt: new Date() })

    const { start, run } = await dispatch(w, { mentions: [w.bot.id], artifactRefs: [target.id] })
    expect(start.artifacts).toHaveLength(20)
    expect(start.artifacts[0]).toEqual({
      id: target.id,
      dir: target.dir,
      headVersionId: null,
      digest: null,
      plugin: null,
      kind: 'prototype',
    })
    // The 19 most recently updated of the bot's own.
    expect(start.artifacts.slice(1).map((a) => a.id)).toEqual(
      own
        .slice(-19)
        .reverse()
        .map((a) => a.id),
    )
    expect(start.artifactExclude.sort()).toEqual([...own, target, others, archived].map((a) => a.dir).sort())
    expect(run.artifacts).toEqual(start.artifacts.map((a) => a.id))
  })

  it("counts artifacts the bot's runs changed and the artifact card a message quotes", async () => {
    const w = await artifactWorld(t)
    const changed = await w.artifact({ botId: null })
    const quoted = await w.artifact({ botId: null })
    const untouched = await w.artifact({ botId: null })
    const prev = await w.run([changed.id], { status: 'succeeded' })
    const v1 = (await w.submit(prev.id, changed.id, L1)).json() as ArtifactSubmitRes
    const [card] = await t.db
      .insert(messages)
      .values({
        groupId: w.g.id,
        kind: 'event',
        body: '产物',
        meta: { card: { type: 'artifact', artifactId: quoted.id } },
      })
      .returning()
    const quote = { kind: 'message', id: card!.id, who: '共工空间', text: '产物' }

    const { start } = await dispatch(w, { mentions: [w.bot.id], quote })
    expect(start.artifacts.map((a) => a.id)).toEqual([quoted.id, changed.id])
    const [head] = await t.db.select().from(artifactVersions).where(eq(artifactVersions.id, v1.versionId))
    expect(start.artifacts[1]).toMatchObject({ headVersionId: v1.versionId, digest: head!.digest })
    expect(start.artifacts.map((a) => a.id)).not.toContain(untouched.id)
  })

  it("tells the agent the checked-out heads' design issues", async () => {
    const w = await artifactWorld(t)
    const a = await w.artifact()
    const prev = await w.run([a.id], { status: 'succeeded' })
    await w.submit(prev.id, a.id, { ...L1, 'screens/home.html': '<p style="color:#f00">x</p>' })
    const { start } = await dispatch(w, { mentions: [w.bot.id] })
    const note = start.prompt.context.find((c) => c.body.includes('规范问题'))
    expect(note?.body).toContain(`${a.dir}/screens/home.html（v1）[hardcoded-color]`)
  })

  it('appends the canvas selection a message was sent with to the prompt', async () => {
    const w = await artifactWorld(t)
    const { start } = await dispatch(w, { mentions: [w.bot.id], artifactNote: '[画布上下文] 选中 h1' })
    expect(start.prompt.text).toBe('@小王的 Claude 改一下\n\n[画布上下文] 选中 h1')
  })

  it('checks out first, on its next run, an artifact the bot asked for with artifact_checkout', async () => {
    const w = await artifactWorld(t)
    const wanted = await w.artifact({ botId: null, title: '会员卡' })
    await w.artifact({ botId: null, title: '重名' })
    await w.artifact({ botId: null, title: '重名' })
    const own = await w.artifact()
    const live = await w.run([own.id])
    const call = async (artifact: string) =>
      (
        await t.app.inject({
          method: 'POST',
          url: `/api/daemon/runs/${live.id}/tools/artifact_checkout`,
          headers: w.auth(),
          payload: { arguments: { artifact } },
        })
      ).json() as { text: string; isError: boolean }
    expect(await call('没有这个')).toMatchObject({ isError: true })
    expect((await call('重名')).text).toContain('请用 id 指定')
    expect((await call(own.id)).text).toContain('本轮已经检出')
    const res = await call('会员卡')
    expect(res).toMatchObject({ isError: false })
    expect(res.text).toContain(`目录 ${wanted.dir}/`)
    expect(res.text).toContain('下一轮开跑前会检出')
    await call(wanted.id)
    expect(
      (await t.db.select().from(artifacts).where(eq(artifacts.id, wanted.id)))[0]!.checkoutBotIds,
    ).toEqual([w.bot.id])
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.id, live.id))

    const { start } = await dispatch(w, { mentions: [w.bot.id] })
    expect(start.artifacts.map((a) => a.id)).toEqual([wanted.id, own.id])
    expect(
      (await t.db.select().from(artifacts).where(eq(artifacts.id, wanted.id)))[0]!.checkoutBotIds,
    ).toEqual([])
    // Asked once: the run after that leaves it out again.
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.botId, w.bot.id))
    const again = await dispatch(w, { mentions: [w.bot.id] })
    expect(again.start.artifacts.map((a) => a.id)).toEqual([own.id])
  })

  it('artifact_checkout skips deleted and site artifacts, which a run never checks out', async () => {
    const w = await artifactWorld(t)
    const deleted = await w.artifact({ botId: null, title: '已删除', archivedAt: new Date() })
    const site = await w.artifact({ botId: null, title: '官网', siteDir: 'sites/web' })
    await w.artifact({ botId: null, title: '同名', archivedAt: new Date() })
    await w.artifact({ botId: null, title: '同名', siteDir: 'sites/web2' })
    const kept = await w.artifact({ botId: null, title: '同名' })
    const live = await w.run([])
    const call = async (artifact: string) =>
      (
        await t.app.inject({
          method: 'POST',
          url: `/api/daemon/runs/${live.id}/tools/artifact_checkout`,
          headers: w.auth(),
          payload: { arguments: { artifact } },
        })
      ).json() as { text: string; isError: boolean }
    for (const key of ['已删除', deleted.id])
      expect(await call(key)).toMatchObject({
        isError: true,
        text: `找不到可检出的产物「${key}」（本群及发起人有权限查看的作品中均无此产物）`,
      })
    for (const key of ['官网', site.id])
      expect(await call(key)).toMatchObject({ isError: true, text: expect.stringContaining('托管站点') })
    const res = await call('同名')
    expect(res).toMatchObject({ isError: false })
    expect(res.text).toContain(`目录 ${kept.dir}/`)
  })

  it("never checks out a private artifact hidden from the run's origin user", async () => {
    const w = await artifactWorld(t)
    const hidden = await w.artifact({
      botId: null,
      title: '私密稿',
      visibility: 'private',
      createdBy: w.wang.id,
    })
    const own = await w.artifact({ title: '私有自建', visibility: 'private', createdBy: w.wang.id })
    const live = await w.run([])
    await t.db.update(runs).set({ originUserId: w.li.id, triggerUserId: w.li.id }).where(eq(runs.id, live.id))
    const call = async (artifact: string) =>
      (
        await t.app.inject({
          method: 'POST',
          url: `/api/daemon/runs/${live.id}/tools/artifact_checkout`,
          headers: w.auth(),
          payload: { arguments: { artifact } },
        })
      ).json() as { text: string; isError: boolean }
    expect(await call('私密稿')).toMatchObject({
      isError: true,
      text: '找不到可检出的产物「私密稿」（本群及发起人有权限查看的作品中均无此产物）',
    })
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.id, live.id))

    const { start } = await dispatch(
      w,
      { mentions: [w.bot.id], artifactRefs: [hidden.id] },
      ['artifacts'],
      w.li.id,
    )
    expect(start.artifacts.map((a) => a.id)).not.toContain(hidden.id)
    expect(start.artifacts.map((a) => a.id)).not.toContain(own.id)
  })

  it('hides artifact_checkout from a daemon without the artifacts feature', async () => {
    const w = await artifactWorld(t)
    expect((await dispatch(w, { mentions: [w.bot.id] }, ['plugins'])).start.hiddenTools).toContain(
      'artifact_checkout',
    )
    await t.db.update(runs).set({ status: 'succeeded' }).where(eq(runs.botId, w.bot.id))
    expect((await dispatch(w, { mentions: [w.bot.id] })).start.hiddenTools).not.toContain('artifact_checkout')
  })

  it('sends none to a daemon without the artifacts feature', async () => {
    const w = await artifactWorld(t)
    const a = await w.artifact()
    const { start, run } = await dispatch(w, { mentions: [w.bot.id], artifactRefs: [a.id] }, ['plugins'])
    expect(start.artifacts).toEqual([])
    expect(start.artifactExclude).toEqual([])
    expect(run.artifacts).toEqual([])
  })
})

describe('creations', () => {
  async function creationWorld(features: string[]) {
    const w = await artifactWorld(t)
    const root = await t.seed.user({ name: '根', role: 'sysadmin', teamId: null })
    await saveSysParams(t.ctx, { pluginsEnabled: true }, root.id)
    await syncBuiltinPlugins(t.ctx, BUILTIN_PLUGINS)
    const [p] = await t.db.select().from(plugins).where(eq(plugins.name, 'web-prototype'))
    const wang = client(t, await t.seed.cookie(w.wang.id))
    expect((await wang.put(`/api/groups/${w.g.id}/plugins/${p!.id}`, { enabled: true })).status).toBe(200)
    const ws = t.ws('/ws/daemon')
    const box = inbox(ws)
    await box.opened
    ws.send(
      JSON.stringify({
        t: 'hello',
        protocol: PROTOCOL_VERSION,
        token: w.A.token,
        daemonVersion: '0.9.0',
        machine: { name: 'wang-mac', os: 'macos', arch: 'aarch64' },
        agents: [],
        features,
      }),
    )
    expect(await box.next()).toMatchObject({ t: 'welcome' })
    const next = async () => {
      for (;;) {
        const m = await box.next<ServerToDaemon>()
        if (m.t === 'run.start') return m
      }
    }
    const req = {
      pluginId: p!.id,
      templateId: 'app-screens',
      designSystemId: 'luke-plus',
      inputs: { prompt: '麓客活动报名：会员报名周末湖畔活动' },
      directions: false,
      botId: w.bot.id,
    }
    return { ...w, wang, ws, next, req }
  }

  it('makes the artifact up front, posts its card and updates it as versions arrive', async () => {
    const w = await creationWorld(['plugins', 'artifacts'])
    const res = await w.wang.post<MessageDto>(`/api/groups/${w.g.id}/creations`, w.req)
    expect(res.status).toBe(200)
    const [a] = await t.db.select().from(artifacts)
    expect(a).toMatchObject({
      groupId: w.g.id,
      title: '麓客活动报名',
      botId: w.bot.id,
      designSystemId: 'luke-plus',
      kind: 'prototype',
      editorVersion: null,
    })
    expect(a!.dir).toMatch(/^design\/app-screens-[a-z0-9]{4}$/)
    expect(a!.pluginVersionId).not.toBeNull()
    for (const s of [
      `${a!.dir}/`,
      'gg-artifact.json',
      '每屏写 prompt：一段设计说明',
      'screens/<id>.html',
      '不需要 preview_static',
      'DESIGN.md 和 tokens.css（从所选设计系统原样复制到产物根目录；参数给了 DESIGN.md、参考网站或参考仓库时按 SKILL.md 生成）',
      'index.html 和 _gg/ 由平台托管提供，不要复制',
    ])
      expect(res.body.body).toContain(s)
    expect(res.body.body).not.toContain('design/<slug>/index.html')

    const [card] = await t.db.select().from(messages).where(eq(messages.id, a!.messageId!))
    expect(card).toMatchObject({ kind: 'event', body: '产物「麓客活动报名」' })
    expect((card!.meta as { card: ArtifactCard }).card).toEqual({
      type: 'artifact',
      artifactId: a!.id,
      title: '麓客活动报名',
      versionN: null,
      status: 'generating',
      thumbnailUrl: null,
      issueCount: 0,
      visibility: 'group',
      createdBy: a!.createdBy,
    })

    const start = (await w.next()) as RunStart
    expect(start.artifacts).toEqual([
      {
        id: a!.id,
        dir: a!.dir,
        headVersionId: null,
        digest: null,
        plugin: 'web-prototype',
        kind: 'prototype',
      },
    ])
    const v1 = (await w.submit(start.runId, a!.id, L1)).json() as ArtifactSubmitRes
    expect(v1).toMatchObject({ n: 1, head: true })
    const [updated] = await t.db.select().from(messages).where(eq(messages.id, card!.id))
    expect((updated!.meta as { card: ArtifactCard }).card).toMatchObject({
      versionN: 1,
      status: 'ready',
      issueCount: 0,
    })
    w.ws.close()
  })

  it('creates in a private chat with the bot without turning the plugin on, privately, naming the work', async () => {
    const w = await creationWorld(['plugins', 'artifacts'])
    const dm = await t.seed.group({
      createdBy: w.g.createdBy,
      kind: 'dm',
      name: '小王的 Claude',
      botIds: [w.bot.id],
    })
    const listed = await w.wang.get<GroupPluginDto[]>(`/api/groups/${dm.id}/plugins`)
    expect(listed.body.find((p) => p.id === w.req.pluginId)?.enabledInGroup).toBe(true)
    const res = await w.wang.post<CreationRes>(`/api/groups/${dm.id}/creations`, w.req)
    expect(res.status).toBe(200)
    const [a] = await t.db.select().from(artifacts).where(eq(artifacts.groupId, dm.id))
    expect(a).toMatchObject({ visibility: 'private', createdBy: w.g.createdBy, botId: w.bot.id })
    expect(res.body.artifactId).toBe(a!.id)
    expect((await w.next()).artifacts.map((x) => x.id)).toEqual([a!.id])
  })

  it('lets a bot on any agent create, naming the skill as that agent finds it', async () => {
    const w = await creationWorld(['plugins', 'artifacts', 'gemini'])
    await t.db.update(bots).set({ agentKind: 'gemini' }).where(eq(bots.id, w.bot.id))
    const res = await w.wang.post<MessageDto>(`/api/groups/${w.g.id}/creations`, w.req)
    expect(res.status).toBe(200)
    expect(res.body.body).toContain(
      'Skill：Claude、CodeBuddy 用 web-prototype:web-prototype；其他 Agent 用 web-prototype（目录 .agents/skills/web-prototype-web-prototype）。',
    )
    const start = (await w.next()) as RunStart
    expect(start.plugins.map((p) => p.name)).toEqual(['web-prototype'])
    expect(start.artifacts).toHaveLength(1)
    w.ws.close()
  })

  it('passes the request, the device and an imported or automatic design system to the agent', async () => {
    const w = await creationWorld(['plugins', 'artifacts'])
    const url = `/api/groups/${w.g.id}/creations`
    const md = '---\nname: 自带\ncolors:\n  primary: "#123456"\n---\n\n## Overview\n\n自带的设计系统'
    const ds = await w.wang.post<GroupDesignSystemDto>(`/api/groups/${w.g.id}/design-systems`, {
      designMd: md,
    })
    const res = await w.wang.post<MessageDto>(url, {
      ...w.req,
      designSystemId: groupDesignSystemKey(ds.body.id),
      inputs: { prompt: '麓客活动报名', device: '桌面 Web' },
    })
    expect(res.status).toBe(200)
    for (const s of [
      '- 需求：麓客活动报名',
      '- 设备：桌面 Web',
      '本群导入的设计系统「自带」',
      '自带的设计系统',
    ])
      expect(res.body.body).toContain(s)
    expect(res.body.body).not.toContain('先读取 skill 目录下的')
    const auto = await w.wang.post<MessageDto>(url, { ...w.req, designSystemId: AUTO_DESIGN_SYSTEM })
    expect(auto.body.body).toContain('design-systems/neon-night/ 霓虹夜')
    const rows = await t.db.select().from(artifacts)
    expect(rows.map((a) => a.designSystemId).sort()).toEqual([`group:${ds.body.id}`, null].sort())
    const plain = await w.wang.post<MessageDto>(url, w.req)
    expect(plain.body.body).toContain('设计系统：麓客+（luke-plus），先读取 skill 目录下的')
    const bad = await w.wang.post(url, { ...w.req, inputs: { prompt: 'x', device: '手表' } })
    expect(bad.status).toBe(400)
    w.ws.close()
  })

  it('keeps the old instructions for a daemon without the artifacts feature', async () => {
    const w = await creationWorld(['plugins'])
    const res = await w.wang.post<MessageDto>(`/api/groups/${w.g.id}/creations`, w.req)
    expect(res.status).toBe(200)
    for (const s of [
      'preview_static',
      'DESIGN.md 和 tokens.css（从所选设计系统原样复制到产物根目录；参数给了 DESIGN.md、参考网站或参考仓库时按 SKILL.md 生成）',
      'kit/index.html 复制为 index.html',
    ])
      expect(res.body.body).toContain(s)
    expect(res.body.body).not.toContain('design/<slug>/index.html')
    expect(await t.db.select().from(artifacts)).toEqual([])
    const start = (await w.next()) as RunStart
    expect(start.artifacts).toEqual([])
    w.ws.close()
  })
})
