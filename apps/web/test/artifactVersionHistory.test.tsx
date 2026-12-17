import type { ArtifactDto, ArtifactRestoreCheckRes, ArtifactVersionDto } from '@gonggong/protocol'
import { createTranslator } from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import artifactsEn from '../src/features/artifacts/en'
import { RestoreVersionDialog } from '../src/features/artifacts/RestoreVersionDialog'
import { SaveVersionDialog } from '../src/features/artifacts/SaveVersionDialog'
import { resetArtifacts } from '../src/features/artifacts/store'
import {
  formatVersionDateTime,
  groupVersionTimeline,
  localizeVersionText,
  scopedUndoRedo,
  versionDisplayTitle,
  versionTargetRef,
} from '../src/features/artifacts/versionTimeline'
import * as i18nModule from '../src/i18n'
import { realtime } from '../src/lib/realtime'
import { ORIGIN, versionAt } from './artifactFixtures'
import { apiError, mockApi } from './mockApi'

const at = '2026-12-16T08:00:00Z'
const baseVersion = versionAt(at)

const mkVer = (n: number, o: Partial<ArtifactVersionDto> = {}): ArtifactVersionDto => ({
  ...baseVersion(n, o),
})

const makeArtifact = (o: Partial<ArtifactDto> = {}): ArtifactDto => ({
  id: 'a1',
  groupId: 'g1',
  title: '订单审批原型',
  dir: 'design/order-flow-ab12',
  pluginId: 'p1',
  pluginVersionId: 'pv1',
  designSystemId: null,
  headVersionId: 'v5',
  head: mkVer(5, {
    source: 'edit',
    kind: 'manual',
    label: '评审前定稿',
    authorName: '陈明',
    authorAvatar: 'https://img.test/jq.png',
  }),
  manifest: {
    title: '订单审批原型',
    device: 'mobile',
    entry: 'home',
    screens: [
      { id: 'home', title: '首页', file: 'screens/home.html' },
      { id: 'detail', title: '详情页', file: 'screens/detail.html' },
    ],
  },
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  running: false,
  queued: false,
  queuedRunCount: 0,
  favorites: [],
  botId: null,
  undoVersionId: 'v3',
  redoVersionId: null,
  visibility: 'group',
  createdBy: 'u1',
  access: 'edit',
  kind: 'prototype',
  ...o,
})

class NoopSocket {
  close() {}
}

beforeEach(() => {
  localStorage.clear()
  resetArtifacts()
  vi.stubGlobal('WebSocket', NoopSocket)
  vi.spyOn(realtime, 'subscribe').mockImplementation(() => () => {})
  useWorkbench.setState({ groupId: 'g1', open: false, mode: 'split', previous: 'split', benches: {} })
  useWorkspace.setState({ groups: [], bots: [] })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('groupVersionTimeline', () => {
  it('orders manual, sealed auto sessions (with nested actions), and unsealed interrupted sessions linearly', () => {
    const versions: ArtifactVersionDto[] = [
      mkVer(1, {
        source: 'run',
        kind: 'auto',
        authorName: '设计助手',
        editorId: 'u-init',
        editorName: '周明',
        createdAt: '2026-12-16T06:00:00Z',
      }),
      mkVer(2, {
        source: 'edit',
        kind: 'action',
        sessionId: 's1',
        summary: '修改「首页」文字',
        authorName: '李建国',
        editorId: 'u-li',
        editorName: '李建国',
        createdAt: '2026-12-16T07:00:00Z',
      }),
      mkVer(3, {
        source: 'edit',
        kind: 'auto',
        sessionId: 's1',
        summary: '调整「首页」样式',
        authorName: '李建国',
        editorId: 'u-li',
        editorName: '李建国',
        createdAt: '2026-12-16T07:05:00Z',
      }),
      mkVer(4, {
        source: 'edit',
        kind: 'manual',
        label: '评审稿 v1',
        authorName: '陈明',
        editorId: 'u-chen',
        editorName: '陈明',
        createdAt: '2026-12-16T07:10:00Z',
      }),
      mkVer(5, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2-crash',
        summary: '移动页面「详情页」位置',
        authorName: '王磊',
        editorId: 'u-wang',
        editorName: '王磊',
        createdAt: '2026-12-16T08:00:00Z',
      }),
      mkVer(6, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2-crash',
        summary: '添加「首页」跳转热区',
        authorName: '王磊',
        editorId: 'u-wang',
        editorName: '王磊',
        createdAt: '2026-12-16T08:02:00Z',
      }),
    ]

    const timeline = groupVersionTimeline(versions, 'v6')
    expect(
      timeline.map((g) => ({ id: g.id, kind: g.kind, unsealed: g.unsealed, count: g.actions.length })),
    ).toEqual([
      { id: 'v6', kind: 'auto', unsealed: true, count: 2 },
      { id: 'v4', kind: 'manual', unsealed: false, count: 0 },
      { id: 'v3', kind: 'auto', unsealed: false, count: 2 },
      { id: 'v1', kind: 'auto', unsealed: false, count: 1 },
    ])
    expect(timeline[0]?.isCurrent).toBe(true)
    expect(timeline[0]?.actions.map((a) => a.n)).toEqual([6, 5])
    expect(timeline[2]?.actions.map((a) => a.n)).toEqual([3, 2])
    expect(timeline[3]?.actions.map((a) => a.n)).toEqual([1])
  })

  it('folds consecutive AI runs, mixed AI + canvas edits, and legacy auto rows by the same editor into one version', () => {
    const versions: ArtifactVersionDto[] = [
      mkVer(1, {
        source: 'run',
        kind: 'auto',
        sessionId: null,
        authorName: '设计助手',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:00:00Z',
      }),
      mkVer(2, {
        source: 'run',
        kind: 'auto',
        sessionId: null,
        authorName: '设计助手',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:03:00Z',
      }),
      mkVer(3, {
        source: 'edit',
        kind: 'action',
        sessionId: 's-mix',
        summary: '修改「首页」文字',
        authorName: '蒋庆',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:05:00Z',
      }),
      mkVer(4, {
        source: 'run',
        kind: 'auto',
        sessionId: null,
        authorName: '设计助手',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:08:00Z',
      }),
      mkVer(5, {
        source: 'edit',
        kind: 'auto',
        sessionId: 's-mix',
        summary: '调整「首页」样式',
        authorName: '蒋庆',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:10:00Z',
      }),
      // Later session after a 2-hour gap starts a new auto version.
      mkVer(6, {
        source: 'edit',
        kind: 'auto',
        sessionId: null,
        summary: '更新页面规则',
        authorName: '蒋庆',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T08:30:00Z',
      }),
    ]

    const timeline = groupVersionTimeline(versions, 'v6')
    expect(timeline.map((g) => ({ id: g.id, actions: g.actions.map((a) => a.n) }))).toEqual([
      { id: 'v6', actions: [6] },
      { id: 'v5', actions: [5, 4, 3, 2, 1] },
    ])
  })

  it('scopes undo and redo strictly within the current version record without crossing boundaries', () => {
    const versions: ArtifactVersionDto[] = [
      mkVer(1, {
        source: 'run',
        kind: 'auto',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T04:00:00Z',
      }),
      mkVer(2, {
        source: 'edit',
        kind: 'manual',
        label: '一版评审',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T04:10:00Z',
      }),
      mkVer(3, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2',
        summary: '修改「首页」文字为「提交」',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:00:00Z',
      }),
      mkVer(4, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2',
        summary: '调整「首页」文字颜色',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:01:00Z',
      }),
      mkVer(5, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2',
        summary: '更新「首页」业务规则',
        editorId: 'u1',
        editorName: '蒋庆',
        createdAt: '2026-12-17T06:02:00Z',
      }),
    ]

    // At newest step v5 of record [v5, v4, v3]: can undo to v4, cannot redo.
    expect(scopedUndoRedo(versions, 'v5', 'v4', null)).toEqual({ undoId: 'v4', redoId: null })
    // At middle step v4: can undo to v3 and redo to v5.
    expect(scopedUndoRedo(versions, 'v4', 'v3', 'v5')).toEqual({ undoId: 'v3', redoId: 'v5' })
    // At oldest step v3 of this record: undo MUST NOT cross into manual v2 or older v1; redo to v4 stays available.
    expect(scopedUndoRedo(versions, 'v3', 'v2', 'v4')).toEqual({ undoId: null, redoId: 'v4' })
    // When head is on manual version v2: neither undo (to v1) nor redo (to v3) may cross version records.
    expect(scopedUndoRedo(versions, 'v2', 'v1', 'v3')).toEqual({ undoId: null, redoId: null })
    // When head is on single-step older record v1: redo MUST NOT cross forward into v2.
    expect(scopedUndoRedo(versions, 'v1', null, 'v2')).toEqual({ undoId: null, redoId: null })
  })
})

describe('VersionHistoryPanel & Modao versioning workflow in ArtifactTab', () => {
  const sampleVersions = (): ArtifactVersionDto[] => [
    mkVer(1, {
      source: 'run',
      kind: 'auto',
      authorName: '设计助手',
      editorId: 'u-wang',
      editorName: '王磊',
      editorAvatar: 'https://img.test/wang.png',
      createdAt: '2026-12-16T06:00:00Z',
    }),
    mkVer(2, {
      source: 'edit',
      kind: 'action',
      sessionId: 's1',
      summary: '修改「首页」文字',
      authorName: '李建国',
      authorAvatar: 'https://img.test/li.png',
      editorId: 'u-li',
      editorName: '李建国',
      editorAvatar: 'https://img.test/li.png',
      createdAt: '2026-12-16T07:10:00Z',
    }),
    mkVer(3, {
      source: 'edit',
      kind: 'auto',
      sessionId: 's1',
      summary: '调整「首页」样式',
      authorName: '李建国',
      authorAvatar: 'https://img.test/li.png',
      editorId: 'u-li',
      editorName: '李建国',
      editorAvatar: 'https://img.test/li.png',
      createdAt: '2026-12-16T07:15:00Z',
    }),
    mkVer(4, {
      source: 'edit',
      kind: 'manual',
      label: '初版评审',
      authorName: '陈明',
      authorAvatar: 'https://img.test/jq.png',
      editorId: 'u-chen',
      editorName: '陈明',
      editorAvatar: 'https://img.test/jq.png',
      createdAt: '2026-12-16T07:30:00Z',
    }),
    mkVer(5, {
      source: 'edit',
      kind: 'manual',
      label: '评审前定稿',
      authorName: '陈明',
      authorAvatar: 'https://img.test/jq.png',
      editorId: 'u-chen',
      editorName: '陈明',
      editorAvatar: 'https://img.test/jq.png',
      createdAt: '2026-12-16T08:00:00Z',
    }),
  ]

  const tab = { kind: 'artifact' as const, artifactId: 'a1', title: '订单审批原型' }
  const renderTab = () => render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)

  it('shows date-time header + human editor (no AI label) on auto records, filename + editor + time on manual records, and expands folded operations', async () => {
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
    })

    renderTab()
    await screen.findByTitle('首页')

    // Open right-hand version history panel from the top bar version button.
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')

    // Manual record: top is custom saved filename, bottom is editor name + YYYY-MM-DD HH:mm.
    const v4Row = within(panel).getByTestId('art-vh-v4')
    expect(within(v4Row).getByText('初版评审')).toBeTruthy()
    expect(within(v4Row).getByText('陈明')).toBeTruthy()
    expect(within(v4Row).getByText(formatVersionDateTime('2026-12-16T07:30:00Z'))).toBeTruthy()
    expect(within(v4Row).getByRole('button', { name: '编辑 初版评审' })).toBeTruthy()
    expect(within(v4Row).getByRole('button', { name: '删除 初版评审' })).toBeTruthy()
    expect(within(v4Row).getByRole('button', { name: '还原 初版评审' })).toBeTruthy()

    // Auto record from AI run: top is YYYY-MM-DD HH:mm, bottom shows human editor (王磊) instead of AI badge.
    const v1Row = within(panel).getByTestId('art-vh-v1')
    expect(within(v1Row).getByText(formatVersionDateTime('2026-12-16T06:00:00Z'))).toBeTruthy()
    expect(within(v1Row).getByText('王磊')).toBeTruthy()
    expect(within(v1Row).queryByText('AI 生成')).toBeNull()
    expect(within(v1Row).queryByText('设计助手')).toBeNull()

    // Auto record with 2 folded edits: top is YYYY-MM-DD HH:mm, bottom is 李建国, operations are folded until clicked.
    const v3Row = within(panel).getByTestId('art-vh-v3')
    expect(within(v3Row).getByText(formatVersionDateTime('2026-12-16T07:15:00Z'))).toBeTruthy()
    expect(within(v3Row).getByText('李建国')).toBeTruthy()
    expect(within(v3Row).queryByText('修改「首页」文字')).toBeNull()
    expect(within(v3Row).queryByText('调整「首页」样式')).toBeNull()

    // Expand the auto-save session's folded operations (2 steps) and click step v2.
    fireEvent.click(within(v3Row).getByRole('button', { name: /查看 2 项操作/ }))
    expect(within(v3Row).getByText('修改「首页」文字')).toBeTruthy()
    expect(within(v3Row).getByText('调整「首页」样式')).toBeTruthy()
    fireEvent.click(within(v3Row).getByText('修改「首页」文字'))

    // Preview switches in-place on the canvas with read-only banner & ← 返回编辑.
    expect(await screen.findByText(/正在查看 v2/)).toBeTruthy()
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/artifacts/a1/preview',
        body: { versionId: 'v2' },
      }),
    )

    // Click ← 返回编辑 to immediately return to latest editing state.
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    expect(screen.queryByText(/正在查看 v2/)).toBeNull()
  })

  it('saves, edits (renames), and deletes a manual version from the right panel', async () => {
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
      'POST /artifacts/a1/versions/manual': mkVer(6, { kind: 'manual', label: '上线封板' }),
      'PATCH /artifacts/a1/versions/v4': mkVer(4, { kind: 'manual', label: '二轮评审稿' }),
      'DELETE /artifacts/a1/versions/v4': undefined,
    })

    renderTab()
    await screen.findByTitle('首页')

    // Save manual version from top bar button.
    fireEvent.click(screen.getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '保存版本' })
    const input = within(dialog).getByLabelText('版本名称')
    fireEvent.change(input, { target: { value: '上线封板' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/manual')).toBe(true),
    )

    // Open panel and rename manual version v4 inline via 编辑.
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑 初版评审' }))
    const renameInput = within(panel).getByLabelText('修改版本名称')
    fireEvent.change(renameInput, { target: { value: '二轮评审稿' } })
    fireEvent.keyDown(renameInput, { key: 'Enter' })
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: '/artifacts/a1/versions/v4',
        body: { label: '二轮评审稿' },
      }),
    )

    // Delete manual version v4 with confirmation.
    fireEvent.click(within(panel).getByRole('button', { name: '删除 初版评审' }))
    const confirmDlg = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirmDlg).getByRole('button', { name: '删除' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'DELETE',
        path: '/artifacts/a1/versions/v4',
        body: undefined,
      }),
    )
  })

  it('runs the 2-step Modao collaborator safety check before restoring a past version', async () => {
    const checkRes: ArtifactRestoreCheckRes = {
      target: mkVer(4, { kind: 'manual', label: '初版评审', authorName: '陈明' }),
      currentHead: mkVer(5, { kind: 'manual', label: '评审前定稿', authorName: '陈明' }),
      activeCollaborators: [
        { userId: 'u2', name: '王磊', avatar: 'https://img.test/wang.png', since: at },
        { userId: 'u3', name: '林晨', avatar: null, since: at },
      ],
      activeBot: null,
      otherChanges: [
        {
          versionId: 'v5',
          n: 5,
          kind: 'auto',
          label: null,
          summary: '修改「首页」按钮颜色',
          source: 'edit',
          authorId: 'u2',
          authorName: '王磊',
          authorAvatar: 'https://img.test/wang.png',
          createdAt: at,
        },
      ],
      laterVersionCount: 1,
    }
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
      'GET /artifacts/a1/versions/v4/restore-check': checkRes,
      'POST /artifacts/a1/versions/v4/restore': makeArtifact({ headVersionId: 'v6' }),
    })

    renderTab()
    await screen.findByTitle('首页')

    // Open panel and click 还原此版本 on v4.
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    fireEvent.click(within(panel).getByRole('button', { name: '还原 初版评审' }))

    // Step 1: Modao-style collaborator conflict dialog shows avatars, names and subsequent changes.
    const step1 = await screen.findByRole('alertdialog')
    expect(await within(step1).findByText('2 个项目成员正在协作中，是否继续还原？')).toBeTruthy()
    expect(within(step1).getAllByText('王磊').length).toBeGreaterThanOrEqual(1)
    expect(within(step1).getAllByText('林晨').length).toBeGreaterThanOrEqual(1)
    expect(within(step1).getByText(/修改「首页」按钮颜色/)).toBeTruthy()

    // Not restored yet after Step 1 opens.
    expect(calls.some((c) => c.path === '/artifacts/a1/versions/v4/restore')).toBe(false)

    // Advance to Step 2 final confirmation.
    fireEvent.click(within(step1).getByRole('button', { name: '继续还原' }))
    expect(await within(step1).findByText('要还原到「初版评审」吗？')).toBeTruthy()
    expect(within(step1).getByText(/自动备份/)).toBeTruthy()

    // Confirm final restore → POST /restore with { backup: true }.
    fireEvent.click(within(step1).getByRole('button', { name: '确认还原' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/artifacts/a1/versions/v4/restore',
        body: { backup: true },
      }),
    )
  })

  it('seals an active editing session automatically when exiting after edits', async () => {
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
      'POST /artifacts/a1/edits': makeArtifact({ headVersionId: 'v6' }),
      'POST /artifacts/a1/versions/seal': { sealed: true, versionId: 'v6' },
    })

    const { unmount } = renderTab()
    await screen.findByTitle('首页')

    // Perform an edit via keyboard duplicate (⌘D) on selected screen.
    fireEvent.click(screen.getByTestId('art-node-home'))
    fireEvent.keyDown(screen.getByRole('application', { name: '画布' }), { key: 'd', metaKey: true })
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/edits')).toBe(true),
    )

    // Unmount (manual exit) triggers auto-seal of the active session.
    unmount()
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/seal')).toBe(true),
    )
    const sealCall = calls.find((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/seal')
    expect((sealCall?.body as { sessionId?: string })?.sessionId).toBeTruthy()
  })

  it('auto-splits a continuous editing session after 30 minutes when a new edit occurs', async () => {
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
      'POST /artifacts/a1/edits': makeArtifact({ headVersionId: 'v6' }),
      'POST /artifacts/a1/versions/seal': { sealed: true, versionId: 'v6' },
    })

    const { unmount } = renderTab()
    await screen.findByTitle('首页')

    // First edit at t=0.
    fireEvent.click(screen.getByTestId('art-node-home'))
    fireEvent.keyDown(screen.getByRole('application', { name: '画布' }), { key: 'd', metaKey: true })
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/artifacts/a1/edits')).toHaveLength(1),
    )

    // Advance clock by 31 minutes and edit again → seals first session and rotates to a new sessionId.
    now += 31 * 60_000
    fireEvent.keyDown(screen.getByRole('application', { name: '画布' }), { key: 'd', metaKey: true })
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/artifacts/a1/edits')).toHaveLength(2),
    )
    const firstSeal = calls.find((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/seal')
    const firstSid = (firstSeal?.body as { sessionId?: string })?.sessionId
    expect(firstSid).toBeTruthy()

    // Unmounting seals the rotated second session with a different sessionId.
    unmount()
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/seal'),
      ).toHaveLength(2),
    )
    const seals = calls.filter((c) => c.method === 'POST' && c.path === '/artifacts/a1/versions/seal')
    const secondSid = (seals[1]?.body as { sessionId?: string })?.sessionId
    expect(secondSid).toBeTruthy()
    expect(secondSid).not.toBe(firstSid)
  })

  it('disables top-bar undo/redo at the boundaries of the current version record in ArtifactTab', async () => {
    const versions: ArtifactVersionDto[] = [
      mkVer(1, {
        source: 'run',
        kind: 'auto',
        editorId: 'u1',
        editorName: '陈明',
        createdAt: '2026-12-16T06:00:00Z',
      }),
      mkVer(2, {
        source: 'edit',
        kind: 'action',
        sessionId: 's-cur',
        summary: '修改「首页」文字为「提交」',
        editorId: 'u1',
        editorName: '陈明',
        createdAt: '2026-12-16T08:00:00Z',
      }),
      mkVer(3, {
        source: 'edit',
        kind: 'action',
        sessionId: 's-cur',
        summary: '调整「首页」文字颜色',
        editorId: 'u1',
        editorName: '陈明',
        createdAt: '2026-12-16T08:01:00Z',
      }),
    ]
    // Head is at v2 (oldest step in session s-cur); server points undoVersionId to v1 (previous record) and redoVersionId to v3 (same record).
    mockApi({
      'GET /artifacts/a1': makeArtifact({
        headVersionId: 'v2',
        head: versions[1],
        undoVersionId: 'v1',
        redoVersionId: 'v3',
      }),
      'GET /artifacts/a1/versions': versions,
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
    })

    renderTab()
    await screen.findByTitle('首页')

    // Undo is disabled because v1 is in a different version record; Redo to v3 (same record) is enabled.
    expect((screen.getByRole('button', { name: '撤销' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '重做' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('A-02 SaveVersionDialog discard guard, single-step restore & version text i18n', () => {
  it('guards dirty SaveVersionDialog close and clears save error when editing input', async () => {
    const onClose = vi.fn()
    mockApi({
      'POST /artifacts/a1/versions/manual': apiError(500, 'err', '版本保存失败'),
    })
    render(<SaveVersionDialog artifactId="a1" sessionId="s1" onSaved={() => {}} onClose={onClose} />)

    const dialog = screen.getByRole('dialog', { name: '保存版本' })
    const input = within(dialog).getByLabelText('版本名称')

    // Triggers save error, then clears error on edit.
    fireEvent.change(input, { target: { value: '评审定稿' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    expect(await within(dialog).findByText('版本保存失败')).toBeTruthy()
    fireEvent.change(input, { target: { value: '评审定稿 v2' } })
    expect(within(dialog).queryByText('版本保存失败')).toBeNull()

    // Closing with non-empty label asks discard confirmation.
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const discardAlert = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardAlert).getByRole('button', { name: '继续编辑' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '保存版本' })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const discardAgain = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardAgain).getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows 检测中… while checking and jumps straight to single-step confirm when no collaborators or updates exist', async () => {
    let resolveCheck!: (res: ArtifactRestoreCheckRes) => void
    const calls = mockApi({
      'GET /artifacts/a1/versions/v4/restore-check': () =>
        new Promise<ArtifactRestoreCheckRes>((r) => {
          resolveCheck = r
        }),
      'POST /artifacts/a1/versions/v4/restore': { id: 'a1', headVersionId: 'v6' },
    })
    const onRestored = vi.fn()
    const onClose = vi.fn()
    render(
      <RestoreVersionDialog
        artifactId="a1"
        target={mkVer(4, { kind: 'manual', label: '初版评审' })}
        onRestored={onRestored}
        onClose={onClose}
      />,
    )

    const dlg = await screen.findByRole('alertdialog')
    const loadingBtn = within(dlg).getByRole('button', { name: '检测中…' }) as HTMLButtonElement
    expect(loadingBtn.disabled).toBe(true)
    expect(loadingBtn.getAttribute('aria-busy')).toBe('true')
    expect(within(dlg).queryByRole('button', { name: '继续还原' })).toBeNull()

    resolveCheck({
      target: mkVer(4, { kind: 'manual', label: '初版评审' }),
      currentHead: mkVer(5),
      activeCollaborators: [],
      activeBot: null,
      otherChanges: [],
      laterVersionCount: 0,
    })

    expect(await within(dlg).findByText('要还原到「初版评审」吗？')).toBeTruthy()
    expect(within(dlg).getByText('还原前会自动备份当前版本，可在版本记录中随时找回')).toBeTruthy()
    expect(within(dlg).queryByRole('button', { name: '继续还原' })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '上一步' })).toBeNull()

    fireEvent.click(within(dlg).getByRole('button', { name: '确认还原' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/artifacts/a1/versions/v4/restore',
        body: { backup: true },
      }),
    )
    expect(onRestored).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('localizes server-generated backup and restore version labels/summaries into English', () => {
    const enT = createTranslator('en', artifactsEn) as typeof i18nModule.t
    const spy = vi.spyOn(i18nModule, 't').mockImplementation((key, params) => enT(key, params))
    try {
      expect(localizeVersionText('还原前自动备份')).toBe('Auto-backup before restore')
      expect(localizeVersionText('还原自 「初版评审」')).toBe('Restored from "初版评审"')
      expect(localizeVersionText('还原自 v4')).toBe('Restored from v4')
      expect(localizeVersionText(null)).toBe('')
      expect(versionTargetRef({ n: 4, label: '初版评审' })).toBe('"初版评审"')
      expect(
        versionDisplayTitle({ n: 5, kind: 'auto', label: '还原前自动备份', source: 'edit', summary: null }),
      ).toBe('Auto-backup before restore')
      expect(
        versionDisplayTitle({
          n: 6,
          kind: 'auto',
          label: null,
          source: 'edit',
          summary: '还原自 「初版评审」',
        }),
      ).toBe('Restored from "初版评审"')
      // Manual user-entered names that happen to match system strings must stay verbatim.
      expect(
        versionDisplayTitle({
          n: 7,
          kind: 'manual',
          label: '还原前自动备份',
          source: 'edit',
          summary: null,
        }),
      ).toBe('还原前自动备份')
      expect(versionTargetRef({ n: 7, kind: 'manual', label: '还原前自动备份' })).toBe('"还原前自动备份"')
    } finally {
      spy.mockRestore()
    }
  })
})
