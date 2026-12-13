import type { GitActionDetail, GroupDto } from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { GitBar } from '../src/features/chat/GitBar'
import { useWorkspaceBannerHidden, WorkspaceBanner } from '../src/features/chat/WorkspaceBanner'
import { gitCommands } from '../src/features/git/commands'
import { GitDialogHost } from '../src/features/git/dialogs/GitDialogHost'
import { BotWorkspaceDialog } from '../src/features/repos/BotWorkspaceDialog'
import { RepoDialog } from '../src/features/repos/RepoDialog'
import { RepoSettings } from '../src/features/repos/RepoSettings'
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
