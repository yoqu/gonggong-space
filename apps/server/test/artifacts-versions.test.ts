import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ArtifactDto,
  ArtifactRestoreCheckRes,
  ArtifactSealSessionRes,
  ArtifactSubmitRes,
  ArtifactVersionSummary,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { artifacts, artifactVersions, messages, users } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'
import { artifactWorld, L1 } from './support/artifacts.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-ver-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const HOME = `<!doctype html>
<html><body>
  <h1 class="t">首页标题</h1>
  <p>正文</p>
</body></html>
`
const FILES = { ...L1, 'screens/home.html': HOME }
const ggId = (html: string, needle: string) => String(html.indexOf(needle))

async function setup() {
  const w = await artifactWorld(t)
  await t.db.update(users).set({ avatar: 'https://img.test/li.png' }).where(eq(users.id, w.li.id))
  await t.db.update(users).set({ avatar: 'avatars/wang-1' }).where(eq(users.id, w.wang.id))
  const a = await w.artifact()
  const run = await w.run([a.id], { status: 'succeeded' })
  const v1 = (await w.submit(run.id, a.id, FILES)).json() as ArtifactSubmitRes
  const liCookie = await t.seed.cookie(w.li.id)
  const wangCookie = await t.seed.cookie(w.wang.id)
  const edit = (cookie: string, ops: unknown[], base: string, sessionId?: string) =>
    t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${a.id}/edits`,
      headers: { cookie },
      payload: { baseVersionId: base, ops, ...(sessionId ? { sessionId } : {}) },
    })
  const versions = async (cookie = liCookie) =>
    (
      await t.app.inject({
        url: `/api/artifacts/${a.id}/versions`,
        headers: { cookie },
      })
    ).json() as ArtifactVersionSummary[]
  const detail = async (cookie = liCookie) =>
    (
      await t.app.inject({
        url: `/api/artifacts/${a.id}`,
        headers: { cookie },
      })
    ).json() as ArtifactDto
  const file = async (path: string, cookie = liCookie) =>
    (
      await t.app.inject({
        url: `/api/artifacts/${a.id}/files/${path}`,
        headers: { cookie },
      })
    ).body
  return { ...w, a, v1, liCookie, wangCookie, edit, versions, detail, file }
}

describe('prototype version management', () => {
  it('records each edit as an action with summary, sessionId and avatar, and seals the session into auto', async () => {
    const s = await setup()
    const r1 = await s.edit(
      s.liCookie,
      [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '新标题' }],
      s.v1.versionId,
      'sess-1',
    )
    expect(r1.statusCode).toBe(200)
    const d1 = r1.json() as ArtifactDto
    expect(d1.head).toMatchObject({
      n: 2,
      kind: 'action',
      sessionId: 'sess-1',
      authorName: '李建国',
      authorAvatar: 'https://img.test/li.png',
    })
    expect(d1.head?.summary).toContain('首页')

    const r2 = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/edits`,
      headers: { cookie: s.liCookie, 'x-edit-session': 'sess-1' },
      payload: {
        baseVersionId: d1.headVersionId!,
        ops: [{ kind: 'manifest', op: 'rename', screenId: 'home', title: '欢迎页' }],
      },
    })
    expect(r2.statusCode).toBe(200)
    const d2 = r2.json() as ArtifactDto
    expect(d2.head).toMatchObject({ n: 3, kind: 'action', sessionId: 'sess-1' })
    expect(d2.head?.summary).toContain('欢迎页')

    // Seal the session: latest action (v3) becomes auto, earlier action (v2) remains action in the same session.
    const sealRes = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/versions/seal`,
      headers: { cookie: s.liCookie },
      payload: { sessionId: 'sess-1' },
    })
    expect(sealRes.statusCode).toBe(200)
    expect(sealRes.json() as ArtifactSealSessionRes).toEqual({
      sealed: true,
      versionId: d2.headVersionId,
    })

    // Sealing again is an idempotent no-op.
    const sealAgain = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/versions/seal`,
      headers: { cookie: s.liCookie },
      payload: { sessionId: 'sess-1' },
    })
    expect(sealAgain.json()).toEqual({ sealed: false, versionId: null })

    const list = await s.versions()
    expect(list.map((v) => ({ n: v.n, kind: v.kind, sessionId: v.sessionId }))).toEqual([
      { n: 3, kind: 'auto', sessionId: 'sess-1' },
      { n: 2, kind: 'action', sessionId: 'sess-1' },
      { n: 1, kind: 'auto', sessionId: null },
    ])
  })

  it('creates and renames manual milestone versions, with smart undo/redo skipping identical-digest manual snapshots', async () => {
    const s = await setup()
    const d2 = (
      await s.edit(
        s.liCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '改动一' }],
        s.v1.versionId,
        'sess-a',
      )
    ).json() as ArtifactDto

    const saveRes = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/versions/manual`,
      headers: { cookie: s.liCookie },
      payload: { label: '评审前定稿', sessionId: 'sess-a' },
    })
    expect(saveRes.statusCode).toBe(200)
    const saved = saveRes.json() as ArtifactVersionSummary
    expect(saved).toMatchObject({
      n: 3,
      kind: 'manual',
      label: '评审前定稿',
      authorName: '李建国',
    })

    // The open session action v2 was sealed to auto before creating v3.
    const list = await s.versions()
    expect(list.find((v) => v.n === 2)?.kind).toBe('auto')

    // Undo from v3 (manual, same digest as v2) skips v2 and targets v1 directly.
    const cur = await s.detail()
    expect(cur.headVersionId).toBe(saved.id)
    expect(cur.undoVersionId).toBe(s.v1.versionId)

    // Rename the manual milestone.
    const renameRes = await t.app.inject({
      method: 'PATCH',
      url: `/api/artifacts/${s.a.id}/versions/${saved.id}`,
      headers: { cookie: s.liCookie },
      payload: { label: '终版评审稿' },
    })
    expect(renameRes.statusCode).toBe(200)
    expect((renameRes.json() as ArtifactVersionSummary).label).toBe('终版评审稿')

    // Non-manual versions cannot be renamed via this endpoint.
    const badRename = await t.app.inject({
      method: 'PATCH',
      url: `/api/artifacts/${s.a.id}/versions/${d2.headVersionId}`,
      headers: { cookie: s.liCookie },
      payload: { label: '不行' },
    })
    expect(badRename.statusCode).toBe(400)
  })

  it('reports active collaborators, active AI bot, and subsequent collaborator updates on restore-check', async () => {
    const s = await setup()
    // Wang makes an edit after v1.
    const d2 = (
      await s.edit(
        s.wangCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '王磊改的' }],
        s.v1.versionId,
        'sess-w',
      )
    ).json() as ArtifactDto

    // Wang is actively editing (heartbeat).
    const hb = await t.app.inject({
      method: 'PUT',
      url: `/api/artifacts/${s.a.id}/presence`,
      headers: { cookie: s.wangCookie },
      payload: { sessionId: 'sess-w', active: true },
    })
    expect(hb.statusCode).toBe(200)

    // Li also heartbeats (should be excluded from Li's own restore-check).
    await t.app.inject({
      method: 'PUT',
      url: `/api/artifacts/${s.a.id}/presence`,
      headers: { cookie: s.liCookie },
      payload: { sessionId: 'sess-l', active: true },
    })

    // An AI run is also active on this artifact.
    await s.run([s.a.id], { status: 'running' })

    const checkRes = await t.app.inject({
      url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}/restore-check`,
      headers: { cookie: s.liCookie },
    })
    expect(checkRes.statusCode).toBe(200)
    const check = checkRes.json() as ArtifactRestoreCheckRes
    expect(check.target.id).toBe(s.v1.versionId)
    expect(check.currentHead?.id).toBe(d2.headVersionId)
    expect(check.activeCollaborators).toHaveLength(1)
    expect(check.activeCollaborators[0]).toMatchObject({
      userId: s.wang.id,
      name: '王磊',
      avatar: '/api/avatars/wang-1',
    })
    expect(check.activeBot).toMatchObject({ botId: s.bot.id, name: s.bot.name })
    expect(check.otherChanges).toHaveLength(1)
    expect(check.otherChanges[0]).toMatchObject({
      versionId: d2.headVersionId,
      authorId: s.wang.id,
      authorName: '王磊',
      authorAvatar: '/api/avatars/wang-1',
    })
    expect(check.laterVersionCount).toBe(1)

    // When Wang leaves, Wang disappears from activeCollaborators.
    await t.app.inject({
      method: 'PUT',
      url: `/api/artifacts/${s.a.id}/presence`,
      headers: { cookie: s.wangCookie },
      payload: { sessionId: 'sess-w', active: false },
    })
    const checkAfterLeave = (
      await t.app.inject({
        url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}/restore-check`,
        headers: { cookie: s.liCookie },
      })
    ).json() as ArtifactRestoreCheckRes
    expect(checkAfterLeave.activeCollaborators).toHaveLength(0)
  })

  it('backs up current head and creates a new restored version when backup=true, preserving undo', async () => {
    const s = await setup()
    const d2 = (
      await s.edit(
        s.wangCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '最新内容' }],
        s.v1.versionId,
        'sess-w2',
      )
    ).json() as ArtifactDto

    const restoreRes = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}/restore`,
      headers: { cookie: s.liCookie },
      payload: { backup: true },
    })
    expect(restoreRes.statusCode).toBe(200)
    const after = restoreRes.json() as ArtifactDto
    expect(after.head).toMatchObject({
      n: 3,
      kind: 'auto',
      parentVersionId: d2.headVersionId,
      userId: s.li.id,
    })
    expect(after.head?.summary).toContain('v1')
    expect(await s.file('screens/home.html')).toBe(HOME)

    // Pre-restore head (v2) was sealed and marked as backup.
    const rows = await t.db.select().from(artifactVersions).where(eq(artifactVersions.artifactId, s.a.id))
    const v2Row = rows.find((r) => r.n === 2)
    expect(v2Row?.kind).toBe('auto')
    expect(v2Row?.label).toBe('还原前自动备份')

    // Undo from v3 goes right back to v2 (the backed-up pre-restore state).
    expect(after.undoVersionId).toBe(d2.headVersionId)
  })

  it('forbids view-only members from saving manual versions, sealing, renaming, or restoring', async () => {
    const s = await setup()
    // Make Li the explicit owner so Wang (group member without edit grant) has view-only access.
    await t.db.update(artifacts).set({ createdBy: s.li.id }).where(eq(artifacts.id, s.a.id))

    const endpoints: Array<{ method: 'POST' | 'PATCH' | 'GET' | 'DELETE'; url: string; payload?: unknown }> =
      [
        { method: 'POST', url: `/api/artifacts/${s.a.id}/versions/manual`, payload: { label: '试图保存' } },
        { method: 'POST', url: `/api/artifacts/${s.a.id}/versions/seal`, payload: { sessionId: 'x' } },
        {
          method: 'PATCH',
          url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}`,
          payload: { label: 'x' },
        },
        { method: 'DELETE', url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}` },
        { method: 'GET', url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}/restore-check` },
        {
          method: 'POST',
          url: `/api/artifacts/${s.a.id}/versions/${s.v1.versionId}/restore`,
          payload: { backup: true },
        },
      ]
    for (const ep of endpoints) {
      const res = await t.app.inject({
        method: ep.method,
        url: ep.url,
        headers: { cookie: s.wangCookie },
        ...(ep.payload ? { payload: ep.payload } : {}),
      })
      expect(res.statusCode, `${ep.method} ${ep.url}`).toBe(403)
    }
  })

  it('exposes the human editor name and avatar for AI run versions as well as direct edits', async () => {
    const s = await setup()
    await s.edit(
      s.liCookie,
      [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '人工微调' }],
      s.v1.versionId,
      'sess-editor',
    )

    const list = await s.versions()
    const v1 = list.find((v) => v.n === 1)
    const v2 = list.find((v) => v.n === 2)
    expect(v1).toMatchObject({
      source: 'run',
      authorName: s.bot.name,
      editorId: s.wang.id,
      editorName: '王磊',
      editorAvatar: '/api/avatars/wang-1',
    })
    expect(v2).toMatchObject({
      source: 'edit',
      authorName: '李建国',
      editorId: s.li.id,
      editorName: '李建国',
      editorAvatar: 'https://img.test/li.png',
    })
  })

  it('deletes manual milestone versions safely, re-parenting children, shifting head and preserving threads', async () => {
    const s = await setup()
    const d2 = (
      await s.edit(
        s.liCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(HOME, '<h1'), text: '改动一' }],
        s.v1.versionId,
        'sess-del',
      )
    ).json() as ArtifactDto

    const saveV3 = (
      await t.app.inject({
        method: 'POST',
        url: `/api/artifacts/${s.a.id}/versions/manual`,
        headers: { cookie: s.liCookie },
        payload: { label: '可删除里程碑', sessionId: 'sess-del' },
      })
    ).json() as ArtifactVersionSummary

    // Create a comment thread pinned to v3 so we verify FK re-pointing on delete.
    const thRes = await t.app.inject({
      method: 'POST',
      url: `/api/artifacts/${s.a.id}/threads`,
      headers: { cookie: s.liCookie },
      payload: {
        versionId: saveV3.id,
        anchor: {
          kind: 'prototype',
          file: 'screens/home.html',
          ggId: null,
          selector: 'h1',
          rect: { x: 0, y: 0, w: 100, h: 32 },
          snippet: '首页标题',
        },
        text: '评审意见',
      },
    })
    expect(thRes.statusCode).toBe(200)

    // Cannot delete a non-manual auto version.
    const badDel = await t.app.inject({
      method: 'DELETE',
      url: `/api/artifacts/${s.a.id}/versions/${d2.headVersionId}`,
      headers: { cookie: s.liCookie },
    })
    expect(badDel.statusCode).toBe(400)

    // Deleting head manual version v3 shifts head back to v2 and keeps threads alive.
    const delHead = await t.app.inject({
      method: 'DELETE',
      url: `/api/artifacts/${s.a.id}/versions/${saveV3.id}`,
      headers: { cookie: s.liCookie },
    })
    expect(delHead.statusCode).toBe(204)

    const afterHeadDel = await s.detail()
    expect(afterHeadDel.headVersionId).toBe(d2.headVersionId)
    expect((await s.versions()).some((v) => v.id === saveV3.id)).toBe(false)

    // Create another manual version v4 followed by edit v5, then delete middle manual version v4.
    const saveV4 = (
      await t.app.inject({
        method: 'POST',
        url: `/api/artifacts/${s.a.id}/versions/manual`,
        headers: { cookie: s.liCookie },
        payload: { label: '中间手动版本' },
      })
    ).json() as ArtifactVersionSummary
    const d5 = (
      await s.edit(
        s.liCookie,
        [{ kind: 'manifest', op: 'rename', screenId: 'home', title: '新首页' }],
        saveV4.id,
        'sess-after',
      )
    ).json() as ArtifactDto
    expect(d5.head?.parentVersionId).toBe(saveV4.id)

    const delMid = await t.app.inject({
      method: 'DELETE',
      url: `/api/artifacts/${s.a.id}/versions/${saveV4.id}`,
      headers: { cookie: s.liCookie },
    })
    expect(delMid.statusCode).toBe(204)

    // v5 remains head and re-parents cleanly to v2 so undo still works.
    const afterMidDel = await s.detail()
    expect(afterMidDel.headVersionId).toBe(d5.headVersionId)
    expect(afterMidDel.head?.parentVersionId).toBe(d2.headVersionId)
    expect(afterMidDel.undoVersionId).toBe(d2.headVersionId)
  })

  it('produces concise, distinguishable step summaries for text, style, rule, and AI run edits', async () => {
    const s = await setup()
    // AI run with a specific prompt produces a concise summary from the user instruction (stripped of @bot).
    const rRun = await s.run([s.a.id], { status: 'succeeded' })
    await t.db
      .update(messages)
      .set({ body: `@${s.bot.name} 把首页顶部改成蓝色渐变并增加审批入口\n首页` })
      .where(eq(messages.id, rRun.triggerMessageId))
    const vRun = (
      await s.submit(
        rRun.id,
        s.a.id,
        { ...FILES, 'screens/home.html': HOME.replace('首页标题', '蓝色顶部') },
        { parent: s.v1.versionId },
      )
    ).json() as ArtifactSubmitRes

    // Direct text edits with different values get distinct summaries.
    const runHtml = HOME.replace('首页标题', '蓝色顶部')
    const dText1 = (
      await s.edit(
        s.liCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(runHtml, '<h1'), text: '立即审批' }],
        vRun.versionId,
        'sess-sum',
      )
    ).json() as ArtifactDto
    const text1Html = runHtml.replace('蓝色顶部', '立即审批')
    const dText2 = (
      await s.edit(
        s.liCookie,
        [{ kind: 'text', file: 'screens/home.html', ggId: ggId(text1Html, '<p>'), text: '待办列表' }],
        dText1.headVersionId!,
        'sess-sum',
      )
    ).json() as ArtifactDto

    // Style edits distinguish which CSS properties were adjusted.
    const dStyle = (
      await s.edit(
        s.liCookie,
        [
          {
            kind: 'style',
            file: 'screens/home.html',
            ggId: ggId(text1Html, '<h1'),
            props: { color: '#1677ff', 'font-size': '20px' },
          },
        ],
        dText2.headVersionId!,
        'sess-sum',
      )
    ).json() as ArtifactDto

    // Rule file edit names the specific page whose rules were updated.
    const dRule = (
      await s.edit(
        s.liCookie,
        [{ kind: 'file', path: 'rules/home.md', content: '# 审批规则\n点击提交后进入二级审批' }],
        dStyle.headVersionId!,
        'sess-sum',
      )
    ).json() as ArtifactDto

    const list = await s.versions()
    const byId = new Map(list.map((v) => [v.id, v]))
    expect(byId.get(vRun.versionId)?.summary).toBe('把首页顶部改成蓝色渐变并增加审批入口')
    expect(byId.get(dText1.headVersionId!)?.summary).toBe('修改「首页」文字为「立即审批」')
    expect(byId.get(dText2.headVersionId!)?.summary).toBe('修改「首页」文字为「待办列表」')
    expect(byId.get(dStyle.headVersionId!)?.summary).toBe('调整「首页」文字颜色、字号')
    expect(byId.get(dRule.headVersionId!)?.summary).toBe('更新「首页」业务规则')

    // Legacy null-summary AI run rows still fall back to their trigger message or file diff when listed.
    await t.db.update(artifactVersions).set({ summary: null }).where(eq(artifactVersions.id, vRun.versionId))
    const listedAfterNull = await s.versions()
    expect(listedAfterNull.find((v) => v.id === vRun.versionId)?.summary).toBe(
      '把首页顶部改成蓝色渐变并增加审批入口',
    )
  })
})
