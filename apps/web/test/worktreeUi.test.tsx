import type { GitActionDetail, GitWorktreesDto, GroupDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tabKey, useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { GitBar } from '../src/features/chat/GitBar'
import { useWorkspaceBannerHidden, WorkspaceBanner } from '../src/features/chat/WorkspaceBanner'
import { BranchPopup } from '../src/features/git/BranchPopup'
import { gitCommands } from '../src/features/git/commands'
import { GitDialogHost } from '../src/features/git/dialogs/GitDialogHost'
import { BotWorkspaceDialog } from '../src/features/repos/BotWorkspaceDialog'
import { RepoDialog } from '../src/features/repos/RepoDialog'
import { RepoSettings } from '../src/features/repos/RepoSettings'
import { GitTab } from '../src/features/workbench/tabs/GitTab'
import { WorkspacePicker } from '../src/features/workspaces/WorkspacePicker'
import { Toaster, useToasts } from '../src/ui'
import { actionsCalled, BASE, done, group, op, resetStores, routes, setMe, state } from './gitFixtures'
import { mockApi } from './mockApi'

beforeEach(() => {
  resetStores()
  useWorkspaceBannerHidden.setState({ hidden: [] })
  useWorkspace.setState((s) => ({
    bots: s.bots.map((b) => ({ ...b, agentKind: 'claude', machineId: 'm1' })),
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('Phase 3 Worktree Web UI', () => {
  it('RepoDialog edits workBranch in-place without rebuild warning, validates input, clears with null, and toasts conflicts', async () => {
    const baseGroup: GroupDto = {
      ...group(),
      botIds: [],
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: 'feat/old' },
    }
    let patchBody: Record<string, unknown> | null = null
    mockApi({
      'POST /repos/probe': () => ({
        ok: true,
        defaultBranch: 'main',
        branches: ['main', 'develop'],
        results: [
          { botId: 'b1', ok: true, reason: null, usedUrl: 'git@git.corp:team/app.git', detail: null },
        ],
      }),
      'PATCH /groups/g1/repo': (body: unknown) => {
        patchBody = body as Record<string, unknown>
        return {
          ...baseGroup,
          repo: {
            url: String(patchBody.url),
            branch: String(patchBody.branch),
            workBranch: (patchBody.workBranch as string | null) ?? null,
          },
          workBranchConflicts: patchBody.workBranch ? [{ groupId: 'g2', groupName: '需求群 B' }] : undefined,
        }
      },
    })

    const onClose = vi.fn()
    render(
      <>
        <RepoDialog group={baseGroup} target="main" onClose={onClose} />
        <Toaster />
      </>,
    )

    const wbInput = screen.getByLabelText('工作分支') as HTMLInputElement
    expect(wbInput.value).toBe('feat/old')
    // Same url + baseBranch must NOT show rebuild warning.
    expect(screen.queryByText('各 Bot 的自动克隆将重建')).toBeNull()

    // Reserved gg/ prefix shows validation error and disables save.
    fireEvent.change(wbInput, { target: { value: 'gg/bad' } })
    expect(screen.getByText('工作分支不能使用保留前缀 gg/')).toBeTruthy()
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)

    // Valid new workBranch saves in-place and surfaces conflict warning toast.
    fireEvent.change(wbInput, { target: { value: 'feat/new' } })
    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(false)
    fireEvent.click(saveBtn)

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(patchBody).toEqual({
      url: 'git@git.corp:team/app.git',
      branch: 'main',
      workBranch: 'feat/new',
    })
    expect(useToasts.getState().items.some((i) => String(i.message).includes('需求群 B'))).toBe(true)

    // Clearing workBranch sends explicit `workBranch: null`.
    onClose.mockClear()
    const { unmount } = render(<RepoDialog group={baseGroup} target="main" onClose={onClose} />)
    const clearInput = screen.getAllByLabelText('工作分支').at(-1) as HTMLInputElement
    fireEvent.change(clearInput, { target: { value: '' } })
    fireEvent.click(screen.getAllByRole('button', { name: '保存' }).at(-1)!)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(patchBody).toEqual({
      url: 'git@git.corp:team/app.git',
      branch: 'main',
      workBranch: null,
    })
    unmount()
  })

  it('RepoSettings displays workBranch beside baseBranch when configured', () => {
    const g: GroupDto = {
      ...group(),
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: 'feat/coupon' },
    }
    render(<RepoSettings group={g} isAdmin />)
    expect(screen.getByText('基准分支 main · 工作分支 feat/coupon')).toBeTruthy()
  })

  it('WorkspaceBanner shows 修复工作区 for worktree_broken and posts to /repair', async () => {
    setMe('u1')
    const g = group()
    useWorkspace.setState({
      botStates: {
        g1: {
          b1: state({
            state: 'failed',
            error: 'broken',
            reason: 'worktree_broken',
            git: null,
          }),
        },
      },
    })
    let repaired = false
    mockApi({
      'POST /groups/g1/bots/b1/repair': () => {
        repaired = true
        return state()
      },
    })

    render(
      <MemoryRouter>
        <WorkspaceBanner group={g} />
        <Toaster />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('ws-broken-b1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '修复工作区' }))
    await waitFor(() => expect(repaired).toBe(true))
  })

  it('GitBar renders Worktree tag, suppresses gg/ auto-branch drift warning, and shows configured workBranch', async () => {
    const gAuto: GroupDto = {
      ...group(),
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: null },
    }
    const wtState = state({
      path: '/h/workspaces/g1/b1/app',
      git: {
        branch: 'gg/demo-claude',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'managed',
        backing: 'worktree',
        repos: [],
      },
    })
    useWorkspace.setState({ botStates: { g1: { b1: wtState } } })
    mockApi(routes({ 'GET /groups/g1/bot-states': [wtState] }))

    render(<GitBar group={gAuto} />)
    fireEvent.click(screen.getByRole('button', { name: '小王的 Claude 的工作区' }))
    expect(await screen.findByText('工作树')).toBeTruthy()
    expect(screen.queryByText('当前在 gg/demo-claude')).toBeNull()
  })

  it('branch_in_use_by_worktree checkout opens two-action dialog for detached checkout or new branch', async () => {
    setMe('u1')
    const detail: GitActionDetail = {
      code: 'branch_in_use_by_worktree',
      paths: [],
      ahead: null,
      behind: null,
      updated: null,
      commands: null,
    }
    let attempt = 0
    const apiMock = mockApi(
      routes({
        [`POST ${BASE}/actions`]: (body: unknown) => {
          attempt += 1
          if (attempt === 1) {
            return op({
              id: 'op-in-use',
              action: 'checkout',
              branch: 'feat/other',
              status: 'failed',
              requestedBy: { id: 'u1', name: '小王' },
              error: 'branch is already used by worktree',
              detail,
            })
          }
          return done(body)
        },
      }),
    )

    render(
      <>
        <GitDialogHost />
        <Toaster />
      </>,
    )

    gitCommands({ groupId: 'g1', botId: 'b1', repo: null }).checkout('feat/other')

    const dlg = await screen.findByRole('dialog', { name: '分支「feat/other」已被其他工作区占用' })
    expect(within(dlg).getByRole('button', { name: '基于此分支新建' })).toBeTruthy()
    expect(within(dlg).getByRole('button', { name: '游离 HEAD 查看' })).toBeTruthy()

    // Click detached checkout -> submits checkout with detach: true.
    fireEvent.click(within(dlg).getByRole('button', { name: '游离 HEAD 查看' }))
    await waitFor(() => expect(actionsCalled(apiMock)).toHaveLength(2))
    expect(actionsCalled(apiMock)[1]).toMatchObject({
      action: 'checkout',
      branch: 'feat/other',
      detach: true,
    })

    // Non-checkout action (branch-delete) with branch_in_use_by_worktree shows error toast, NOT checkout dialog.
    const { gitOperationSettled } = await import('../src/features/git/notify')
    gitOperationSettled(
      op({
        id: 'op-del-in-use',
        action: 'branch-delete',
        branch: 'feat/other',
        status: 'failed',
        requestedBy: { id: 'u1', name: '小王' },
        error: 'branch is already used by worktree',
        detail,
      }),
      useWorkspace.getState().bots,
    )
    expect(screen.queryByRole('dialog', { name: '分支「feat/other」已被其他工作区占用' })).toBeNull()
  })

  it('BotWorkspaceDialog shows explicit backing and user-triggered migrate button for standalone clones', async () => {
    setMe('u1')
    const g = { ...group(), repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: null } }
    const bot = {
      ...useWorkspace.getState().bots[0]!,
      binding: 'bound' as const,
      presence: 'online' as const,
    }
    const gitBase = state().git!
    useWorkspace.setState({
      botStates: {
        g1: {
          b1: state({
            state: 'ready',
            git: { ...gitBase, backing: 'clone' },
          }),
        },
      },
    })
    let migrated = 0
    mockApi({
      'POST /groups/g1/bots/b1/migrate-worktree': () => {
        migrated += 1
        return state({ state: 'ready', git: { ...gitBase, backing: 'worktree' } })
      },
    })

    const { rerender } = render(<BotWorkspaceDialog group={g} bot={bot} onClose={() => {}} />)
    expect(screen.getByText('独立克隆 · 就绪')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '转为工作树' }))
    await waitFor(() => expect(migrated).toBe(1))

    useWorkspace.setState({
      botStates: {
        g1: {
          b1: state({
            state: 'ready',
            git: { ...gitBase, backing: 'worktree' },
          }),
        },
      },
    })
    rerender(<BotWorkspaceDialog group={g} bot={bot} onClose={() => {}} />)
    expect(screen.getByText('托管工作树 · 就绪')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '转为工作树' })).toBeNull()
  })

  it('WorkspaceBanner surfaces failed managed workspace (e.g. blocked workBranch switch) with retry button', async () => {
    setMe('u1')
    const g = group()
    useWorkspace.setState({
      botStates: {
        g1: {
          b1: state({
            state: 'failed',
            reason: null,
            error: '工作区有未提交修改，无法切换到工作分支 feat/next',
          }),
        },
      },
    })
    let rechecked = 0
    mockApi({
      'POST /groups/g1/bots/b1/recheck': () => {
        rechecked += 1
        return null
      },
    })

    render(
      <MemoryRouter>
        <WorkspaceBanner group={g} />
      </MemoryRouter>,
    )
    const banner = screen.getByTestId('ws-failed-b1')
    expect(within(banner).getByText(/工作区有未提交修改，无法切换到工作分支 feat\/next/)).toBeTruthy()
    fireEvent.click(within(banner).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(rechecked).toBe(1))
  })

  it('WorkspacePicker labels managed worktree with shared cache when willUseWorktree is true', async () => {
    setMe('u1')
    const g: GroupDto = {
      ...group(),
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: null },
    }
    const bot = { ...useWorkspace.getState().bots[0]!, machineId: 'm1' }
    const calls = mockApi({
      'GET /machines/m1/dirs': { path: '/Users/w', entries: [], git: null, unusable: null, roots: ['/'] },
      'GET /groups/g1/local-paths': [],
      'GET /groups/g1/bots/b1/repo-candidates': {
        managedPath: '/Users/w/gonggong/workspaces/研发群/小王的 Claude/app',
        paths: [],
        willUseWorktree: true,
      },
      'PUT /groups/g1/bots/b1/workspace': undefined,
    })

    const onClose = vi.fn()
    render(<WorkspacePicker group={g} bot={bot} onClose={onClose} />)

    expect(await screen.findByText('托管工作树')).toBeTruthy()
    expect(screen.getByText('共享缓存')).toBeTruthy()
    expect(screen.getByText('推荐')).toBeTruthy()
    expect(
      screen.getByText('共享缓存创建工作树到 /Users/w/gonggong/workspaces/研发群/小王的 Claude/app'),
    ).toBeTruthy()
    expect(screen.queryByText('自动克隆群仓库')).toBeNull()

    fireEvent.click(screen.getByText('托管工作树'))
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        method: 'PUT',
        path: '/groups/g1/bots/b1/workspace',
        body: { path: null },
      }),
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('GitBar marks worktree branches in the bar and offers direct migrate action for standalone managed clones', async () => {
    setMe('u1')
    const g: GroupDto = {
      ...group(),
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: null },
    }
    useWorkspace.setState((s) => ({
      bots: s.bots.map((b) => ({
        ...b,
        ownerId: 'u1',
        binding: 'bound' as const,
        presence: 'online' as const,
        machineId: 'm1',
      })),
    }))
    const cloneState = state({
      path: '/h/workspaces/g1/b1/app',
      git: {
        branch: 'main',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'managed',
        backing: 'clone',
        repos: [],
      },
    })
    const wtState = state({
      path: '/h/workspaces/g1/b1/app',
      git: {
        branch: 'gg/demo-claude',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'managed',
        backing: 'worktree',
        repos: [],
      },
    })
    let migrated = 0
    mockApi(
      routes({
        'GET /groups/g1/bot-states': [cloneState],
        'POST /groups/g1/bots/b1/migrate-worktree': () => {
          migrated += 1
          return wtState
        },
      }),
    )
    useWorkspace.setState({ botStates: { g1: { b1: cloneState } } })

    const { rerender } = render(
      <>
        <GitBar group={g} />
        <Toaster />
      </>,
    )

    // Standalone clone: branch button does NOT carry data-worktree
    const cloneBranchBtn = screen.getByRole('button', { name: '打开 小王的 Claude 的 Git' })
    expect(cloneBranchBtn.getAttribute('data-worktree')).toBeNull()

    // Open ⋯ menu: shows 独立克隆 tag and direct 转为工作树 menuitem
    fireEvent.click(screen.getByRole('button', { name: '小王的 Claude 的工作区' }))
    expect(await screen.findByText('独立克隆')).toBeTruthy()
    const migrateItem = screen.getByRole('menuitem', { name: /转为工作树/ })
    expect(migrateItem.textContent).toContain('接入共享缓存')
    fireEvent.click(migrateItem)
    await waitFor(() => expect(migrated).toBe(1))

    // Once converted to worktree: branch button carries data-worktree="true" and menu hides 转为工作树
    useWorkspace.setState({ botStates: { g1: { b1: wtState } } })
    rerender(
      <>
        <GitBar group={g} />
        <Toaster />
      </>,
    )
    const wtBranchBtn = screen.getByRole('button', { name: '打开 小王的 Claude 的 Git' })
    expect(wtBranchBtn.getAttribute('data-worktree')).toBe('true')
    expect(wtBranchBtn.getAttribute('title')).toBe('工作树 · Git 面板')

    fireEvent.click(screen.getByRole('button', { name: '小王的 Claude 的工作区' }))
    expect(await screen.findByText('工作树')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /转为工作树/ })).toBeNull()
  })
})

describe('P2 GitTab Worktree view & BranchPopup holder integration', () => {
  const worktreesFixture: GitWorktreesDto = {
    worktrees: [
      {
        id: '/h/wt/g1-claude',
        path: '/h/wt/g1-claude',
        head: 'aaaaaaa1111111',
        branch: 'feat/p2',
        current: true,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        sameGroup: true,
        groupId: 'g1',
        groupName: '研发群',
        botId: 'b1',
        botName: '小王的 Claude',
        running: false,
        dirtyCount: 2,
        unpushedCount: 1,
        ahead: 1,
        behind: 0,
        redacted: false,
      },
      {
        id: '/h/wt/g1-codex',
        path: '/h/wt/g1-codex',
        head: 'bbbbbbb2222222',
        branch: 'feat/api',
        current: false,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        sameGroup: true,
        groupId: 'g1',
        groupName: '研发群',
        botId: 'b2',
        botName: '小王的 Codex',
        running: false,
        dirtyCount: 3,
        unpushedCount: 1,
        ahead: 1,
        behind: 0,
        redacted: false,
      },
      {
        id: '/Users/dev/code/app',
        path: '/Users/dev/code/app',
        head: 'ccccccc3333333',
        branch: 'main',
        current: false,
        main: true,
        prunable: false,
        locked: false,
        origin: 'external',
        sameGroup: false,
        groupId: null,
        groupName: null,
        botId: null,
        botName: null,
        running: false,
        dirtyCount: 0,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
        redacted: false,
      },
    ],
  }

  it('GitTab Worktree view inspects rows without auto-switching, supports explicit switch, new worktree, and guarded removal', async () => {
    setMe('u1')
    const switchedPaths: string[] = []
    const wtTab = { kind: 'git' as const, botId: 'b1', view: 'worktree' as const }
    useWorkbench.setState({
      groupId: 'g1',
      open: true,
      benches: { g1: { tabs: [wtTab], active: tabKey(wtTab), used: {} } },
    })
    const curState = state({
      path: '/h/wt/g1-claude',
      git: {
        branch: 'feat/p2',
        ahead: 1,
        behind: 0,
        dirty: true,
        workspace: 'managed',
        backing: 'worktree',
        repos: [],
      },
    })
    useWorkspace.setState({ botStates: { g1: { b1: curState } } })

    const apiMock = mockApi(
      routes({
        [`GET ${BASE}/worktrees`]: () => worktreesFixture,
        'PUT /groups/g1/bots/b1/workspace': (body: unknown) => {
          switchedPaths.push((body as { path: string }).path)
          return curState
        },
        [`POST ${BASE}/actions`]: (body: unknown) => {
          const req = body as { action: string; branch?: string }
          return op({
            action: req.action as never,
            branch: req.branch ?? null,
            status: 'succeeded',
            detail:
              req.action === 'worktree-add'
                ? {
                    code: null,
                    paths: [],
                    ahead: null,
                    behind: null,
                    updated: null,
                    commands: [],
                    worktreePath: '/h/wt/new-branch',
                  }
                : null,
          })
        },
      }),
    )

    // Wide layout so Split renders list + detail side by side
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = () => ({
      width: 960,
      height: 600,
      top: 0,
      left: 0,
      bottom: 600,
      right: 960,
      x: 0,
      y: 0,
      toJSON: () => {},
    })
    try {
      render(
        <>
          <GitTab tab={wtTab} tabKey={tabKey(wtTab)} active />
          <GitDialogHost />
          <Toaster />
        </>,
      )

      // Worktree tab shows count badge once loaded
      await screen.findByText('feat/api')
      expect(screen.getByRole('tab', { name: '工作树 · 3' })).toBeTruthy()

      // Clicking another worktree row ONLY inspects it — must NOT switch bot workspace!
      fireEvent.click(screen.getByRole('button', { name: /feat\/api/ }))
      expect(switchedPaths).toHaveLength(0)

      // Detail pane shows explicit Switch button and Remove button
      const switchBtn = await screen.findByRole('button', { name: '切换 Bot 到此工作树' })
      fireEvent.click(switchBtn)
      await waitFor(() => expect(switchedPaths).toEqual(['/h/wt/g1-codex']))

      // Clicking Remove on a dirty worktree opens guard dialog requiring confirmation checkbox
      fireEvent.click(screen.getByRole('button', { name: '移除工作树…' }))
      const forceBtn = (await screen.findByRole('button', { name: '强制移除' })) as HTMLButtonElement
      expect(forceBtn.disabled).toBe(true)
      fireEvent.click(screen.getByLabelText('我确认放弃未提交或未推送的改动'))
      expect(forceBtn.disabled).toBe(false)
      fireEvent.click(forceBtn)
      await waitFor(() =>
        expect(
          actionsCalled(apiMock).some((a) => {
            const x = a as Record<string, unknown>
            return x.action === 'worktree-remove' && x.path === '/h/wt/g1-codex' && x.force === true
          }),
        ).toBe(true),
      )

      // New Worktree dialog creates worktree and auto-switches bot when checked
      fireEvent.click(screen.getByRole('button', { name: '新建工作树…' }))
      const branchInput = await screen.findByLabelText('分支名称')
      fireEvent.change(branchInput, { target: { value: 'feat/wt-new' } })
      fireEvent.click(screen.getByRole('button', { name: '创建' }))
      await waitFor(() =>
        expect(
          actionsCalled(apiMock).some((a) => {
            const x = a as Record<string, unknown>
            return x.action === 'worktree-add' && x.branch === 'feat/wt-new'
          }),
        ).toBe(true),
      )
      await waitFor(() => expect(switchedPaths).toContain('/h/wt/new-branch'))
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect
    }
  })

  it('BranchPopup renders holder label from checkedOutBy and offers 查看工作树 + 基于此新建工作树', async () => {
    setMe('u1')
    mockApi(
      routes({
        [`GET ${BASE}/refs`]: () => ({
          branches: [
            {
              name: 'feat/p2',
              kind: 'local',
              current: true,
              upstream: null,
              ahead: null,
              behind: null,
              commit: 'aaa',
              subject: 'p2',
              at: '2026-12-13T00:00:00Z',
            },
            {
              name: 'feat/api',
              kind: 'local',
              current: false,
              upstream: null,
              ahead: null,
              behind: null,
              commit: 'bbb',
              subject: 'api',
              at: '2026-12-13T00:00:00Z',
              checkedOutElsewhere: true,
              checkedOutBy: {
                sameGroup: true,
                groupName: '研发群',
                botName: '小王的 Codex',
                path: '/h/wt/g1-codex',
              },
            },
          ],
          remotes: [],
          tags: [],
          recent: [],
        }),
      }),
    )

    const status = {
      path: '',
      kind: 'root' as const,
      branch: 'feat/p2',
      ahead: 0,
      behind: 0,
      dirty: false,
    }
    const git = {
      branch: 'feat/p2',
      ahead: 0,
      behind: 0,
      dirty: false,
      workspace: 'managed' as const,
      backing: 'worktree' as const,
      repos: [],
    }
    render(
      <BranchPopup target={{ groupId: 'g1', botId: 'b1', repo: null }} status={status} git={git}>
        <span>feat/p2</span>
      </BranchPopup>,
    )

    fireEvent.click(screen.getByRole('button', { name: '切换 小王的 Claude 的分支' }))
    expect(await screen.findByText('小王的 Codex 占用')).toBeTruthy()
    fireEvent.click(screen.getByTitle('feat/api'))
    expect(await screen.findByRole('menuitem', { name: '查看工作树' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '基于此新建工作树…' })).toBeTruthy()
  })
})

describe('P3 WorkspacePicker local directory derive worktree UI', () => {
  it('hides derive toggle on older daemons, and sends deriveWorktree/worktreeBranch/copyEnv when enabled', async () => {
    setMe('u1')
    const g: GroupDto = {
      ...group(),
      repo: { url: 'git@git.corp:team/app.git', branch: 'main', workBranch: null },
    }
    const bot = { ...useWorkspace.getState().bots[0]!, machineId: 'm1' }
    const puts: Record<string, unknown>[] = []
    mockApi(
      routes({
        'GET /groups/g1/bots/b1/repo-candidates': () => ({
          managedPath: '/h/workspaces/g1/b1/app',
          paths: ['/Users/dev/code/app'],
          willUseWorktree: true,
        }),
        'GET /machines/m1/dirs': () => ({
          path: '/Users/dev/code/app',
          entries: [],
          git: { branch: 'main', remotes: ['git@git.corp:team/app.git'] },
          unusable: null,
          roots: ['/'],
          places: [],
          canCreate: true,
        }),
        'PUT /groups/g1/bots/b1/workspace': (body: unknown) => {
          puts.push(body as Record<string, unknown>)
          return state()
        },
      }),
    )

    // 1. Machine without localWorktree hides toggle
    useWorkspace.setState({
      machines: [
        {
          id: 'm1',
          ownerId: 'u1',
          name: 'MBP',
          hostname: 'mbp',
          os: 'macos',
          arch: 'aarch64',
          boundAt: '',
          createdAt: '',
          online: true,
          agents: [],
          daemonVersion: '0.4.38',
          lastSeenAt: '',
          features: ['worktree', 'gitWorktrees'],
          system: null,
        },
      ],
    })
    const { unmount } = render(<WorkspacePicker group={g} bot={bot} onClose={() => {}} />)
    await screen.findByText('使用本机已有的仓库目录')
    expect(screen.queryByRole('switch', { name: '从本机 Git 仓库派生独立工作树' })).toBeNull()
    unmount()

    // 2. Machine with localWorktree + worktreeSubmoduleGuard renders toggle, options, validation, and sends deriveWorktree
    useWorkspace.setState({
      machines: [
        {
          id: 'm1',
          ownerId: 'u1',
          name: 'MBP',
          hostname: 'mbp',
          os: 'macos',
          arch: 'aarch64',
          boundAt: '',
          createdAt: '',
          online: true,
          agents: [],
          daemonVersion: '0.4.39',
          lastSeenAt: '',
          features: ['worktree', 'worktreeSubmoduleGuard', 'gitWorktrees', 'localWorktree'],
          system: null,
        },
      ],
    })
    const onClose = vi.fn()
    render(<WorkspacePicker group={g} bot={bot} onClose={onClose} />)
    await screen.findByText('使用本机已有的仓库目录')

    const toggle = screen.getByRole('switch', { name: '从本机 Git 仓库派生独立工作树' })
    fireEvent.click(toggle)

    const branchInput = await screen.findByLabelText('派生工作树分支')
    const envCheck = screen.getByLabelText('复制 .env*') as HTMLInputElement
    expect(envCheck.checked).toBe(true)
    expect(await screen.findByRole('button', { name: '派生工作树并选择' })).toBeTruthy()

    // Invalid branch name disables confirm & shows validation error
    fireEvent.change(branchInput, { target: { value: 'bad branch' } })
    expect(screen.getByText('分支名格式无效')).toBeTruthy()
    expect((screen.getByRole('button', { name: '派生工作树并选择' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    // Valid branch name -> clicking local repo card sends deriveWorktree payload
    fireEvent.change(branchInput, { target: { value: 'feat/from-local' } })
    fireEvent.click(screen.getByText('/Users/dev/code/app'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(puts).toEqual([
      {
        path: '/Users/dev/code/app',
        deriveWorktree: true,
        worktreeBranch: 'feat/from-local',
        copyEnv: true,
      },
    ])
  })
})

describe('Worktree UX polish & guards', () => {
  const worktreesFixture: GitWorktreesDto = {
    worktrees: [
      {
        id: '/h/wt/g1-claude',
        path: '/h/wt/g1-claude',
        head: 'aaaaaaa1111111',
        branch: 'feat/p2',
        current: true,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        sameGroup: true,
        groupId: 'g1',
        groupName: '研发群',
        botId: 'b1',
        botName: '小王的 Claude',
        running: false,
        dirtyCount: 0,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
        redacted: false,
      },
      {
        id: '/h/wt/stale',
        path: '/h/wt/stale',
        head: 'bbbbbbb2222222',
        branch: 'feat/stale',
        current: false,
        main: false,
        prunable: true,
        locked: false,
        origin: 'managed',
        sameGroup: true,
        groupId: 'g1',
        groupName: '研发群',
        botId: 'b1',
        botName: '小王的 Claude',
        running: false,
        dirtyCount: 0,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
        redacted: false,
      },
    ],
  }

  it('keeps worktrees visible on refresh error, locks 刷新工作树 and 清理失效引用, disables 新建独立工作区… offline', async () => {
    setMe('u1')
    const wtTab = { kind: 'git' as const, botId: 'b1', view: 'worktree' as const }
    useWorkbench.setState({
      groupId: 'g1',
      open: true,
      benches: { g1: { tabs: [wtTab], active: tabKey(wtTab), used: {} } },
    })
    useWorkspace.setState((s) => ({
      bots: s.bots.map((b) => ({ ...b, machineId: 'm1', presence: 'offline' as const })),
      machines: [
        {
          id: 'm1',
          ownerId: 'u1',
          name: 'MBP',
          hostname: 'mbp',
          os: 'macos',
          arch: 'aarch64',
          boundAt: '',
          createdAt: '',
          online: false,
          agents: [],
          daemonVersion: '0.5.0',
          lastSeenAt: '',
          features: ['worktree'],
          system: null,
        },
      ],
      botStates: {
        g1: {
          b1: state({
            git: {
              branch: 'feat/p2',
              ahead: 0,
              behind: 0,
              dirty: false,
              workspace: 'managed',
              backing: 'worktree',
              repos: [{ path: 'sub', kind: 'submodule', branch: 'main', ahead: 0, behind: 0, dirty: false }],
            },
          }),
        },
      },
    }))

    let fail = false
    let holdRefresh = false
    let releaseRefresh = () => {}
    let resolvePrune: (v: unknown) => void = () => {}
    const calls = mockApi(
      routes({
        [`GET ${BASE}/worktrees`]: async () => {
          if (holdRefresh) await new Promise<void>((r) => (releaseRefresh = r))
          return fail
            ? new Response(JSON.stringify({ error: 'err', message: '工作树刷新失败' }), { status: 500 })
            : worktreesFixture
        },
        [`POST ${BASE}/actions`]: () => new Promise((r) => (resolvePrune = r)),
      }),
    )

    render(
      <>
        <GitTab tab={wtTab} tabKey={tabKey(wtTab)} active />
        <GitDialogHost />
      </>,
    )

    expect(await screen.findByText('feat/stale')).toBeTruthy()
    expect((screen.getByRole('button', { name: '新建独立工作区…' }) as HTMLButtonElement).disabled).toBe(true)

    // Prune spins and locks against double-click.
    const pruneBtn = screen.getByRole('button', { name: '清理失效引用' }) as HTMLButtonElement
    fireEvent.click(pruneBtn)
    fireEvent.click(pruneBtn)
    await waitFor(() => expect(pruneBtn.getAttribute('aria-busy')).toBe('true'))
    expect(actionsCalled(calls)).toHaveLength(1)
    resolvePrune(done({ action: 'worktree-prune' }))
    await waitFor(() => expect(pruneBtn.getAttribute('aria-busy')).toBeNull())

    // Refresh failure keeps worktrees visible below Alert.
    fail = true
    const reloadBtn = screen.getByRole('button', { name: '刷新工作树' }) as HTMLButtonElement
    fireEvent.click(reloadBtn)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('工作树刷新失败')
    expect(screen.getByText('feat/stale')).toBeTruthy()
    fail = false
    holdRefresh = true
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(reloadBtn.disabled).toBe(true))
    releaseRefresh()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('guards NewWorktreeDialog IME/discard/busy and standardizes RemoveWorktreeDialog title + busy lock', async () => {
    setMe('u1')
    let finishOp: (v: unknown) => void = () => {}
    const calls = mockApi(
      routes({
        [`POST ${BASE}/actions`]: () => new Promise((r) => (finishOp = r)),
      }),
    )
    render(<GitDialogHost />)

    act(() => gitCommands({ groupId: 'g1', botId: 'b1', repo: null }).newWorktree(null))
    const newDlg = await screen.findByRole('dialog', { name: '新建工作树' })
    const branchInput = within(newDlg).getByLabelText('分支名称')
    fireEvent.change(branchInput, { target: { value: 'feat/wt-guard' } })
    fireEvent.keyDown(branchInput, { key: 'Enter', isComposing: true })
    expect(actionsCalled(calls)).toHaveLength(0)

    fireEvent.click(within(newDlg).getByRole('button', { name: '取消' }))
    const ask = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(ask).getByRole('button', { name: '继续编辑' }))

    fireEvent.keyDown(branchInput, { key: 'Enter' })
    await waitFor(() =>
      expect((within(newDlg).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true),
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: '新建工作树' })).toBeTruthy()
    finishOp(done({ action: 'worktree-add' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建工作树' })).toBeNull())

    act(() =>
      gitCommands({ groupId: 'g1', botId: 'b1', repo: null }).removeWorktree(worktreesFixture.worktrees[1]!),
    )
    const rmDlg = await screen.findByRole('dialog', { name: '要移除工作树「feat/stale」吗？' })
    fireEvent.click(within(rmDlg).getByRole('button', { name: '移除' }))
    await waitFor(() =>
      expect((within(rmDlg).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true),
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: '要移除工作树「feat/stale」吗？' })).toBeTruthy()
    finishOp(done({ action: 'worktree-remove' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
