import type {
  InstallableDto,
  InstallDto,
  ListingSummary,
  PluginListDto,
  RepoDto,
  TeamDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { InstallList } from '../src/features/market/InstallList'
import { ReasonDialog } from '../src/features/market/ReasonDialog'
import { SettingsDialog } from '../src/features/settings/SettingsDialog'
import { TeamManage } from '../src/features/teams/TeamManagePage'
import { apiError, mockApi } from './mockApi'

const listing = (o: Partial<ListingSummary> = {}): ListingSummary => ({
  id: 'l1',
  type: 'skill',
  name: 'review-pr',
  title: 'review-pr',
  description: '按团队规范审查 diff',
  layer: 'team',
  status: 'listed',
  versionId: 'pv3',
  revision: 3,
  ...o,
})

const install = (o: Partial<InstallDto> = {}): InstallDto => ({
  listing: listing(),
  scope: 'group',
  enabled: true,
  pinVersionId: null,
  resolvedVersionId: 'pv3',
  resolvedRevision: 3,
  banReason: null,
  updatedBy: '陈晨',
  updatedAt: new Date().toISOString(),
  ...o,
})

const installs: InstallDto[] = [
  install(),
  install({
    listing: listing({
      id: 'l2',
      type: 'plugin',
      name: 'slides',
      title: '幻灯片',
      layer: 'platform',
      status: 'unlisted',
    }),
    pinVersionId: 'pv1',
    resolvedVersionId: 'pv1',
    resolvedRevision: 1,
    enabled: false,
  }),
  install({
    listing: listing({ id: 'l3', name: 'old-skill', title: 'old-skill', status: 'banned' }),
    banReason: '含恶意脚本',
  }),
  install({
    listing: listing({ id: 'l6', name: 'lint', title: 'lint', versionId: 'pv7', revision: 5 }),
    pinVersionId: 'pv4',
    resolvedVersionId: 'pv4',
    resolvedRevision: 4,
  }),
]

const installable: InstallableDto[] = [
  listing({
    id: 'l4',
    name: 'lint-fix',
    title: 'lint-fix',
    layer: 'platform',
    versionId: 'pv9',
    revision: 2,
  }),
  listing({ id: 'l5', type: 'plugin', name: 'deck', title: '演示文稿', layer: 'group' }),
]

const row = (name: string) => screen.getByText(name).closest('.cfg__item') as HTMLElement

beforeEach(() => {
  localStorage.setItem('gg.locale', 'zh')
})
afterEach(() => vi.unstubAllGlobals())

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

describe('InstallList', () => {
  it('lists the scope installs: type, layer, version policy and status', async () => {
    mockApi({ 'GET /groups/g1/installs': installs })
    render(<InstallList base="/groups/g1" />)
    const review = await screen.findByText('review-pr')
    const r = review.closest('.cfg__item') as HTMLElement
    expect(within(r).getByText('Skill')).toBeTruthy()
    expect(within(r).getByText('团队层')).toBeTruthy()
    expect(within(r).getByText('跟随最新 · r3')).toBeTruthy()
    const slides = row('幻灯片')
    expect(within(slides).getByText('插件')).toBeTruthy()
    expect(within(slides).getByText('平台层')).toBeTruthy()
    expect(within(slides).getByText('锁定 r1')).toBeTruthy()
    expect(within(slides).getByText('已下架')).toBeTruthy()
    expect(within(slides).getByText('已下架：继续使用 r1，不会再有新版本')).toBeTruthy()
    const old = row('old-skill')
    expect(within(old).getByText('已封禁')).toBeTruthy()
    expect(within(old).getByText('封禁原因：含恶意脚本。下一轮起停止加载，建议移除')).toBeTruthy()
    expect(within(row('lint')).getByText('有新版本 r5')).toBeTruthy()
    expect(within(r).queryByText(/有新版本/)).toBeNull()
    expect(within(slides).getByRole('switch', { name: '启用 幻灯片' })).toHaveProperty('checked', false)
  })

  it('toggles an install, keeping its version policy', async () => {
    const calls = mockApi({
      'GET /teams/t1/installs': installs,
      'PUT /teams/t1/installs/l2': (body: unknown) => ({ ...installs[1], ...(body as object) }),
    })
    render(<InstallList base="/teams/t1" />)
    fireEvent.click(await screen.findByRole('switch', { name: '启用 幻灯片' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ enabled: true, pinVersionId: 'pv1' })
  })

  it('upgrades a pinned install to the latest version, staying pinned', async () => {
    const calls = mockApi({
      'GET /groups/g1/installs': installs,
      'PUT /groups/g1/installs/l6': (body: unknown) => ({ ...installs[3], ...(body as object) }),
    })
    render(<InstallList base="/groups/g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '升级到 r5' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ enabled: true, pinVersionId: 'pv7' }),
    )
  })

  it('offers removing a banned install', async () => {
    const calls = mockApi({ 'GET /groups/g1/installs': installs, 'DELETE /groups/g1/installs/l3': undefined })
    render(<InstallList base="/groups/g1" />)
    await screen.findByText('old-skill')
    fireEvent.click(within(row('old-skill')).getByRole('button', { name: '移除' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/groups/g1/installs/l3')).toBe(true))
  })

  it('searches the importable listings by name or description', async () => {
    mockApi({ 'GET /groups/g1/installs': [], 'GET /groups/g1/installable': installable })
    render(<InstallList base="/groups/g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '从已有条目引入…' }))
    const dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    expect(await within(dialog).findAllByText('按团队规范审查 diff')).toHaveLength(2)
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索条目' }), {
      target: { value: '演示' },
    })
    expect(within(dialog).queryByRole('radio', { name: /lint-fix/ })).toBeNull()
    expect(within(dialog).getByRole('radio', { name: /演示文稿/ })).toBeTruthy()
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索条目' }), {
      target: { value: '没有这个' },
    })
    expect(within(dialog).getByText('没有匹配的条目')).toBeTruthy()
  })

  it('removes an install after confirmation', async () => {
    const calls = mockApi({ 'GET /groups/g1/installs': installs, 'DELETE /groups/g1/installs/l1': undefined })
    render(<InstallList base="/groups/g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '移除 review-pr' }))
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '移除' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.path === '/groups/g1/installs/l1')).toBe(true),
    )
  })

  it('imports a listing following the latest version by default, or pinned to the current one', async () => {
    const calls = mockApi({
      'GET /teams/t1/repos/r1/installs': [],
      'GET /teams/t1/repos/r1/installable': installable,
      'PUT /teams/t1/repos/r1/installs/l4': install({ listing: installable[0] }),
      'PUT /teams/t1/repos/r1/installs/l5': install({ listing: installable[1] }),
    })
    render(<InstallList base="/teams/t1/repos/r1" />)
    fireEvent.click(await screen.findByRole('button', { name: '从已有条目引入…' }))
    let dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    fireEvent.click(await within(dialog).findByRole('radio', { name: /lint-fix/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '引入' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.path === '/teams/t1/repos/r1/installs/l4')?.body).toEqual({
      enabled: true,
      pinVersionId: null,
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '从已有条目引入' })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '从已有条目引入…' }))
    dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    fireEvent.click(await within(dialog).findByRole('radio', { name: /演示文稿/ }))
    fireEvent.click(within(dialog).getByRole('radio', { name: /锁定当前版本/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '引入' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/teams/t1/repos/r1/installs/l5')?.body).toEqual({
        enabled: true,
        pinVersionId: 'pv3',
      }),
    )
  })

  it('shows the server message on a 409 conflict', async () => {
    mockApi({
      'GET /groups/g1/installs': [],
      'GET /groups/g1/installable': installable,
      'PUT /groups/g1/installs/l4': apiError(409, 'conflict', '同名 Skill 已存在'),
    })
    render(<InstallList base="/groups/g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '从已有条目引入…' }))
    const dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    fireEvent.click(await within(dialog).findByRole('radio', { name: /lint-fix/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '引入' }))
    expect(await within(dialog).findByText('同名 Skill 已存在')).toBeTruthy()
  })

  it('marks importable listings whose name is taken here, and opens one in the market', async () => {
    mockApi({
      'GET /groups/g1/installs': [],
      'GET /groups/g1/installable': [{ ...installable[0]!, nameTaken: true }, installable[1]!],
    })
    const onLeave = vi.fn((go: () => void) => go())
    function At() {
      const l = useLocation()
      return <div data-testid="at">{l.pathname + l.search}</div>
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <InstallList base="/groups/g1" onLeave={onLeave} />
        <At />
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '从已有条目引入…' }))
    const dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    const lint = (await within(dialog).findByRole('radio', { name: /lint-fix/ })) as HTMLButtonElement
    expect(lint.disabled).toBe(true)
    expect(within(dialog).getByText('同名冲突')).toBeTruthy()
    expect(within(dialog).getByText(/标「同名冲突」的条目与这里已有的 Skill 同名/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('radio', { name: /演示文稿/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '在市场中查看详情' }))
    expect(screen.getByTestId('at').textContent).toBe('/market?listing=l5')
    expect(onLeave).toHaveBeenCalled()
  })

  it('is read-only: no switch, remove or import', async () => {
    mockApi({ 'GET /groups/g1/installs': installs })
    render(<InstallList base="/groups/g1" readOnly />)
    await screen.findByText('review-pr')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '从已有条目引入…' })).toBeNull()
    expect(within(row('幻灯片')).getByText('已停用')).toBeTruthy()
  })

  it('shows spinner while loading, retryable alert on error without empty card, and per-id locks without reload on put failure', async () => {
    let failLoad = true
    let releaseLoad = () => {}
    let loadGate = new Promise<void>((r) => {
      releaseLoad = r
    })
    let releasePut = () => {}
    const putGate = new Promise<void>((r) => {
      releasePut = r
    })
    const calls = mockApi({
      'GET /groups/g1/installs': async () => {
        await loadGate
        return failLoad ? apiError(500, 'internal', '拉取失败') : installs
      },
      'PUT /groups/g1/installs/l6': async () => {
        await putGate
        return installs[3]
      },
      'PUT /groups/g1/installs/l2': apiError(500, 'internal', '切换失败'),
    })

    const { container } = render(<InstallList base="/groups/g1" />)
    expect(screen.getByRole('status', { name: '加载中' })).toBeTruthy()
    expect(container.querySelector('.ui-group')).toBeNull()

    releaseLoad()
    expect(await screen.findByText('拉取失败')).toBeTruthy()
    expect(container.querySelector('.ui-group')).toBeNull()
    expect(screen.queryByRole('status', { name: '加载中' })).toBeNull()

    failLoad = false
    loadGate = new Promise<void>((r) => {
      releaseLoad = r
    })
    const retryBtn = screen.getByRole('button', { name: '重试' }) as HTMLButtonElement
    fireEvent.click(retryBtn)
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')
    releaseLoad()
    await screen.findByText('lint')

    const lintRow = row('lint')
    const upgradeBtn = within(lintRow).getByRole('button', { name: '升级到 r5' }) as HTMLButtonElement
    const lintSwitch = within(lintRow).getByRole('switch', { name: '启用 lint' }) as HTMLInputElement
    const slidesSwitch = within(row('幻灯片')).getByRole('switch', {
      name: '启用 幻灯片',
    }) as HTMLInputElement
    fireEvent.click(upgradeBtn)
    expect(upgradeBtn.disabled).toBe(true)
    expect(upgradeBtn.getAttribute('aria-busy')).toBe('true')
    expect(lintSwitch.disabled).toBe(true)
    expect(slidesSwitch.disabled).toBe(false)

    // Failing PUT on another row must not trigger a GET reload.
    const getsBeforeFail = calls.filter((c) => c.method === 'GET').length
    fireEvent.click(slidesSwitch)
    await waitFor(() => expect(calls.some((c) => c.path === '/groups/g1/installs/l2')).toBe(true))
    expect(calls.filter((c) => c.method === 'GET').length).toBe(getsBeforeFail)

    releasePut()
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBe(getsBeforeFail + 1))
  })

  it('ImportDialog retries load errors, prevents installing hidden items, clears submit error on pick, and locks while busy', async () => {
    let failLoad = true
    let releaseSubmit = () => {}
    const submitGate = new Promise<void>((r) => {
      releaseSubmit = r
    })
    const calls = mockApi({
      'GET /groups/g1/installs': [],
      'GET /groups/g1/installable': () =>
        failLoad ? apiError(500, 'internal', '列表加载失败') : installable,
      'PUT /groups/g1/installs/l4': apiError(409, 'conflict', '同名冲突错误'),
      'PUT /groups/g1/installs/l5': async () => {
        await submitGate
        return install({ listing: installable[1] })
      },
    })
    render(<InstallList base="/groups/g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '从已有条目引入…' }))
    const dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    expect(await within(dialog).findByText('列表加载失败')).toBeTruthy()
    failLoad = false
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))

    // Pick l4, then filter it out: hidden item must not be installable.
    fireEvent.click(await within(dialog).findByRole('radio', { name: /lint-fix/ }))
    const importBtn = within(dialog).getByRole('button', { name: '引入' }) as HTMLButtonElement
    expect(importBtn.disabled).toBe(false)
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索条目' }), {
      target: { value: '演示' },
    })
    expect(importBtn.disabled).toBe(true)

    // Clear search, trigger submit error on l4, then pick l5: submit error clears.
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索条目' }), { target: { value: '' } })
    fireEvent.click(importBtn)
    expect(await within(dialog).findByText('同名冲突错误')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('radio', { name: /演示文稿/ }))
    expect(within(dialog).queryByText('同名冲突错误')).toBeNull()

    // Lock dialog while submitting l5.
    const cancelBtn = within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement
    fireEvent.click(importBtn)
    expect(importBtn.getAttribute('aria-busy')).toBe('true')
    expect(cancelBtn.disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: '从已有条目引入' })).toBeTruthy()
    fireEvent.click(importBtn)
    expect(calls.filter((c) => c.path === '/groups/g1/installs/l5')).toHaveLength(1)

    releaseSubmit()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '从已有条目引入' })).toBeNull())
  })
})

describe('team settings · repos', () => {
  const team: TeamDto = {
    id: 't1',
    name: '支付组',
    avatar: null,
    role: 'admin',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    unread: 0,
  }
  const repo: RepoDto = {
    id: 'r1',
    key: 'git.example.com/pay/core',
    url: 'https://git.example.com/pay/core.git',
    name: 'core',
    lastBranch: 'main',
    lastUsedAt: '2026-01-01T00:00:00Z',
    groups: 2,
    mine: true,
    localPaths: [],
  }

  it('lists the team repos and opens one repo installs', async () => {
    mockApi({ 'GET /teams/t1/repos': [repo], 'GET /teams/t1/repos/r1/installs': installs })
    useSession.setState({ status: 'ready' })
    render(<TeamManage team={team} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '仓库' }))
    fireEvent.click(await screen.findByRole('button', { name: '展开 core' }))
    expect(await screen.findByText('review-pr')).toBeTruthy()
  })

  it('lists the team pending reviews under 待审核', async () => {
    const calls = mockApi({ 'GET /market/reviews?teamId=t1': [] })
    render(<TeamManage team={team} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '待审核' }))
    expect(await screen.findByText('没有待审核的版本')).toBeTruthy()
    expect(calls.some((c) => c.path === '/market/reviews?teamId=t1')).toBe(true)
  })

  it('shows the team plugin list with upload, a link to pending reviews and a way to the market', async () => {
    mockApi({
      'GET /teams/t1/plugin-list': {
        items: [
          {
            key: 'skill:review-pr',
            kind: 'skill',
            name: 'review-pr',
            title: 'review-pr',
            description: '按团队规范审查 diff',
            listingId: 'l1',
            skillId: null,
            icon: null,
            category: null,
            source: 'market',
            enabled: true,
            canToggle: true,
            banReason: null,
            unsupported: [],
            todo: null,
            actions: ['detail', 'remove'],
          },
        ],
        reviews: 2,
      } satisfies PluginListDto,
      'GET /market/reviews?teamId=t1': [],
    })
    const onClose = vi.fn()
    render(
      <MemoryRouter initialEntries={['/']}>
        <TeamManage team={team} onClose={onClose} />
        <Where />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件' }))
    expect(await screen.findByText('review-pr')).toBeTruthy()
    expect(screen.getByRole('switch', { name: '开启 review-pr' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '上传' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '2 个待审核 → 去处理' }))
    expect(await screen.findByText('没有待审核的版本')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '插件' }))
    fireEvent.click(await screen.findByRole('button', { name: '从市场添加' }))
    expect(screen.getByTestId('where').textContent).toBe('/market')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('team settings · a member', () => {
  it('reads the team plugin list and repo installs without changing them', async () => {
    mockApi({
      'GET /teams/t1/plugin-list': {
        items: [
          {
            key: 'skill:team-wiki',
            kind: 'skill',
            name: 'team-wiki',
            title: 'team-wiki',
            description: '查团队知识库',
            listingId: null,
            skillId: 's1',
            icon: null,
            category: null,
            source: 'own',
            enabled: true,
            canToggle: true,
            banReason: null,
            unsupported: [],
            todo: null,
            actions: [],
          },
        ],
        reviews: 0,
      } satisfies PluginListDto,
      'GET /teams/t1/repos': [{ id: 'r1', name: 'core', key: 'git.example.com/pay/core' }],
      'GET /teams/t1/repos/r1/installs': [install({ listing: listing({ id: 'l7', title: 'repo-only' }) })],
    })
    const team: TeamDto = {
      id: 't1',
      name: '支付组',
      avatar: null,
      role: 'member',
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      unread: 0,
    }
    render(<TeamManage team={team} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '插件' }))
    const wiki = (await screen.findByText('team-wiki')).closest('.cfg__item') as HTMLElement
    expect(within(wiki).getByText('查团队知识库')).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: '上传' })).toBeNull()
    expect(screen.getByRole('button', { name: '去市场申请' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '开发者配置（自定义 MCP）' })).toBeNull()
    expect(screen.queryByRole('button', { name: '待审核' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '仓库' }))
    fireEvent.click(await screen.findByRole('button', { name: '展开 core' }))
    expect(await screen.findByText('repo-only')).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('settings · 我的 Skill', () => {
  it('lists my personal installs, imports from /me/installable and opens the market', async () => {
    const calls = mockApi({
      'GET /me/installs': [install({ scope: 'user' })],
      'GET /me/installable': [installable[0]],
      'PUT /me/installs/l4': install({ scope: 'user', listing: installable[0] }),
    })
    const onClose = vi.fn()
    render(
      <MemoryRouter initialEntries={['/']}>
        <SettingsDialog page="appearance" onClose={onClose} />
        <Where />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '我的 Skill' }))
    expect(
      screen.getByText('只在你发起的运行里生效，跟着你进入所有群；优先级高于群、仓库、团队的同名 Skill。'),
    ).toBeTruthy()
    expect(await screen.findByText('review-pr')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '从已有条目引入…' }))
    const dialog = await screen.findByRole('dialog', { name: '从已有条目引入' })
    fireEvent.click(await within(dialog).findByRole('radio', { name: /lint-fix/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '引入' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/me/installs/l4')?.body).toEqual({
        enabled: true,
        pinVersionId: null,
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '从已有条目引入' })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '打开市场' }))
    expect(screen.getByTestId('where').textContent).toBe('/market')
    expect(onClose).toHaveBeenCalled()
  })
})

describe('ReasonDialog discard guard', () => {
  it('guards non-empty reason edits on close with DiscardChangesDialog', async () => {
    const onClose = vi.fn()
    render(
      <ReasonDialog
        title="拒绝添加申请"
        note="请说明原因"
        fieldLabel="拒绝原因"
        placeholder="填写原因"
        confirmLabel="拒绝"
        done="已拒绝"
        run={async () => {}}
        onClose={onClose}
        onDone={() => {}}
      />,
    )

    fireEvent.change(screen.getByLabelText('拒绝原因'), { target: { value: '暂不适用' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const discard = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discard).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const discardAgain = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardAgain).getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
