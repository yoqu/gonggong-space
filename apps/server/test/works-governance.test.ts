import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type AdminWorkMemberDto,
  ALL_WORK_TYPES,
  type ArtifactDto,
  type ArtifactShareDto,
  type MeDto,
  type TrashWorkDto,
  type WorkDto,
  type WorkViewerDto,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { artifacts, users } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'
import { artifactWorld } from './support/artifacts.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-data-'))
})
beforeEach(async () => {
  t = await createTestApp()
  t.ctx.config.preview = { domain: 'preview.test', ports: [0, 0], publicUrl: null }
})
afterEach(() => t.close())

async function setup() {
  const w = await artifactWorld(t)
  const sysadmin = await t.seed.user({ name: '周管理员', role: 'sysadmin' })
  const workAdmin = await t.seed.user({ name: '陈超管' })
  const reader = await t.seed.user({ name: '赵阅读' })
  await t.db.update(users).set({ avatar: 'avatars/admin.png' }).where(eq(users.id, workAdmin.id))
  await t.db.update(users).set({ avatar: 'avatars/li.png' }).where(eq(users.id, w.li.id))

  const proto = await w.artifact({
    title: '产品原型 A',
    kind: 'prototype',
    createdBy: w.li.id,
    visibility: 'private',
  })
  const deck = await w.artifact({
    title: '季度汇报 PPT',
    kind: 'slides',
    createdBy: w.li.id,
    visibility: 'group',
  })

  const cookies = {
    sysadmin: await t.seed.cookie(sysadmin.id),
    workAdmin: await t.seed.cookie(workAdmin.id),
    wang: await t.seed.cookie(w.wang.id),
    li: await t.seed.cookie(w.li.id),
    reader: await t.seed.cookie(reader.id),
  }
  type Who = keyof typeof cookies
  const req = (
    who: Who,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => t.app.inject({ method, url, headers: { cookie: cookies[who] }, payload })

  return { ...w, sysadmin, workAdmin, reader, proto, deck, req }
}

describe('work governance: member doc roles, allowed types, recycle bin, and creator avatars', () => {
  it('lets only sysadmin manage member doc roles and allowed work types, with collaborator + all types as default', async () => {
    const s = await setup()
    expect((await s.req('workAdmin', 'GET', '/api/admin/work-members')).statusCode).toBe(403)
    expect(
      (
        await s.req('workAdmin', 'PUT', `/api/admin/work-members/${s.workAdmin.id}`, {
          role: 'admin',
          allowedTypes: [...ALL_WORK_TYPES],
        })
      ).statusCode,
    ).toBe(403)

    const initial = await s.req('sysadmin', 'GET', '/api/admin/work-members')
    expect(initial.statusCode).toBe(200)
    const rows = initial.json() as AdminWorkMemberDto[]
    const adminRow = rows.find((r) => r.userId === s.workAdmin.id)
    expect(adminRow).toMatchObject({
      name: '陈超管',
      docRole: 'collaborator',
      allowedTypes: [...ALL_WORK_TYPES],
      avatar: '/api/avatars/admin.png',
    })

    const promoted = await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.workAdmin.id}`, {
      role: 'admin',
      allowedTypes: ['prototype', 'slides'],
    })
    expect(promoted.statusCode).toBe(200)
    expect(promoted.json() as AdminWorkMemberDto).toMatchObject({
      userId: s.workAdmin.id,
      docRole: 'admin',
      allowedTypes: ['prototype', 'slides'],
      updatedByName: '周管理员',
    })

    const me = (await s.req('workAdmin', 'GET', '/api/me')).json() as MeDto
    expect(me.workPermission).toEqual({ role: 'admin', allowedTypes: ['prototype', 'slides'] })

    // Setting reader clears allowedTypes automatically.
    const downgraded = await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.reader.id}`, {
      role: 'reader',
      allowedTypes: ['prototype'],
    })
    expect(downgraded.statusCode).toBe(200)
    expect(downgraded.json() as AdminWorkMemberDto).toMatchObject({
      docRole: 'reader',
      allowedTypes: [],
    })
  })

  it('grants assigned work admin full access only for their allowed types, separated from sysadmin', async () => {
    const s = await setup()
    // Sysadmin alone (not assigned as work admin) cannot bypass private work ownership.
    expect((await s.req('sysadmin', 'GET', `/api/artifacts/${s.proto.id}`)).statusCode).toBe(404)

    // Assign workAdmin to prototype only.
    await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.workAdmin.id}`, {
      role: 'admin',
      allowedTypes: ['prototype'],
    })

    // Can open, edit, rename, and transfer private prototype even outside its group.
    const opened = await s.req('workAdmin', 'GET', `/api/artifacts/${s.proto.id}`)
    expect(opened.statusCode).toBe(200)
    expect(opened.json() as ArtifactDto).toMatchObject({ access: 'edit', canManage: true })
    expect(
      (await s.req('workAdmin', 'PATCH', `/api/artifacts/${s.proto.id}`, { title: '原型 A（超管改）' }))
        .statusCode,
    ).toBe(200)

    // Cannot manage slides (outside allowedTypes).
    expect((await s.req('workAdmin', 'GET', `/api/artifacts/${s.deck.id}`)).statusCode).toBe(404)

    // Lists creatorAvatar in /api/works.
    const works = (await s.req('workAdmin', 'GET', '/api/works')).json() as WorkDto[]
    expect(works.find((x) => x.id === s.proto.id)).toMatchObject({
      creatorName: '李建国',
      creatorAvatar: '/api/avatars/li.png',
      access: 'edit',
      canManage: true,
    })

    // Force transfer without keeping previous owner as collaborator.
    const transferred = await s.req('workAdmin', 'PUT', `/api/artifacts/${s.proto.id}/owner`, {
      userId: s.wang.id,
      keepCollaborator: false,
    })
    expect(transferred.statusCode).toBe(200)
    expect(transferred.json() as ArtifactDto).toMatchObject({ createdBy: s.wang.id })
    // Previous owner li is no longer owner or collaborator (private work -> 403).
    expect((await s.req('li', 'GET', `/api/artifacts/${s.proto.id}`)).statusCode).toBe(403)
  })

  it('enforces reader role and collaborator allowedTypes on editing', async () => {
    const s = await setup()
    // Owner grants wang edit access on both works.
    await s.req('li', 'PUT', `/api/artifacts/${s.proto.id}/members/${s.wang.id}`, { role: 'edit' })
    await s.req('li', 'PUT', `/api/artifacts/${s.deck.id}/members/${s.wang.id}`, { role: 'edit' })

    // Restrict wang to prototype only -> can edit prototype, read-only on slides.
    await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.wang.id}`, {
      role: 'collaborator',
      allowedTypes: ['prototype'],
    })
    expect((await s.req('wang', 'PATCH', `/api/artifacts/${s.proto.id}`, { title: '可改' })).statusCode).toBe(
      200,
    )
    expect((await s.req('wang', 'GET', `/api/artifacts/${s.deck.id}`)).json()).toMatchObject({
      access: 'view',
    })
    expect(
      (await s.req('wang', 'PATCH', `/api/artifacts/${s.deck.id}`, { title: '不可改' })).statusCode,
    ).toBe(403)

    // Downgrade wang to reader -> cannot edit prototype either.
    await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.wang.id}`, { role: 'reader' })
    expect((await s.req('wang', 'GET', `/api/artifacts/${s.proto.id}`)).json()).toMatchObject({
      access: 'view',
    })
    expect((await s.req('wang', 'PATCH', `/api/artifacts/${s.proto.id}`, { title: '禁止' })).statusCode).toBe(
      403,
    )
  })

  it('restricts deletion to owner/work admin, revokes public share, and exposes recycle bin only to work admin', async () => {
    const s = await setup()
    await s.req('sysadmin', 'PUT', `/api/admin/work-members/${s.workAdmin.id}`, {
      role: 'admin',
      allowedTypes: [...ALL_WORK_TYPES],
    })
    // Give wang collaborator edit access on proto; wang must NOT be able to archive it.
    await s.req('li', 'PUT', `/api/artifacts/${s.proto.id}/members/${s.wang.id}`, { role: 'edit' })
    expect((await s.req('wang', 'POST', `/api/artifacts/${s.proto.id}/archive`)).statusCode).toBe(403)

    // Turn on public share link before archiving.
    const shared = await s.req('li', 'POST', `/api/artifacts/${s.proto.id}/share`, { enabled: true })
    expect(shared.statusCode).toBe(200)
    expect((shared.json() as ArtifactShareDto).enabled).toBe(true)

    // Owner archives proto -> share link revoked, enters recycle bin.
    const archived = await s.req('li', 'POST', `/api/artifacts/${s.proto.id}/archive`)
    expect(archived.statusCode).toBe(200)
    const shareAfter = (
      await s.req('li', 'GET', `/api/artifacts/${s.proto.id}/share`)
    ).json() as ArtifactShareDto
    expect(shareAfter.enabled).toBe(false)

    // Non-admin (even owner and sysadmin) cannot access recycle bin, unarchive, or permanently delete.
    expect((await s.req('li', 'GET', '/api/works/trash')).statusCode).toBe(403)
    expect((await s.req('sysadmin', 'GET', '/api/works/trash')).statusCode).toBe(403)
    expect((await s.req('li', 'POST', `/api/artifacts/${s.proto.id}/unarchive`)).statusCode).toBe(403)
    expect((await s.req('li', 'DELETE', `/api/artifacts/${s.proto.id}`)).statusCode).toBe(403)

    // Work admin sees it in trash with deleter info, can restore it, and can delete permanently once archived again.
    const trashRes = await s.req('workAdmin', 'GET', '/api/works/trash')
    expect(trashRes.statusCode).toBe(200)
    const trash = trashRes.json() as TrashWorkDto[]
    expect(trash).toHaveLength(1)
    expect(trash[0]).toMatchObject({
      id: s.proto.id,
      creatorName: '李建国',
      creatorAvatar: '/api/avatars/li.png',
      archivedBy: s.li.id,
      archivedByName: '李建国',
    })

    // Cannot permanently delete a live work before archiving it.
    expect((await s.req('workAdmin', 'DELETE', `/api/artifacts/${s.deck.id}`)).statusCode).toBe(409)

    // Unarchive restores to /api/works.
    const restored = await s.req('workAdmin', 'POST', `/api/artifacts/${s.proto.id}/unarchive`)
    expect(restored.statusCode).toBe(200)
    expect((restored.json() as ArtifactDto).archivedAt).toBeNull()
    expect(((await s.req('li', 'GET', '/api/works')).json() as WorkDto[]).map((x) => x.id)).toContain(
      s.proto.id,
    )

    // Archive again as work admin and permanently delete.
    expect((await s.req('workAdmin', 'POST', `/api/artifacts/${s.proto.id}/archive`)).statusCode).toBe(200)
    expect((await s.req('workAdmin', 'DELETE', `/api/artifacts/${s.proto.id}`)).statusCode).toBe(204)
    const [gone] = await t.db.select().from(artifacts).where(eq(artifacts.id, s.proto.id))
    expect(gone).toBeUndefined()
  })

  it('returns viewer avatar previews (max 3) and total count on /api/works, plus full list on /api/artifacts/:id/viewers', async () => {
    const s = await setup()
    // Initially proto is private with no grants -> 0 other viewers.
    const works0 = (await s.req('li', 'GET', '/api/works')).json() as WorkDto[]
    expect(works0.find((x) => x.id === s.proto.id)).toMatchObject({ viewerCount: 0, viewers: [] })
    // deck is group-visible (design group has wang & li -> 1 other viewer: wang).
    expect(works0.find((x) => x.id === s.deck.id)).toMatchObject({
      viewerCount: 1,
      viewers: [{ userId: s.wang.id, name: '王磊' }],
    })

    // Share private proto with workAdmin (edit) and reader (view).
    await s.req('li', 'PUT', `/api/artifacts/${s.proto.id}/members/${s.workAdmin.id}`, { role: 'edit' })
    await s.req('li', 'PUT', `/api/artifacts/${s.proto.id}/members/${s.reader.id}`, { role: 'view' })
    const works1 = (await s.req('li', 'GET', '/api/works')).json() as WorkDto[]
    expect(works1.find((x) => x.id === s.proto.id)).toMatchObject({
      viewerCount: 2,
      viewers: [
        { userId: s.workAdmin.id, name: '陈超管', avatar: '/api/avatars/admin.png' },
        { userId: s.reader.id, name: '赵阅读', avatar: null },
      ],
    })

    // Make proto public ('team'): team has 6 members (wang, li, outsider, sysadmin, workAdmin, reader) -> 5 excluding li, preview capped at 3.
    await s.req('li', 'PUT', `/api/artifacts/${s.proto.id}/visibility`, { visibility: 'team' })
    const works2 = (await s.req('li', 'GET', '/api/works')).json() as WorkDto[]
    const pub = works2.find((x) => x.id === s.proto.id)!
    expect(pub.viewerCount).toBe(5)
    expect(pub.viewers).toHaveLength(3)

    // Full viewers endpoint includes owner first + all other accessible team members with accurate sources.
    const viewersRes = await s.req('li', 'GET', `/api/artifacts/${s.proto.id}/viewers`)
    expect(viewersRes.statusCode).toBe(200)
    const viewers = viewersRes.json() as WorkViewerDto[]
    expect(viewers).toHaveLength(6)
    expect(viewers[0]).toMatchObject({ userId: s.li.id, access: 'owner', source: 'owner' })
    expect(viewers.find((v) => v.userId === s.workAdmin.id)).toMatchObject({
      access: 'edit',
      source: 'member',
    })
    expect(viewers.find((v) => v.userId === s.sysadmin.id)).toMatchObject({
      access: 'view',
      source: 'team',
    })
  })
})
