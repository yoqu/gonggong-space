import type { ArtifactDto, DesignSystemDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import { focusArtifact, resetArtifacts } from '../src/features/artifacts/store'
import { deriveDesignTitle, ImportDesignDialog } from '../src/features/plugins/ImportDesignDialog'
import { resetTeamDesignSystems } from '../src/features/plugins/store'
import { realtime } from '../src/lib/realtime'
import { Toaster } from '../src/ui'
import { useToasts } from '../src/ui/toast'
import { versionAt } from './artifactFixtures'
import { apiError, type Call, mockApi } from './mockApi'

// R4 of docs/archive/2026-11/原型编辑器-Stitch对标-开发计划.md: the design-system panel (Stitch capability list §5).

const at = '2026-10-29T10:00:00Z'
const TOKENS = `/* generated from DESIGN.md */
:root {
  --color-primary: #155332;
  --color-on-primary: #FFFFFF;
  --color-background: #F5F5F7;
  --color-surface: #FFFFFF;
  --color-on-surface: #000000;
  --color-scrim: rgba(0, 0, 0, 0.55);
  --rounded-sm: 8px;
  --space-sm: 8px;
  --font-sans: "PingFang SC", -apple-system, "Helvetica Neue", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --text-title-md-size: 15px;
  --text-title-md-weight: 400;
  --text-title-md-leading: 21px;
}
.t-title-md { font-size: var(--text-title-md-size); }
`
const DESIGN = `---
version: alpha
name: 麓客+ 小程序
colors:
  primary: "#155332"
  surface: "#FFFFFF"
---

## 品牌色

<script>alert(1)</script>
`
const version = versionAt(at)
const manifest = {
  title: '读书会小程序',
  device: 'mobile' as const,
  entry: 'home',
  screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
}
const { files: _, ...head } = version(2)
const artifact = (o: Partial<ArtifactDto> = {}): ArtifactDto => ({
  id: 'a1',
  favorites: [],
  botId: null,
  groupId: 'g1',
  title: '读书会小程序',
  dir: 'design/app-screens-ab12',
  pluginId: 'p1',
  pluginVersionId: 'pv1',
  designSystemId: null,
  headVersionId: 'v2',
  head,
  manifest,
  undoVersionId: 'v1',
  redoVersionId: null,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  running: false,
  queued: false,
  queuedRunCount: 0,
  visibility: 'group',
  createdBy: null,
  kind: 'prototype',
  ...o,
})
const file = (path: string) => ({ path, hash: 'b'.repeat(64), size: 10 })
const routes = (o: Record<string, unknown> = {}) => ({
  'GET /artifacts/a1': artifact(),
  'GET /artifacts/a1/versions': [version(1), version(2)],
  'GET /artifacts/a1/versions/v2': {
    ...version(2, { files: [file('DESIGN.md'), file('tokens.css'), file('screens/home.html')] }),
    manifest,
    links: [],
  },
  'GET /artifacts/a1/files/tokens.css?version=v2': () => new Response(TOKENS),
  'GET /artifacts/a1/files/DESIGN.md?version=v2': () => new Response(DESIGN),
  'GET /artifacts/a1/design-systems': [
    {
      id: 'warm-reading',
      title: '暖色书房',
      description: '米色纸张与焦糖棕',
      swatches: ['#8C5835', '#F7F1EA'],
      category: 'app',
    },
  ],
  'POST /artifacts/a1/preview': { previewId: 'pw1', origin: 'https://a1.preview.test', url: '/x' },
  'POST /artifacts/a1/edits': artifact(),
  'POST /artifacts/a1/commands': { id: 'm1' },
  ...o,
})
const tab = { kind: 'artifact' as const, artifactId: 'a1', title: '读书会小程序' }

const openPanel = async () => {
  render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)
  await screen.findByTestId('art-design-system')
  fireEvent.click(tool())
  const panel = screen.getByRole('complementary', { name: '设计系统' })
  // DESIGN.md loaded: the name is in.
  await waitFor(() =>
    expect(within(panel).getByRole('textbox', { name: '设计系统名称' })).toHaveProperty(
      'value',
      '麓客+ 小程序',
    ),
  )
  return within(panel)
}
const toasts = () => useToasts.getState().items.map((i) => i.message)
const edits = (calls: Call[]) =>
  calls.filter((c) => c.method === 'POST' && c.path === '/artifacts/a1/edits').map((c) => c.body)
const value = (p: ReturnType<typeof within>, name: string) => p.getByRole('textbox', { name: `${name} 的值` })
const node = () => screen.getByTestId('art-design-system')
const tool = () =>
  within(screen.getByRole('toolbar', { name: '画布工具' })).getByRole('button', { name: '设计系统' })

class NoopSocket {
  close() {}
}
beforeEach(() => {
  localStorage.clear()
  resetArtifacts()
  resetTeamDesignSystems()
  vi.stubGlobal('WebSocket', NoopSocket)
  vi.spyOn(realtime, 'subscribe').mockImplementation(() => () => {})
  useWorkbench.setState({ groupId: 'g1', open: false, mode: 'split', previous: 'split', benches: {} })
  useWorkspace.setState({
    groups: [{ id: 'g1', botIds: ['b0', 'b1'] }] as never,
    bots: [
      { id: 'b0', name: '前端助手' },
      { id: 'b1', name: '设计助手' },
    ] as never,
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useWorkspace.setState({ groups: [], bots: [] })
})

describe('design-system panel', () => {
  it('opens from the toolbar, the canvas menu and the node, and the node shows the name', async () => {
    mockApi(routes())
    const p = await openPanel()
    expect(within(node()).getByRole('heading', { name: '麓客+ 小程序' })).toBeTruthy()
    expect(p.getByRole('radio', { name: '浅色' }).getAttribute('aria-checked')).toBe('true')
    expect(p.getByRole('button', { name: '保存' })).toHaveProperty('disabled', true)
    fireEvent.click(tool())
    expect(screen.queryByRole('complementary', { name: '设计系统' })).toBeNull()
    fireEvent.contextMenu(screen.getByTestId('art-plane'))
    const menu = screen.getByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: /设计系统/ }))
    expect(screen.getByRole('complementary', { name: '设计系统' })).toBeTruthy()
  })

  it('previews palette edits on the node and saves them as token ops with DESIGN.md mirrored', async () => {
    const calls = mockApi(routes())
    const p = await openPanel()
    fireEvent.change(value(p, '--color-surface'), { target: { value: '#101010' } })
    expect(node().style.getPropertyValue('--a-color-surface')).toBe('#101010')
    fireEvent.change(p.getByRole('spinbutton', { name: '--rounded-sm 的值' }), { target: { value: '12' } })
    fireEvent.blur(p.getByRole('spinbutton', { name: '--rounded-sm 的值' }))
    fireEvent.click(p.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(edits(calls)).toHaveLength(1))
    expect(edits(calls)[0]).toEqual({
      baseVersionId: 'v2',
      ops: [
        { kind: 'token', name: '--color-surface', value: '#101010' },
        { kind: 'token', name: '--rounded-sm', value: '12px' },
        {
          kind: 'file',
          path: 'DESIGN.md',
          content: DESIGN.replace('surface: "#FFFFFF"', 'surface: "#101010"'),
        },
      ],
    })
    // Over the canvas where it was done, not in the app's corner over the chat (P2-18).
    await waitFor(() => expect(screen.getByTestId('art-notice').textContent).toBe('设计系统已保存'))
    expect(toasts()).not.toContain('设计系统已保存')
  })

  it('writes the name into the front matter and edits DESIGN.md as a file op', async () => {
    const calls = mockApi(routes())
    const p = await openPanel()
    fireEvent.change(p.getByRole('textbox', { name: '设计系统名称' }), { target: { value: '暖色书房' } })
    expect(within(node()).getByRole('heading', { name: '暖色书房' })).toBeTruthy()
    fireEvent.click(p.getByRole('tab', { name: 'DESIGN.md' }))
    const source = p.getByRole('textbox', { name: 'DESIGN.md' }) as HTMLTextAreaElement
    expect(source.value).toContain('name: 暖色书房')
    fireEvent.change(source, { target: { value: `${source.value}\n## 文字\n` } })
    fireEvent.click(p.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(edits(calls)).toHaveLength(1))
    expect(edits(calls)[0]).toEqual({
      baseVersionId: 'v2',
      ops: [
        {
          kind: 'file',
          path: 'DESIGN.md',
          content: `${DESIGN.replace('name: 麓客+ 小程序', 'name: 暖色书房')}\n## 文字\n`,
        },
      ],
    })
  })

  it('derives dark neutrals from the seed, applies the seed’s primary roles, and picks font stacks', async () => {
    const calls = mockApi(routes())
    const p = await openPanel()
    fireEvent.click(p.getByRole('radio', { name: '深色' }))
    expect(p.getByText('推导')).toBeTruthy()
    const surface = (value(p, '--color-surface') as HTMLInputElement).value
    expect(surface).not.toBe('#FFFFFF')
    expect(node().style.getPropertyValue('--a-color-on-surface')).not.toBe('#000000')
    // Back to light restores the version's own neutrals.
    fireEvent.click(p.getByRole('radio', { name: '浅色' }))
    expect((value(p, '--color-surface') as HTMLInputElement).value).toBe('#FFFFFF')
    expect(p.queryByText('推导')).toBeNull()
    expect(p.getByRole('button', { name: '保存' })).toHaveProperty('disabled', true)

    // A valid seed applies at once (D04).
    fireEvent.change(p.getByRole('textbox', { name: '种子色十六进制' }), { target: { value: '#8C5835' } })
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#8c5835')
    expect((value(p, '--color-on-primary') as HTMLInputElement).value).toBe('#ffffff')

    fireEvent.click(p.getByRole('button', { name: '--font-sans 字体' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /思源宋体（衬线）/ }))
    fireEvent.click(p.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(edits(calls)).toHaveLength(1))
    const ops = (edits(calls)[0] as { ops: { kind: string; name?: string; value?: string }[] }).ops
    expect(ops.filter((o) => o.kind === 'token')).toEqual([
      { kind: 'token', name: '--color-primary', value: '#8c5835' },
      { kind: 'token', name: '--color-on-primary', value: '#ffffff' },
      {
        kind: 'token',
        name: '--font-sans',
        value: '"Source Han Serif SC", "Noto Serif SC", "Songti SC", serif',
      },
    ])
  })

  it('derives from the seed as it is typed, keeping colours set by hand', async () => {
    mockApi(routes())
    const p = await openPanel()
    const seed = p.getByRole('textbox', { name: '种子色十六进制' })
    expect(p.queryByRole('button', { name: '应用种子色' })).toBeNull()
    fireEvent.change(value(p, '--color-on-primary') as HTMLInputElement, { target: { value: '#EEEEEE' } })
    // Half-typed: nothing is derived yet.
    fireEvent.change(seed, { target: { value: '#8C58' } })
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#155332')
    fireEvent.change(seed, { target: { value: '#8C5835' } })
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#8c5835')
    expect(node().style.getPropertyValue('--a-color-primary')).toBe('#8c5835')
    expect((value(p, '--color-on-primary') as HTMLInputElement).value).toBe('#EEEEEE')
    // The next seed moves what the last one derived.
    fireEvent.change(seed, { target: { value: '#1E5AA8' } })
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#1e5aa8')
    expect((value(p, '--color-on-primary') as HTMLInputElement).value).toBe('#EEEEEE')
  })

  it('keeps the seed picked in DESIGN.md and shows it again, not the primary it derived (P2-05)', async () => {
    const calls = mockApi(
      routes({
        'GET /artifacts/a1/files/DESIGN.md?version=v2': () =>
          new Response(DESIGN.replace('name: 麓客+ 小程序', 'name: 麓客+ 小程序\nseed: "#7C3AED"')),
      }),
    )
    const p = await openPanel()
    const seed = p.getByRole('textbox', { name: '种子色十六进制' }) as HTMLInputElement
    expect(seed.value).toBe('#7C3AED')
    fireEvent.change(seed, { target: { value: '#8C5835' } })
    fireEvent.click(p.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(edits(calls)).toHaveLength(1))
    const md = (edits(calls)[0] as { ops: { path?: string; content?: string }[] }).ops.find(
      (o) => o.path === 'DESIGN.md',
    )
    expect(md?.content).toContain('seed: "#8C5835"')
    expect(md?.content).not.toContain('#7C3AED')
  })

  it('applies a preset only after confirming', async () => {
    const calls = mockApi(routes())
    const p = await openPanel()
    await waitFor(() => expect(p.getByRole('button', { name: '预设' })).toHaveProperty('disabled', false))
    fireEvent.click(p.getByRole('button', { name: '预设' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /暖色书房/ }))
    const dialog = screen.getByRole('alertdialog', { name: '要套用预设「暖色书房」吗？' })
    expect(within(dialog).getByText('套用预设会覆盖当前主题')).toBeTruthy()
    expect(edits(calls)).toHaveLength(0)
    const applyBtn = within(dialog).getByRole('button', { name: '套用' })
    expect(applyBtn.className).toContain('ui-btn--primary')
    expect(applyBtn.className).not.toContain('ui-btn--destructive')
    fireEvent.click(applyBtn)
    await waitFor(() =>
      expect(edits(calls)).toEqual([
        { baseVersionId: 'v2', ops: [{ kind: 'design-system', id: 'warm-reading' }] },
      ]),
    )
  })

  it('lists the design systems the group imported and hands one to the bot after confirming', async () => {
    const calls = mockApi(
      routes({
        'GET /groups/g1/design-systems': [
          {
            id: 'ds1',
            groupId: 'g1',
            title: 'AI Design',
            swatches: [],
            designMd: null,
            url: 'https://ai.example.com',
            repo: null,
            createdBy: 'u1',
            createdAt: '2026-11-09T00:00:00Z',
          },
        ],
      }),
    )
    const p = await openPanel()
    fireEvent.click(p.getByRole('button', { name: '预设' }))
    expect(screen.getByText('本群导入')).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: /AI Design/ }))
    const dialog = screen.getByRole('alertdialog', { name: '要让 设计助手 套用「AI Design」吗？' })
    expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/commands')).toBe(false)
    const handoffBtn = within(dialog).getByRole('button', { name: '交给 AI' })
    expect(handoffBtn.className).toContain('ui-btn--primary')
    expect(handoffBtn.className).not.toContain('ui-btn--destructive')
    fireEvent.click(handoffBtn)
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/artifacts/a1/commands')?.body,
      ).toMatchObject({
        command: 'apply-design-system',
        designSystemId: 'ds1',
      }),
    )
  })

  it('imports a design from the preset menu, then offers to hand it to the bot', async () => {
    const ds = {
      id: 'ds2',
      groupId: 'g1',
      title: 'ai.example.com',
      swatches: [],
      designMd: null,
      url: 'https://ai.example.com',
      repo: null,
      createdBy: 'u1',
      createdAt: '2026-11-09T00:00:00Z',
    }
    const calls = mockApi(
      routes({ 'GET /groups/g1/design-systems': [], 'POST /groups/g1/design-systems': ds }),
    )
    const p = await openPanel()
    fireEvent.click(p.getByRole('button', { name: '预设' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /导入我的设计/ }))
    const dialog = screen.getByRole('dialog', { name: '导入我的设计' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: /参考网站/ }), {
      target: { value: 'https://ai.example.com' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '导入' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/groups/g1/design-systems')?.body).toEqual({
        url: 'https://ai.example.com',
      }),
    )
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
  })

  it('saves, then asks the bot that made the screens to apply the design system', async () => {
    const calls = mockApi(routes())
    const p = await openPanel()
    fireEvent.change(value(p, '--color-primary'), { target: { value: '#8C5835' } })
    fireEvent.click(p.getByRole('button', { name: '保存并让 AI 统一' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/commands')).toBe(true),
    )
    // The preview and the 画布 AI 对话 root come with the tab, not with saving.
    const posts = calls.filter(
      (c) => c.method === 'POST' && c.path !== '/artifacts/a1/preview' && c.path !== '/artifacts/a1/chat',
    )
    expect(posts.map((c) => c.path)).toEqual(['/artifacts/a1/edits', '/artifacts/a1/commands'])
    expect(posts[1]?.body).toEqual({ command: 'apply-design-system', botId: 'b1' })
    // Over the canvas where it was done, not in the app's corner over the chat (P2-18).
    await waitFor(() =>
      expect(screen.getByTestId('art-notice').textContent).toBe('已让 设计助手 按设计系统统一所有页面'),
    )
    expect(toasts()).not.toContain('已让 设计助手 按设计系统统一所有页面')
  })

  it('keeps the draft on a 409 and lets the member discard it', async () => {
    const calls = mockApi(
      routes({ 'POST /artifacts/a1/edits': () => apiError(409, 'conflict', '不是最新版本') }),
    )
    const p = await openPanel()
    fireEvent.change(value(p, '--color-primary'), { target: { value: '#8C5835' } })
    fireEvent.click(p.getByRole('button', { name: '保存并让 AI 统一' }))
    expect(await p.findByText(/产物已有新版本，和你的改动冲突/)).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/a1/commands')).toBe(false)
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#8C5835')
    fireEvent.click(p.getByRole('button', { name: '放弃改动' }))
    expect((value(p, '--color-primary') as HTMLInputElement).value).toBe('#155332')
  })

  it('asks before closing with unsaved changes', async () => {
    mockApi(routes())
    const p = await openPanel()
    fireEvent.change(value(p, '--color-primary'), { target: { value: '#8C5835' } })
    fireEvent.click(p.getByRole('button', { name: '关闭' }))
    let dialog = screen.getByRole('alertdialog', { name: '要放弃未保存的设计系统改动吗？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }))
    expect(screen.getByRole('complementary', { name: '设计系统' })).toBeTruthy()
    // The toolbar toggle and switching panels ask too.
    fireEvent.click(screen.getByRole('button', { name: '收藏' }))
    dialog = screen.getByRole('alertdialog', { name: '要放弃未保存的设计系统改动吗？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃改动' }))
    expect(screen.queryByRole('complementary', { name: '设计系统' })).toBeNull()
    expect(screen.getByRole('complementary', { name: '收藏' })).toBeTruthy()
    expect(node().style.getPropertyValue('--a-color-primary')).toBe('#155332')
  })

  it('stays editable while the AI is running', async () => {
    mockApi(routes({ 'GET /artifacts/a1': artifact({ running: true }) }))
    const p = await openPanel()
    expect(value(p, '--color-primary')).toHaveProperty('disabled', false)
    expect(p.queryByText('查看历史版本时只读')).toBeNull()
  })

  it('is read-only on a past version, with DESIGN.md rendered safely', async () => {
    mockApi(
      routes({
        'GET /artifacts/a1/versions/v1': {
          ...version(1, { files: [file('DESIGN.md'), file('tokens.css'), file('screens/home.html')] }),
          manifest,
          links: [],
        },
        'GET /artifacts/a1/files/tokens.css?version=v1': () => new Response(TOKENS),
        'GET /artifacts/a1/files/DESIGN.md?version=v1': () => new Response(DESIGN),
      }),
    )
    render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)
    await screen.findByTestId('art-design-system')
    act(() => {
      focusArtifact('a1', { versionId: 'v1' })
    })
    await screen.findByText('正在查看 v1（只读）')
    fireEvent.click(tool())
    const p = within(screen.getByRole('complementary', { name: '设计系统' }))
    await waitFor(() => expect(p.getByText('查看历史版本时只读')).toBeTruthy())
    expect(value(p, '--color-primary')).toHaveProperty('disabled', true)
    expect(p.getByRole('button', { name: '保存' })).toHaveProperty('disabled', true)
    expect(p.getByRole('button', { name: '保存并让 AI 统一' })).toHaveProperty('disabled', true)
    expect(p.getByRole('textbox', { name: '种子色十六进制' })).toHaveProperty('disabled', true)
    fireEvent.click(p.getByRole('tab', { name: 'DESIGN.md' }))
    expect(p.queryByRole('textbox', { name: 'DESIGN.md' })).toBeNull()
    expect(p.getByRole('heading', { name: '品牌色' })).toBeTruthy()
    expect(document.querySelector('.art-dsp script')).toBeNull()
    await act(async () => {})
  })

  it('shows built-in presets, team design systems, and team import on an empty standalone prototype before v1', async () => {
    const emptyArt = artifact({
      headVersionId: null,
      head: null,
      manifest: null,
      groupId: 'ws-1',
      groupKind: 'works',
      designSystemId: null,
    })
    const teamDs = {
      id: 'tds1',
      teamId: 't1',
      groupId: null,
      title: '麓湖水岸',
      description: '团队品牌规范',
      swatches: ['#155332', '#FFFFFF'],
      designMd: DESIGN,
      tokensCss: TOKENS,
      url: null,
      repo: null,
      createdBy: 'u1',
      createdAt: at,
      updatedAt: at,
    }
    const importedDs = {
      ...teamDs,
      id: 'tds2',
      title: 'brand.example.com',
      swatches: [],
      designMd: null,
      tokensCss: null,
      url: 'https://brand.example.com',
    }
    const calls = mockApi({
      'GET /artifacts/a1': emptyArt,
      'GET /artifacts/a1/versions': [],
      'GET /artifacts/a1/design-systems': [
        {
          id: 'warm-reading',
          title: '暖色书房',
          description: '米色纸张与焦糖棕',
          swatches: ['#8C5835', '#F7F1EA'],
          category: '风格',
        },
      ],
      'GET /design-systems': { presets: [], team: [teamDs], legacyGroups: [] },
      'PUT /artifacts/a1/design-system': (body: { designSystemId: string | null }) => ({
        ...emptyArt,
        designSystemId: body.designSystemId,
      }),
      'POST /design-systems': importedDs,
    })
    render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)
    fireEvent.click(await screen.findByRole('button', { name: '设计系统' }))
    const panel = screen.getByRole('complementary', { name: '设计系统' })
    const p = within(panel)
    expect(await p.findByRole('button', { name: /暖色书房/ })).toBeTruthy()
    expect(p.getByRole('button', { name: /麓湖水岸/ })).toBeTruthy()

    // Selecting a built-in preset persists it via PUT /artifacts/:id/design-system.
    fireEvent.click(p.getByRole('button', { name: /暖色书房/ }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT' && c.path === '/artifacts/a1/design-system')?.body).toEqual(
        {
          designSystemId: 'warm-reading',
        },
      ),
    )

    // Importing on a standalone works artifact posts to team library (/design-systems), never /groups/...
    fireEvent.click(p.getByRole('button', { name: '导入' }))
    const dialog = screen.getByRole('dialog', { name: '导入我的设计' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: /参考网站/ }), {
      target: { value: 'https://brand.example.com' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '导入' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/design-systems')?.body).toEqual({
        url: 'https://brand.example.com',
      }),
    )
    expect(calls.some((c) => c.path.includes('/groups/ws-1/design-systems'))).toBe(false)
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path === '/artifacts/a1/design-system').at(-1)?.body,
      ).toEqual({ designSystemId: 'team:tds2' }),
    )
  })

  it('saves the current design system to the team library from the preset menu', async () => {
    const saved = {
      id: 'tds9',
      teamId: 't1',
      groupId: null,
      title: '麓客+ 小程序',
      description: '',
      swatches: ['#155332'],
      designMd: DESIGN,
      tokensCss: TOKENS,
      url: null,
      repo: null,
      createdBy: 'u1',
      createdAt: at,
      updatedAt: at,
    }
    const calls = mockApi(routes({ 'POST /design-systems': saved }))
    const p = await openPanel()
    fireEvent.click(p.getByRole('button', { name: '预设' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '保存到团队设计系统' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/design-systems')?.body).toMatchObject({
        title: '麓客+ 小程序',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('art-notice').textContent).toBe('已保存到团队设计系统「麓客+ 小程序」'),
    )
  })

  it('shows a spinner while DESIGN.md loads, spins only the clicked save button, and retries non-conflict save errors', async () => {
    let releaseMd!: (res: Response) => void
    let failEdit = true
    let releaseEdit!: () => void
    mockApi(
      routes({
        'GET /artifacts/a1/files/DESIGN.md?version=v2': () =>
          new Promise<Response>((r) => {
            releaseMd = r
          }),
        'POST /artifacts/a1/edits': () => {
          if (failEdit) return apiError(500, 'err', '保存失败')
          return new Promise<ArtifactDto>((r) => {
            releaseEdit = () => r(artifact())
          })
        },
      }),
    )
    render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)
    await screen.findByTestId('art-design-system')
    fireEvent.click(tool())
    const panel = screen.getByRole('complementary', { name: '设计系统' })
    expect(within(panel).getByRole('status', { name: '加载中' })).toBeTruthy()
    releaseMd(new Response(DESIGN))
    const p = within(panel)
    await waitFor(() =>
      expect(p.getByRole('textbox', { name: '设计系统名称' })).toHaveProperty('value', '麓客+ 小程序'),
    )

    fireEvent.change(value(p, '--color-primary'), { target: { value: '#8C5835' } })
    const saveBtn = p.getByRole('button', { name: '保存' })
    const applyBtn = p.getByRole('button', { name: '保存并让 AI 统一' })
    fireEvent.click(saveBtn)
    const alert = await p.findByRole('alert')
    expect(alert.textContent).toContain('保存失败')
    failEdit = false
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(saveBtn.getAttribute('aria-busy')).toBe('true'))
    expect(applyBtn.getAttribute('aria-busy')).toBeNull()
    releaseEdit()
    await waitFor(() => expect(saveBtn.getAttribute('aria-busy')).toBeNull())
  })

  it('guards ManageDesignSystemsButton when dirty, surfaces loadPresets error, and drops post-v1 picker hint', async () => {
    function Where() {
      const l = useLocation()
      return <div data-testid="ds-where">{l.pathname + l.search}</div>
    }
    let failPresets = true
    mockApi(
      routes({
        'GET /artifacts/a1/design-systems': () => {
          if (failPresets) return apiError(500, 'err', '预设加载失败')
          return [
            {
              id: 'warm-reading',
              title: '暖色书房',
              description: '米色纸张与焦糖棕',
              swatches: ['#8C5835', '#F7F1EA'],
              category: 'app',
            },
          ]
        },
      }),
    )
    render(
      <MemoryRouter initialEntries={['/g/g1']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <ArtifactTab tab={tab} tabKey="artifact:a1" active />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    )
    await screen.findByTestId('art-design-system')
    fireEvent.click(tool())
    const p = within(screen.getByRole('complementary', { name: '设计系统' }))
    await waitFor(() =>
      expect(p.getByRole('textbox', { name: '设计系统名称' })).toHaveProperty('value', '麓客+ 小程序'),
    )
    const presetAlert = await p.findByRole('alert')
    expect(presetAlert.textContent).toContain('预设加载失败')
    failPresets = false
    fireEvent.click(within(presetAlert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(p.queryByText('预设加载失败')).toBeNull())

    // Dirty draft guards ManageDesignSystemsButton before navigating away.
    fireEvent.change(value(p, '--color-primary'), { target: { value: '#8C5835' } })
    fireEvent.click(p.getByRole('button', { name: '管理' }))
    const guard = await screen.findByRole('alertdialog', { name: '要放弃未保存的设计系统改动吗？' })
    fireEvent.click(within(guard).getByRole('button', { name: '继续编辑' }))
    expect(screen.getByTestId('ds-where').textContent).toBe('/g/g1')
    fireEvent.click(p.getByRole('button', { name: '管理' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '放弃改动' }))
    await waitFor(() =>
      expect(screen.getByTestId('ds-where').textContent).toBe('/works?section=design-systems'),
    )

    // Post-v1 artifact without tokens.css renders DesignSystemPicker without the redundant post-v1 footer hint.
    resetArtifacts()
    mockApi(
      routes({
        'GET /artifacts/a1/versions/v2': {
          ...version(2, { files: [file('screens/home.html')] }),
          manifest,
          links: [],
        },
      }),
    )
    render(
      <MemoryRouter>
        <ArtifactTab tab={tab} tabKey="artifact:a1" active />
      </MemoryRouter>,
    )
    const toolBtns = await screen.findAllByRole('button', { name: '设计系统' })
    fireEvent.click(toolBtns.at(-1)!)
    expect(screen.queryByText('套用预设或导入设计系统后，可直接在此微调色板、字体与圆角。')).toBeNull()
  })
})

describe('A-03 ImportDesignDialog deriveDesignTitle & duplicate detection', () => {
  const existingTeamDs = (o: Partial<DesignSystemDto> = {}): DesignSystemDto => ({
    id: 'tds1',
    teamId: 't1',
    groupId: null,
    title: '麓湖水岸',
    description: '团队品牌规范',
    swatches: ['#155332'],
    designMd: null,
    tokensCss: null,
    url: null,
    repo: null,
    createdBy: 'u1',
    createdAt: at,
    updatedAt: at,
    ...o,
  })

  it('derives title matching server designSystems.ts precedence', () => {
    expect(
      deriveDesignTitle({
        title: `  ${'A'.repeat(70)}  `,
        designMd: '---\nname: MD Name\n---\n',
        url: 'https://example.com',
        repo: 'owner/repo',
      }),
    ).toBe('A'.repeat(60))
    expect(
      deriveDesignTitle({
        designMd: '---\nname: "暖色书房"\n---\n# Fallback',
        url: 'https://example.com',
        repo: 'owner/repo',
      }),
    ).toBe('暖色书房')
    expect(deriveDesignTitle({ designMd: '# 极简品牌\n正文', url: 'https://example.com' })).toBe('极简品牌')
    expect(deriveDesignTitle({ url: 'brand.example.com/path' })).toBe('brand.example.com')
    expect(deriveDesignTitle({ repo: 'https://github.com/org/ui-kit.git/' })).toBe('ui-kit')
    expect(deriveDesignTitle({})).toBe('')
  })

  it('shows overwrite action when creator/admin hits duplicate team title and executes PATCH only on overwrite click', async () => {
    useSession.setState({
      user: { id: 'u1', name: '姜维川', role: 'member' } as UserDto,
      tenancy: null,
      status: 'ready',
    })
    const updated = existingTeamDs({ title: '麓湖水岸', url: 'https://new.example.com' })
    const calls = mockApi({
      'GET /design-systems': { presets: [], team: [], legacyGroups: [] },
      'PATCH /design-systems/tds1': updated,
      'POST /design-systems': existingTeamDs({ id: 'tds-new' }),
    })
    const onImported = vi.fn()
    render(
      <>
        <Toaster />
        <ImportDesignDialog
          scope="team"
          existingTeam={[existingTeamDs({ createdBy: 'u1' })]}
          onClose={() => {}}
          onImported={onImported}
        />
      </>,
    )

    const dlg = screen.getByRole('dialog', { name: '导入我的设计' })
    fireEvent.change(within(dlg).getByLabelText('设计系统名称'), { target: { value: '  麓湖水岸  ' } })
    fireEvent.change(within(dlg).getByLabelText('参考网站'), { target: { value: 'new.example.com' } })

    expect(
      await within(dlg).findByText('团队已有同名设计系统「麓湖水岸」，可直接覆盖或改名新建。'),
    ).toBeTruthy()
    // Primary Import is disabled while duplicate name with overwrite permission is active.
    expect((within(dlg).getByRole('button', { name: '导入' }) as HTMLButtonElement).disabled).toBe(true)

    const overwriteBtn = within(dlg).getByRole('button', { name: '覆盖同名设计系统' })
    fireEvent.click(overwriteBtn)

    // Clicking overwrite opens confirmation dialog first instead of immediately replacing existing content.
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    const confirmOverwrite = await screen.findByRole('alertdialog')
    expect(within(confirmOverwrite).getByText('要覆盖团队设计系统「麓湖水岸」吗？')).toBeTruthy()
    fireEvent.click(within(confirmOverwrite).getByRole('button', { name: '确认覆盖' }))

    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: '/design-systems/tds1',
        body: {
          title: '麓湖水岸',
          description: '',
          designMd: null,
          tokensCss: null,
          url: 'https://new.example.com',
          repo: null,
        },
      }),
    )
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    expect(onImported).toHaveBeenCalledWith(updated, { overwritten: true })
    expect(useToasts.getState().items.map((x) => x.message)).toContain('已覆盖团队设计系统「麓湖水岸」')
  })

  it('shows non-blocking warning without overwrite button when member lacks edit permission, and keeps POST create working', async () => {
    useSession.setState({
      user: { id: 'u2', name: '李四', role: 'member' } as UserDto,
      tenancy: null,
      status: 'ready',
    })
    const created = existingTeamDs({ id: 'tds-dup', createdBy: 'u2' })
    const calls = mockApi({
      'GET /design-systems': { presets: [], team: [], legacyGroups: [] },
      'POST /design-systems': created,
    })
    const onImported = vi.fn()
    render(
      <ImportDesignDialog
        scope="team"
        existingTeam={[existingTeamDs({ createdBy: 'u1', title: 'Brand.Example.Com' })]}
        onClose={() => {}}
        onImported={onImported}
      />,
    )

    const dlg = screen.getByRole('dialog', { name: '导入我的设计' })
    fireEvent.change(within(dlg).getByLabelText('参考网站'), {
      target: { value: 'https://brand.example.com' },
    })

    expect(
      await within(dlg).findByText('团队已有同名设计系统「Brand.Example.Com」，建议换个名称以免混淆。'),
    ).toBeTruthy()
    expect(within(dlg).queryByRole('button', { name: '覆盖同名设计系统' })).toBeNull()

    fireEvent.click(within(dlg).getByRole('button', { name: '导入' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/design-systems',
        body: { url: 'https://brand.example.com' },
      }),
    )
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    expect(onImported).toHaveBeenCalledWith(created)
  })
})
