import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ArtifactDto, ArtifactMemberDto, WorkDto } from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { groupMembers } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'
import { artifactWorld } from './support/artifacts.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-data-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

/** 设计群: wang (admin, bot owner) and li (created the work); zhang is in the team, not the group. */
async function setup() {
  const w = await artifactWorld(t)
  const zhang = await t.seed.user({ name: '张三' })
  const a = await w.artifact({ createdBy: w.li.id })
  const cookies = {
    wang: await t.seed.cookie(w.wang.id),
    li: await t.seed.cookie(w.li.id),
    zhang: await t.seed.cookie(zhang.id),
  }
  type Who = keyof typeof cookies
  const req = (
    who: Who,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => t.app.inject({ method, url, headers: { cookie: cookies[who] }, payload })
  const open = async (who: Who) => {
    const res = await req(who, 'GET', `/api/artifacts/${a.id}`)
    return res.statusCode === 200 ? (res.json() as ArtifactDto) : res.statusCode
  }
  const work = async (who: Who) =>
    ((await req(who, 'GET', '/api/works')).json() as WorkDto[]).find((x) => x.id === a.id)
  const grant = (who: Who, userId: string, role: 'view' | 'edit') =>
    req(who, 'PUT', `/api/artifacts/${a.id}/members/${userId}`, { role })
  return { ...w, zhang, a, req, open, work, grant }
}

describe('who may open and change a work', () => {
  it('lets its creator change it after leaving its group', async () => {
    const s = await setup()
    await t.db
      .delete(groupMembers)
      .where(and(eq(groupMembers.groupId, s.g.id), eq(groupMembers.userId, s.li.id)))
    expect(await s.open('li')).toMatchObject({ access: 'edit', canManage: true })
    expect((await s.work('li'))?.access).toBe('edit')
    const renamed = await s.req('li', 'PATCH', `/api/artifacts/${s.a.id}`, { title: '湖山俱乐部' })
    expect(renamed.statusCode).toBe(200)
  })

  it('lets its creator give a team member outside the group view or edit access, and take it back', async () => {
    const s = await setup()
    expect(await s.open('zhang')).toBe(404)
    expect(await s.work('zhang')).toBeUndefined()

    const viewed = await s.grant('li', s.zhang.id, 'view')
    expect(viewed.statusCode).toBe(200)
    expect(viewed.json() as ArtifactMemberDto[]).toEqual([
      { userId: s.zhang.id, name: '张三', avatar: null, role: 'view' },
    ])
    expect(await s.open('zhang')).toMatchObject({ access: 'view', canManage: false })
    expect((await s.work('zhang'))?.access).toBe('view')
    expect((await s.req('zhang', 'PATCH', `/api/artifacts/${s.a.id}`, { title: 'x' })).statusCode).toBe(403)

    expect((await s.grant('li', s.zhang.id, 'edit')).statusCode).toBe(200)
    expect(await s.open('zhang')).toMatchObject({ access: 'edit' })
    expect((await s.work('zhang'))?.access).toBe('edit')
    expect(
      (await s.req('zhang', 'PATCH', `/api/artifacts/${s.a.id}`, { title: '协作改名' })).statusCode,
    ).toBe(200)

    const listed = await s.req('zhang', 'GET', `/api/artifacts/${s.a.id}/members`)
    expect((listed.json() as ArtifactMemberDto[]).map((m) => m.role)).toEqual(['edit'])

    const removed = await s.req('li', 'DELETE', `/api/artifacts/${s.a.id}/members/${s.zhang.id}`)
    expect(removed.json()).toEqual([])
    expect(await s.open('zhang')).toBe(404)
  })

  it('gives bound group members view-only access by default until the owner designates them as editors', async () => {
    const s = await setup()
    // wang is group admin + bot owner, but li is the work owner: wang gets view-only by default.
    expect(await s.open('li')).toMatchObject({ access: 'edit', canManage: true, creatorName: '李建国' })
    expect(await s.open('wang')).toMatchObject({ access: 'view', canManage: false })
    expect(await s.work('li')).toMatchObject({ access: 'edit', canManage: true })
    expect(await s.work('wang')).toMatchObject({ access: 'view', canManage: false })
    expect((await s.req('wang', 'PATCH', `/api/artifacts/${s.a.id}`, { title: 'x' })).statusCode).toBe(403)
    expect((await s.grant('wang', s.zhang.id, 'view')).statusCode).toBe(403)

    // Owner designates wang as collaborator -> wang can edit (but still not manage).
    expect((await s.grant('li', s.wang.id, 'edit')).statusCode).toBe(200)
    expect(await s.open('wang')).toMatchObject({ access: 'edit', canManage: false })
    expect(
      (await s.req('wang', 'PATCH', `/api/artifacts/${s.a.id}`, { title: '协作者改名' })).statusCode,
    ).toBe(200)

    // Removing the grant returns wang to bound-group default: view-only.
    expect((await s.req('li', 'DELETE', `/api/artifacts/${s.a.id}/members/${s.wang.id}`)).statusCode).toBe(
      200,
    )
    expect(await s.open('wang')).toMatchObject({ access: 'view', canManage: false })
    expect((await s.req('wang', 'PATCH', `/api/artifacts/${s.a.id}`, { title: 'y' })).statusCode).toBe(403)
  })

  it('lets only its owner grant, and only to people in its team', async () => {
    const s = await setup()
    expect((await s.grant('zhang', s.zhang.id, 'edit')).statusCode).toBe(404)
    expect((await s.grant('wang', s.zhang.id, 'view')).statusCode).toBe(403)
    expect((await s.grant('li', s.zhang.id, 'view')).statusCode).toBe(200)
    expect((await s.grant('zhang', s.zhang.id, 'edit')).statusCode).toBe(403)
    const stranger = await t.seed.user({
      name: '外人',
      teamId: (await t.seed.team({ ownerId: s.wang.id })).id,
    })
    expect((await s.grant('li', stranger.id, 'view')).statusCode).toBe(404)
    expect((await s.grant('li', s.li.id, 'view')).statusCode).toBe(409)
    expect(await s.open('wang')).toMatchObject({ canManage: false })
  })

  it('lets the owner transfer ownership and keeps the previous owner as an editor', async () => {
    const s = await setup()
    expect(
      (await s.req('wang', 'PUT', `/api/artifacts/${s.a.id}/owner`, { userId: s.wang.id })).statusCode,
    ).toBe(403)
    const transferred = await s.req('li', 'PUT', `/api/artifacts/${s.a.id}/owner`, { userId: s.wang.id })
    expect(transferred.statusCode).toBe(200)
    expect(transferred.json()).toMatchObject({
      createdBy: s.wang.id,
      creatorName: '王磊',
      access: 'edit',
      canManage: false,
    })
    expect(await s.open('wang')).toMatchObject({ access: 'edit', canManage: true, createdBy: s.wang.id })
    expect(await s.open('li')).toMatchObject({ access: 'edit', canManage: false })
  })

  it('lets view-only group members reference the bound work in group chat, while blocking bot edits', async () => {
    const s = await setup()
    const run = await s.run([s.a.id], { status: 'succeeded', originUserId: s.li.id })
    await s.submit(run.id, s.a.id, {
      'gg-artifact.json': JSON.stringify({
        title: '活动报名',
        device: 'miniprogram',
        entry: 'home',
        screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
      }),
      'screens/home.html': '<p>v1</p>',
    })
    // wang is a view-only group member: can reference the bound work via # in group chat.
    const msg = await s.req('wang', 'POST', `/api/groups/${s.g.id}/messages`, {
      body: '@小王的 Claude 按这个原型写接口',
      clientId: 'ref-msg-1',
      artifactContext: { artifactId: s.a.id },
    })
    expect(msg.statusCode).toBe(200)
    // A run started by view-only wang cannot upload a new version to modify the owner's artifact.
    const viewRun = await s.run([s.a.id])
    const rejected = await s.submit(viewRun.id, s.a.id, { 'screens/home.html': '<p>hacked</p>' })
    expect(rejected.statusCode).toBe(403)
  })

  it('shows a private work to those given access', async () => {
    const s = await setup()
    await s.req('li', 'PUT', `/api/artifacts/${s.a.id}/visibility`, { visibility: 'private' })
    expect(await s.open('zhang')).toBe(404)
    await s.grant('li', s.zhang.id, 'view')
    expect(await s.open('zhang')).toMatchObject({ access: 'view' })
  })
})
