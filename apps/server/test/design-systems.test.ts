import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  type ArtifactChatDto,
  type ArtifactDto,
  type DesignSystemCatalogDto,
  type DesignSystemDto,
  type GroupDesignSystemDto,
  type MessageDto,
  PROTOCOL_VERSION,
  teamDesignSystemKey,
  type WorkStarterDto,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { artifacts, messages } from '../src/db/schema.js'
import { sha256 } from '../src/lib/crypto.js'
import { saveSysParams } from '../src/modules/admin/params.js'
import { artifactBlobs } from '../src/modules/artifacts/blobs.js'
import { findArtifact, submitVersion } from '../src/modules/artifacts/service.js'
import { BUILTIN_PLUGINS, syncBuiltinPlugins } from '../src/modules/plugins/builtin.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-ds-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const BRAND_MD = [
  '---',
  'version: alpha',
  'name: 麓湖水岸品牌',
  'description: 湖畔商业统一视觉体系',
  'colors:',
  '  primary: "#155332"',
  '  on-primary: "#FFFFFF"',
  '  background: "#F5F5F7"',
  '  surface: "#FFFFFF"',
  '  on-surface: "#111111"',
  'rounded:',
  '  sm: 8px',
  'spacing:',
  '  md: 16px',
  'typography:',
  '  body-md:',
  '    fontFamily: PingFang SC',
  '    fontSize: 14px',
  '    fontWeight: 400',
  '    lineHeight: 20px',
  '---',
  '',
  '## Overview',
  '',
  '主行动按钮使用深湖绿。',
].join('\n')

async function world() {
  const admin = await t.seed.user({ name: '姜维川' })
  const li = await t.seed.user({ name: '李建国' })
  const wang = await t.seed.user({ name: '王芳' })
  const root = await t.seed.user({ name: '根', role: 'sysadmin', teamId: null })
  await saveSysParams(t.ctx, { pluginsEnabled: true }, root.id)
  await syncBuiltinPlugins(t.ctx, BUILTIN_PLUGINS)
  const m = await t.seed.machine(admin.id, { name: 'owner-mac' })
  const gz = await t.seed.bot({
    ownerId: admin.id,
    name: '共字君',
    machineId: m.machine.id,
    triggerScope: 'all',
  })
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(
    JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      token: m.token,
      daemonVersion: '0.9.0',
      machine: { name: 'owner-mac', os: 'macos', arch: 'aarch64' },
      agents: [],
      features: ['plugins', 'artifacts'],
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return {
    admin,
    li,
    wang,
    gz,
    asAdmin: client(t, await t.seed.cookie(admin.id)),
    asLi: client(t, await t.seed.cookie(li.id)),
    asWang: client(t, await t.seed.cookie(wang.id)),
    ws,
  }
}

describe('team design systems and new prototype workflow', () => {
  it('lists built-in presets and supports team design system CRUD + legacy promotion', async () => {
    const w = await world()

    const catalog0 = await w.asLi.get<DesignSystemCatalogDto>('/api/design-systems')
    expect(catalog0.status).toBe(200)
    expect(catalog0.body.presets.map((p) => p.id)).toContain('luke-plus')
    expect(catalog0.body.presets.find((p) => p.id === 'luke-plus')?.designMd).toContain('麓客+')
    expect(catalog0.body.presets.find((p) => p.id === 'luke-plus')?.tokensCss).toContain('--color-primary')
    expect(catalog0.body.team).toEqual([])

    // Create a team design system from DESIGN.md -> auto-extracts title, description, swatches, and compiles tokensCss.
    const created = await w.asLi.post<DesignSystemDto>('/api/design-systems', { designMd: BRAND_MD })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({
      groupId: null,
      title: '麓湖水岸品牌',
      description: '湖畔商业统一视觉体系',
      swatches: ['#155332', '#FFFFFF', '#F5F5F7', '#FFFFFF', '#111111'],
      createdBy: w.li.id,
    })
    expect(created.body.tokensCss).toContain('--color-primary: #155332;')

    // Non-creator non-admin cannot edit or delete.
    expect((await w.asWang.patch(`/api/design-systems/${created.body.id}`, { title: '改名' })).status).toBe(
      403,
    )
    expect((await w.asWang.del(`/api/design-systems/${created.body.id}`)).status).toBe(403)

    // Creator can update.
    const updated = await w.asLi.patch<DesignSystemDto>(`/api/design-systems/${created.body.id}`, {
      title: '麓湖商业 2.0',
      description: '升级版视觉体系',
    })
    expect(updated.status).toBe(200)
    expect(updated.body.title).toBe('麓湖商业 2.0')
    expect(updated.body.description).toBe('升级版视觉体系')

    // Legacy group-imported design system appears in legacyGroups and can be promoted to team-wide.
    const g = await t.seed.group({ createdBy: w.li.id, name: '产品设计群', memberIds: [w.li.id, w.admin.id] })
    const legacy = await w.asLi.post<GroupDesignSystemDto>(`/api/groups/${g.id}/design-systems`, {
      url: 'https://brand.example.com',
    })
    expect(legacy.status).toBe(201)

    const catalog1 = await w.asLi.get<DesignSystemCatalogDto>('/api/design-systems')
    expect(catalog1.body.team.map((d) => d.id)).toEqual([created.body.id])
    expect(catalog1.body.legacyGroups.map((d) => d.id)).toEqual([legacy.body.id])

    const promoted = await w.asLi.post<DesignSystemDto>(`/api/design-systems/${legacy.body.id}/promote`, {})
    expect(promoted.status).toBe(200)
    expect(promoted.body.groupId).toBeNull()

    const catalog2 = await w.asWang.get<DesignSystemCatalogDto>('/api/design-systems')
    expect(catalog2.body.team.map((d) => d.id)).toContain(legacy.body.id)
    expect(catalog2.body.legacyGroups).toEqual([])

    // Team admin can delete another member's team design system.
    expect((await w.asAdmin.del(`/api/design-systems/${created.body.id}`)).status).toBe(204)
    w.ws.close()
  })

  it('exposes built-in design systems on starters, creates works with chosen design system, and lets empty works switch design systems', async () => {
    const w = await world()

    const starters = (await w.asLi.get<WorkStarterDto[]>('/api/works/starters')).body
    const proto = starters.find((s) => s.type === 'prototype')
    expect(proto?.designSystems?.map((d) => d.id)).toEqual([
      'luke-plus',
      'warm-paper',
      'geometric',
      'glacier',
      'neon-night',
    ])

    // Create standalone prototype directly with a built-in preset.
    const created = await w.asLi.post<{ artifactId: string }>('/api/works', {
      botId: w.gz.id,
      type: 'prototype',
      designSystemId: 'luke-plus',
    })
    expect(created.status).toBe(200)
    const [a] = await t.db.select().from(artifacts).where(eq(artifacts.id, created.body.artifactId))
    expect(a?.designSystemId).toBe('luke-plus')
    const chat = await w.asLi.post<ArtifactChatDto>(`/api/artifacts/${a!.id}/chat`)
    const [root1] = await t.db.select().from(messages).where(eq(messages.id, chat.body.rootId))
    expect(root1?.body).toContain('design-systems/luke-plus/DESIGN.md')

    // Create a team design system and switch the empty prototype to use it via PUT /api/artifacts/:id/design-system.
    const teamDs = (await w.asLi.post<DesignSystemDto>('/api/design-systems', { designMd: BRAND_MD })).body
    const switched = await w.asLi.put<ArtifactDto>(`/api/artifacts/${a!.id}/design-system`, {
      designSystemId: teamDesignSystemKey(teamDs.id),
    })
    expect(switched.status).toBe(200)
    expect(switched.body.designSystemId).toBe(teamDesignSystemKey(teamDs.id))
    const [root2] = await t.db.select().from(messages).where(eq(messages.id, chat.body.rootId))
    expect(root2?.body).toContain('麓湖水岸品牌')
    expect(root2?.body).toContain('主行动按钮使用深湖绿')

    // Reject unknown design systems.
    expect(
      (await w.asLi.put(`/api/artifacts/${a!.id}/design-system`, { designSystemId: 'no-such-ds' })).status,
    ).toBe(400)
    w.ws.close()
  })

  it('applies a team design system to a standalone prototype via direct edits and apply-design-system command', async () => {
    const w = await world()
    const teamDs = (await w.asLi.post<DesignSystemDto>('/api/design-systems', { designMd: BRAND_MD })).body
    const created = await w.asLi.post<{ artifactId: string }>('/api/works', {
      botId: w.gz.id,
      type: 'prototype',
      designSystemId: teamDesignSystemKey(teamDs.id),
    })
    expect(created.status).toBe(200)

    const a = (await findArtifact(t.db, created.body.artifactId))!
    const write = async (path: string, content: string) => {
      const buf = Buffer.from(content)
      const hash = sha256(buf)
      await artifactBlobs.write(a.groupId, hash, Readable.from([buf]), false)
      return { path, hash, size: buf.length }
    }
    const v1 = await submitVersion(t.ctx, a, {
      parent: null,
      submitKey: 'v1',
      files: [
        await write(
          'gg-artifact.json',
          JSON.stringify({
            title: '测试',
            device: 'mobile',
            entry: 'home',
            screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
          }),
        ),
        await write('screens/home.html', '<div>Hello</div>'),
        await write('tokens.css', ':root { --color-primary: #000000; }\n'),
      ],
      source: 'run',
      runId: null,
      userId: null,
    })

    // Direct edit applies team design system DESIGN.md + compiled tokens.css.
    const edited = await w.asLi.post<ArtifactDto>(`/api/artifacts/${a.id}/edits`, {
      baseVersionId: v1.version.id,
      ops: [{ kind: 'design-system', id: teamDesignSystemKey(teamDs.id) }],
    })
    expect(edited.status).toBe(200)
    expect(edited.body.designSystemId).toBe(teamDesignSystemKey(teamDs.id))
    const cssRes = await t.app.inject({
      method: 'GET',
      url: `/api/artifacts/${a.id}/files/tokens.css`,
      headers: { cookie: await t.seed.cookie(w.li.id) },
    })
    expect(cssRes.statusCode).toBe(200)
    expect(cssRes.body).toContain('--color-primary: #155332;')

    // apply-design-system command also resolves team design system on a standalone work.
    const cmd = await w.asLi.post<MessageDto>(`/api/artifacts/${a.id}/commands`, {
      command: 'apply-design-system',
      botId: w.gz.id,
      designSystemId: teamDesignSystemKey(teamDs.id),
    })
    expect(cmd.status).toBe(200)
    expect(cmd.body.body).toContain('麓湖水岸品牌')
    w.ws.close()
  })

  it('localizes default My design title and Zod URL error in English', async () => {
    const w = await world()
    const cookie = await t.seed.cookie(w.li.id)
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/design-systems',
      headers: { cookie, 'accept-language': 'en' },
      payload: { tokensCss: ':root { --color-primary: #155332; }' },
    })
    expect(created.statusCode).toBe(201)
    expect((created.json() as DesignSystemDto).title).toBe('My design')

    const badUrl = await t.app.inject({
      method: 'POST',
      url: '/api/design-systems',
      headers: { cookie, 'accept-language': 'en' },
      payload: { url: 'not-a-valid-url' },
    })
    expect(badUrl.statusCode).toBe(400)
    expect((badUrl.json() as { message?: string }).message).toBe('Enter a valid reference website URL')
    w.ws.close()
  })
})
