import type { ArtifactDto, ArtifactRestoreCheckRes, ArtifactVersionDto } from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import { resetArtifacts } from '../src/features/artifacts/store'
import { groupVersionTimeline } from '../src/features/artifacts/versionTimeline'
import { realtime } from '../src/lib/realtime'
import { ORIGIN, versionAt } from './artifactFixtures'
import { mockApi } from './mockApi'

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
      mkVer(1, { source: 'run', kind: 'auto', authorName: '设计助手' }),
      mkVer(2, {
        source: 'edit',
        kind: 'action',
        sessionId: 's1',
        summary: '修改「首页」文字',
        authorName: '李建国',
      }),
      mkVer(3, {
        source: 'edit',
        kind: 'auto',
        sessionId: 's1',
        summary: '调整「首页」样式',
        authorName: '李建国',
      }),
      mkVer(4, { source: 'edit', kind: 'manual', label: '评审稿 v1', authorName: '陈明' }),
      mkVer(5, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2-crash',
        summary: '移动页面「详情页」位置',
        authorName: '王磊',
      }),
      mkVer(6, {
        source: 'edit',
        kind: 'action',
        sessionId: 's2-crash',
        summary: '添加「首页」跳转热区',
        authorName: '王磊',
      }),
    ]

    const timeline = groupVersionTimeline(versions, 'v6')
    expect(
      timeline.map((g) => ({ id: g.id, kind: g.kind, unsealed: g.unsealed, count: g.actions.length })),
    ).toEqual([
      { id: 'v6', kind: 'auto', unsealed: true, count: 2 },
      { id: 'v4', kind: 'manual', unsealed: false, count: 0 },
      { id: 'v3', kind: 'auto', unsealed: false, count: 2 },
      { id: 'v1', kind: 'auto', unsealed: false, count: 0 },
    ])
    expect(timeline[0]?.isCurrent).toBe(true)
    expect(timeline[0]?.actions.map((a) => a.n)).toEqual([6, 5])
    expect(timeline[2]?.actions.map((a) => a.n)).toEqual([3, 2])
  })
})

describe('VersionHistoryPanel & Modao versioning workflow in ArtifactTab', () => {
  const sampleVersions = (): ArtifactVersionDto[] => [
    mkVer(1, { source: 'run', kind: 'auto', authorName: '设计助手' }),
    mkVer(2, {
      source: 'edit',
      kind: 'action',
      sessionId: 's1',
      summary: '修改「首页」文字',
      authorName: '李建国',
      authorAvatar: 'https://img.test/li.png',
    }),
    mkVer(3, {
      source: 'edit',
      kind: 'auto',
      sessionId: 's1',
      summary: '调整「首页」样式',
      authorName: '李建国',
      authorAvatar: 'https://img.test/li.png',
    }),
    mkVer(4, {
      source: 'edit',
      kind: 'manual',
      label: '初版评审',
      authorName: '陈明',
      authorAvatar: 'https://img.test/jq.png',
    }),
    mkVer(5, {
      source: 'edit',
      kind: 'manual',
      label: '评审前定稿',
      authorName: '陈明',
      authorAvatar: 'https://img.test/jq.png',
    }),
  ]

  const tab = { kind: 'artifact' as const, artifactId: 'a1', title: '订单审批原型' }
  const renderTab = () => render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)

  it('opens the right-hand linear version panel, expands action sequences, previews in-place and returns to editing', async () => {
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
    expect(within(panel).getByText('评审前定稿')).toBeTruthy()
    expect(within(panel).getByText('初版评审')).toBeTruthy()
    expect(within(panel).getByText('自动保存')).toBeTruthy()

    // Expand the auto-save session's action sequence (2 steps) and click step v2.
    fireEvent.click(within(panel).getByRole('button', { name: /2 步改动/ }))
    expect(within(panel).getByText('修改「首页」文字')).toBeTruthy()
    fireEvent.click(within(panel).getByText('修改「首页」文字'))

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

  it('saves a named manual version and renames an existing manual version inline', async () => {
    const calls = mockApi({
      'GET /artifacts/a1': makeArtifact(),
      'GET /artifacts/a1/versions': sampleVersions(),
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
      'POST /artifacts/a1/versions/manual': mkVer(6, { kind: 'manual', label: '上线封板' }),
      'PATCH /artifacts/a1/versions/v4': mkVer(4, { kind: 'manual', label: '二轮评审稿' }),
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

    // Open panel and rename manual version v4 inline.
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    fireEvent.click(within(panel).getByRole('button', { name: '重命名 初版评审' }))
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
    expect(await within(step1).findByText('确认还原到「初版评审」？')).toBeTruthy()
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
})
