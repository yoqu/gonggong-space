import type { BotWorkspacesDto, MachineDto, WorkspaceInstanceDto } from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { GitBar } from '../src/features/chat/GitBar'
import { CommitBox } from '../src/features/git/CommitBox'
import { WorktreeList } from '../src/features/git/WorktreeView'
import { BotWorkspaceDialog } from '../src/features/repos/BotWorkspaceDialog'
import { IsolatedWorkspaces } from '../src/features/workspaces/IsolatedWorkspaces'
import { NewIsolatedWorkspaceDialog } from '../src/features/workspaces/NewIsolatedWorkspaceDialog'
import { WorkspacePicker } from '../src/features/workspaces/WorkspacePicker'
import { Toaster } from '../src/ui'
import { CHANGES, group, HEAD_COMMIT, resetStores, routes, setMe, state } from './gitFixtures'
import { mockApi } from './mockApi'

function machine(features: string[]): MachineDto {
  return {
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
    daemonVersion: '0.5.0',
    lastSeenAt: '',
    features,
    system: null,
  }
}

function inst(o: Partial<WorkspaceInstanceDto> = {}): WorkspaceInstanceDto {
  return {
    id: 'ws-1',
    machineId: 'm1',
    groupId: 'g1',
    botId: 'b1',
    repoKey: 'git.corp/pay/refund',
    sourceKind: 'group_repo',
    sourcePath: null,
    path: '/home/u1/.gonggong/isolated/ws-1',
    baseRef: 'main',
    targetCommit: 'aaaaaaa1111111',
    branch: 'feat/iso-1',
    newBranch: true,
    backing: 'clone',
    state: 'ready',
    attempt: 1,
    revision: 1,
    allowNetwork: true,
    autoSwitch: false,
    verifiedTop: 11,
    totalTop: 11,
    failures: [],
    failureCount: 0,
    git: {
      branch: 'feat/iso-1',
      ahead: 0,
      behind: 0,
      dirty: false,
      workspace: 'managed',
      backing: 'clone',
      repos: [],
    },
    error: null,
    errorCode: null,
    active: false,
    removable: true,
    redacted: false,
    createdAt: '2026-12-14T00:00:00Z',
    updatedAt: '2026-12-14T00:00:00Z',
    ...o,
  }
}

function dto(o: Partial<BotWorkspacesDto> = {}): BotWorkspacesDto {
  return {
    activeKind: 'managed',
    activeWorkspaceId: null,
    bindingVersion: 1,
    defaultManagedPath: '/home/u1/.gonggong/workspaces/g1/b1/repo',
    savedCdPath: '/Users/u1/code/local-app',
    hasSavedCd: true,
    extraDirsSuspended: false,
    sharedExtraRepos: [],
    instances: [],
    capabilities: { worktreeSubmoduleGuard: true, isolatedWorkspace: true },
    ...o,
  }
}

beforeEach(() => {
  resetStores()
  useWorkspace.setState((s) => ({
    bots: s.bots.map((b) => ({
      ...b,
      machineId: 'm1',
      agentKind: 'claude',
      presence: 'online',
      binding: 'bound',
    })),
    machines: [
      machine(['worktree', 'worktreeSubmoduleGuard', 'isolatedWorkspace', 'localWorktree', 'gitWorktrees']),
    ],
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('Isolated workspace Web UI', () => {
  it('NewIsolatedWorkspaceDialog creates isolated workspace with submodule notice and blocks outdated daemons', async () => {
    const g = group()
    const bot = { ...useWorkspace.getState().bots[0]!, machineId: 'm1' }
    let createdPayload: Record<string, unknown> | null = null
    mockApi({
      'POST /groups/g1/bots/b1/workspaces': (body: unknown) => {
        createdPayload = body as Record<string, unknown>
        return inst({
          branch: String(createdPayload.branch),
          state: 'preparing',
          verifiedTop: 0,
          totalTop: 0,
        })
      },
    })

    // Outdated capability shows notice and disables submit
    const { unmount } = render(
      <NewIsolatedWorkspaceDialog
        group={g}
        bot={bot}
        capabilities={{ isolatedWorkspace: false }}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText('客户端版本过旧，请升级后再创建独立工作区')).toBeTruthy()
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(true)
    unmount()

    const onClose = vi.fn()
    render(<NewIsolatedWorkspaceDialog group={g} bot={bot} hasSubmodules onClose={onClose} />)
    expect(screen.getByText('含 Git 子模块 · 将创建独立克隆并完整校验')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('新分支名称'), { target: { value: 'feat/order-sync' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(createdPayload).toMatchObject({
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/order-sync',
      newBranch: true,
      autoSwitch: true,
    })
  })

  it('IsolatedWorkspaces handles verifying/cancel, attention failures/retry/redaction, shared extra repo confirmation, remove, and WS updates', async () => {
    setMe('u1')
    const g = group()
    const bot = useWorkspace.getState().bots[0]!
    const called: string[] = []
    mockApi({
      'GET /groups/g1/bots/b1/workspaces': () =>
        dto({
          activeKind: 'isolated',
          activeWorkspaceId: 'ws-active',
          bindingVersion: 3,
          extraDirsSuspended: true,
          sharedExtraRepos: [
            { id: 'er1', url: 'git@git.corp:team/shared.git', branch: 'main', localPath: null },
          ],
          instances: [
            inst({ id: 'ws-active', branch: 'feat/current', active: true, removable: false }),
            inst({ id: 'ws-prep', branch: 'feat/prep', state: 'verifying', verifiedTop: 10, totalTop: 11 }),
            inst({
              id: 'ws-attn',
              branch: 'feat/attn',
              state: 'attention',
              verifiedTop: 10,
              totalTop: 11,
              failures: [{ path: 'apps/sub-a', expectedOid: 'deadbeef', actualOid: null, reason: 'missing' }],
              failureCount: 1,
            }),
            inst({ id: 'ws-next', branch: 'feat/next', state: 'ready', active: false, removable: true }),
            inst({ id: 'ws-ready', branch: 'feat/old', state: 'ready', active: false, removable: true }),
          ],
        }),
      'POST /groups/g1/bots/b1/workspaces/ws-prep/cancel': () => {
        called.push('cancel:ws-prep')
        return inst({ id: 'ws-prep', state: 'attention' })
      },
      'POST /groups/g1/bots/b1/workspaces/ws-attn/retry': () => {
        called.push('retry:ws-attn')
        return inst({ id: 'ws-attn', state: 'preparing', attempt: 2 })
      },
      'POST /groups/g1/bots/b1/workspaces/switch': (body: unknown) => {
        called.push(`switch:${JSON.stringify(body)}`)
        return dto({
          activeKind: 'isolated',
          activeWorkspaceId: 'ws-next',
          bindingVersion: 4,
          instances: [
            inst({ id: 'ws-active', branch: 'feat/current', active: false, removable: true }),
            inst({ id: 'ws-prep', branch: 'feat/prep', state: 'attention' }),
            inst({ id: 'ws-attn', branch: 'feat/attn', state: 'preparing', attempt: 2, removable: false }),
            inst({ id: 'ws-next', branch: 'feat/next', active: true, removable: false }),
          ],
        })
      },
      'POST /groups/g1/bots/b1/workspaces/ws-ready/remove': () => {
        called.push('remove:ws-ready')
        return inst({ id: 'ws-ready', state: 'removed' })
      },
    })

    render(
      <>
        <IsolatedWorkspaces group={g} bot={bot} mine online />
        <Toaster />
      </>,
    )

    expect(await screen.findByText('个人附加目录已暂停')).toBeTruthy()
    expect(screen.getByText('校验中 10/11')).toBeTruthy()
    expect(screen.getByText('需处理 · 已校验 10/11')).toBeTruthy()

    // Expand failing submodule list for owner
    fireEvent.click(screen.getByRole('button', { name: '查看 1 个异常子模块' }))
    expect(screen.getByText('apps/sub-a')).toBeTruthy()

    // Cancel verifying + Retry attention
    fireEvent.click(within(screen.getByTestId('iso-inst-ws-prep')).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(called).toContain('cancel:ws-prep'))

    fireEvent.click(within(screen.getByTestId('iso-inst-ws-attn')).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(called).toContain('retry:ws-attn'))

    // Remove inactive ready instance (preserves disk files) before switching
    fireEvent.click(
      within(screen.getByTestId('iso-inst-ws-ready')).getByRole('button', {
        name: '移出列表',
      }),
    )
    await waitFor(() => expect(called).toContain('remove:ws-ready'))

    // Switching with sharedExtraRepos prompts confirmation before sending confirmSharedExtraRepos: true
    fireEvent.click(within(screen.getByTestId('iso-inst-ws-next')).getByRole('button', { name: '切换' }))
    expect(await screen.findByRole('alertdialog', { name: '要切换到独立工作区吗？' })).toBeTruthy()
    const confirmBtn = await screen.findByRole('button', { name: '确认切换' })
    fireEvent.click(confirmBtn)
    await waitFor(() =>
      expect(
        called.some(
          (c) => c.includes('"workspaceId":"ws-next"') && c.includes('"confirmSharedExtraRepos":true'),
        ),
      ).toBe(true),
    )
    expect(
      within(screen.getByTestId('iso-inst-ws-next')).queryByRole('button', {
        name: '移出列表',
      }),
    ).toBeNull()
  })

  it('redacts failure details for non-owners and guards WorktreeList / WorkspacePicker / CommitBox with submodules', async () => {
    setMe('u2')
    const g = group()
    const bot = { ...useWorkspace.getState().bots[0]!, machineId: 'm1' }
    mockApi(
      routes({
        'GET /groups/g1/bots/b1/workspaces': () =>
          dto({
            instances: [
              inst({
                id: 'ws-redacted',
                branch: 'feat/redacted',
                state: 'attention',
                verifiedTop: 10,
                totalTop: 11,
                failures: [],
                failureCount: 1,
                path: null,
                sourcePath: null,
                redacted: true,
              }),
            ],
          }),
        'GET /groups/g1/bots/b1/repo-candidates': () => ({
          managedPath: '/h/workspaces/g1/b1/app',
          paths: ['/Users/dev/sub-app'],
          willUseWorktree: false,
          hasSubmodules: true,
        }),
        'GET /groups/g1/local-paths': () => [],
      }),
    )

    const { unmount } = render(<IsolatedWorkspaces group={g} bot={bot} mine={false} online />)
    expect(await screen.findByText('1 个子模块异常（详情仅 Bot 主人可见）')).toBeTruthy()
    unmount()

    // Owner WorkspacePicker disables derive toggle when hasSubmodules is true and exposes isolated workspace button
    setMe('u1')
    const picker = render(<WorkspacePicker group={g} bot={bot} onClose={() => {}} />)
    expect(await screen.findByRole('button', { name: /新建独立工作区/ })).toBeTruthy()
    expect(screen.getByText('含子模块仓库请使用独立工作区')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: '从本机 Git 仓库派生独立工作树' })).toBeNull()
    picker.unmount()

    // WorktreeList disables raw 新建工作树… when submoduleBlocked is true
    const wt = render(
      <WorktreeList
        target={{ groupId: 'g1', botId: 'b1', repo: null }}
        worktrees={[]}
        error={null}
        loading={false}
        selectedId={null}
        submoduleBlocked
        onNewIsolated={() => {}}
        onSelect={() => {}}
        onReload={() => {}}
      />,
    )
    const rawNewWtBtns = screen.getAllByRole('button', { name: '新建工作树…' })
    expect(rawNewWtBtns.length).toBeGreaterThan(0)
    expect(rawNewWtBtns.every((b) => (b as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.getAllByRole('button', { name: '新建独立工作区…' }).length).toBeGreaterThan(0)
    wt.unmount()

    // CommitBox surfaces explicit repo scope when sub-repos exist
    render(
      <CommitBox
        target={{ groupId: 'g1', botId: 'b1', repo: 'libs/ui' }}
        paths={['a.ts']}
        count={1}
        head={HEAD_COMMIT}
        total={CHANGES.changes.length}
        ongoing={null}
        conflicts={0}
        hasSubRepos
      />,
    )
    expect(screen.getByText('提交范围：libs/ui')).toBeTruthy()

    // GitBar and BotWorkspaceDialog show active 独立工作区 badge
    const activeState = state({ activeWorkspaceId: 'ws-1', bindingVersion: 2, extraDirsSuspended: true })
    mockApi(
      routes({
        'GET /groups/g1/bot-states': [activeState],
        'GET /groups/g1/bots/b1/workspaces': () =>
          dto({
            activeKind: 'isolated',
            activeWorkspaceId: 'ws-1',
            bindingVersion: 2,
            extraDirsSuspended: true,
            instances: [inst({ id: 'ws-1', active: true, removable: false })],
          }),
      }),
    )
    useWorkspace.setState({
      botStates: { g1: { b1: activeState } },
    })
    render(<BotWorkspaceDialog group={g} bot={bot} onClose={() => {}} />)
    expect(await screen.findAllByText('独立工作区')).not.toHaveLength(0)
    expect(screen.queryByText('改动从下一轮起生效并开始新会话')).toBeNull()

    render(<GitBar group={g} />)
    expect(await screen.findAllByText('独立工作区')).not.toHaveLength(0)
  })

  it('NewIsolatedWorkspaceDialog uses 浏览…, hides baseRef/allowNetwork conditionally, guards IME Enter and discard/busy close', async () => {
    const g = { ...group(), repo: null }
    const bot = { ...useWorkspace.getState().bots[0]!, machineId: 'm1' }
    let resolveCreate = () => {}
    let payload: Record<string, unknown> | null = null
    mockApi({
      'POST /groups/g1/bots/b1/workspaces': (body: unknown) => {
        payload = body as Record<string, unknown>
        return new Promise<Response>((resolve) => {
          resolveCreate = () =>
            resolve(new Response(JSON.stringify(inst({ branch: String(payload?.branch), state: 'ready' }))))
        })
      },
    })

    const onClose = vi.fn()
    render(<NewIsolatedWorkspaceDialog group={g} bot={bot} onClose={onClose} />)
    expect(screen.getByRole('button', { name: '浏览…' })).toBeTruthy()
    expect(screen.queryByLabelText('允许子模块联网拉取')).toBeNull()
    expect(screen.getByLabelText('基于分支或提交')).toBeTruthy()

    // Unchecking newBranch hides baseRef and still permits submit.
    fireEvent.click(screen.getByRole('checkbox', { name: '创建新分支' }))
    expect(screen.queryByLabelText('基于分支或提交')).toBeNull()

    fireEvent.change(screen.getByLabelText('目录路径'), { target: { value: '/Users/u1/repo' } })
    const branchInput = screen.getByLabelText('已有分支名称')
    fireEvent.change(branchInput, { target: { value: 'main' } })

    // IME Enter must not submit.
    fireEvent.keyDown(branchInput, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(branchInput, { key: 'Enter', keyCode: 229 })
    expect(payload).toBeNull()

    // Dirty close triggers discard guard.
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const ask = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(ask).getByRole('button', { name: '继续编辑' }))
    expect(onClose).not.toHaveBeenCalled()

    // Enter submits and locks cancel + Escape + browse while busy.
    fireEvent.keyDown(branchInput, { key: 'Enter' })
    await waitFor(() => expect(payload).not.toBeNull())
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '浏览…' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    resolveCreate()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('IsolatedWorkspaces surfaces list error with retry, isolates per-button loading, supports remove undo and suspended tag tooltip', async () => {
    setMe('u1')
    const g = group()
    const bot = useWorkspace.getState().bots[0]!
    let listFails = 1
    let holdRetry = false
    let releaseList = () => {}
    let resolveSwitch = () => {}
    let resolveAction = () => {}
    const removeBodies: unknown[] = []

    mockApi({
      'GET /groups/g1/bots/b1/workspaces': async () => {
        if (holdRetry) await new Promise<void>((r) => (releaseList = r))
        if (listFails-- > 0) {
          return new Response(JSON.stringify({ error: 'internal', message: '后端超时' }), { status: 500 })
        }
        return dto({
          activeKind: 'isolated',
          activeWorkspaceId: 'ws-active',
          extraDirsSuspended: true,
          instances: [
            inst({ id: 'ws-active', branch: 'feat/cur', active: true, removable: false }),
            inst({ id: 'ws-attn', branch: 'feat/attn', state: 'attention', removable: true }),
            inst({ id: 'ws-next', branch: 'feat/next', state: 'ready', active: false, removable: true }),
          ],
        })
      },
      'POST /groups/g1/bots/b1/workspaces/ws-attn/remove': (body: unknown) => {
        removeBodies.push(body)
        const req = body as { restore?: boolean }
        if (req.restore) {
          return inst({ id: 'ws-attn', branch: 'feat/attn', state: 'attention', removable: true })
        }
        return new Response(JSON.stringify(inst({ id: 'ws-attn', branch: 'feat/attn', state: 'removed' })))
      },
      'POST /groups/g1/bots/b1/workspaces/ws-attn/retry': () =>
        new Promise<Response>((resolve) => {
          resolveAction = () =>
            resolve(new Response(JSON.stringify(inst({ id: 'ws-attn', state: 'preparing' }))))
        }),
      'POST /groups/g1/bots/b1/workspaces/switch': () =>
        new Promise<Response>((resolve) => {
          resolveSwitch = () =>
            resolve(
              new Response(
                JSON.stringify(
                  dto({
                    activeKind: 'isolated',
                    activeWorkspaceId: 'ws-next',
                    instances: [
                      inst({ id: 'ws-active', branch: 'feat/cur', active: false, removable: true }),
                      inst({ id: 'ws-next', branch: 'feat/next', active: true, removable: false }),
                    ],
                  }),
                ),
              ),
            )
        }),
    })

    const { rerender } = render(
      <>
        <IsolatedWorkspaces group={g} bot={bot} mine online />
        <Toaster />
      </>,
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('读取独立工作区失败：后端超时')
    holdRetry = true
    const retryListBtn = within(alert).getByRole('button', { name: '重试' }) as HTMLButtonElement
    fireEvent.click(retryListBtn)
    await waitFor(() => expect(retryListBtn.getAttribute('aria-busy')).toBe('true'))
    releaseList()

    const tag = await screen.findByText('个人附加目录已暂停')
    expect(tag.closest('[title]')?.getAttribute('title')).toBe(
      '切换到独立工作区期间暂不生效，切回原工作区后自动恢复',
    )

    // Row action spins only clicked button on attention row.
    const attnRow = within(screen.getByTestId('iso-inst-ws-attn'))
    const attnRetry = attnRow.getByRole('button', { name: '重试' }) as HTMLButtonElement
    const attnRemove = attnRow.getByRole('button', { name: '移出列表' }) as HTMLButtonElement
    fireEvent.click(attnRetry)
    await waitFor(() => expect(attnRetry.getAttribute('aria-busy')).toBe('true'))
    expect(attnRemove.getAttribute('aria-busy')).toBeNull()
    expect(attnRemove.disabled).toBe(true)
    resolveAction()
    await waitFor(() => expect(attnRetry.isConnected).toBe(false))

    // Switching spins only the clicked switch button.
    const switchNext = within(screen.getByTestId('iso-inst-ws-next')).getByRole('button', {
      name: '切换',
    }) as HTMLButtonElement
    const backManaged = screen.getByRole('button', { name: '切回托管工作区' }) as HTMLButtonElement
    fireEvent.click(switchNext)
    await waitFor(() => expect(switchNext.getAttribute('aria-busy')).toBe('true'))
    expect(backManaged.getAttribute('aria-busy')).toBeNull()
    expect(backManaged.disabled).toBe(true)
    resolveSwitch()
    await waitFor(() =>
      expect(
        within(screen.getByTestId('iso-inst-ws-next')).queryByRole('button', { name: '切换' }),
      ).toBeNull(),
    )

    // Offline disables remove too.
    rerender(
      <>
        <IsolatedWorkspaces group={g} bot={bot} mine online={false} />
        <Toaster />
      </>,
    )
    expect(
      (
        within(screen.getByTestId('iso-inst-ws-active')).getByRole('button', {
          name: '移出列表',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
  })

  it('IsolatedWorkspaces shows undo toast on remove and restores instance cleanly', async () => {
    setMe('u1')
    const g = group()
    const bot = useWorkspace.getState().bots[0]!
    const calls: unknown[] = []
    mockApi({
      'GET /groups/g1/bots/b1/workspaces': () =>
        dto({
          instances: [inst({ id: 'ws-rem', branch: 'feat/rem', state: 'ready', removable: true })],
        }),
      'POST /groups/g1/bots/b1/workspaces/ws-rem/remove': (body: unknown) => {
        calls.push(body)
        const req = body as { restore?: boolean }
        return inst({
          id: 'ws-rem',
          branch: 'feat/rem',
          state: req.restore ? 'ready' : 'removed',
          removable: true,
        })
      },
    })

    render(
      <>
        <IsolatedWorkspaces group={g} bot={bot} mine online />
        <Toaster />
      </>,
    )
    const row = await screen.findByTestId('iso-inst-ws-rem')
    fireEvent.click(within(row).getByRole('button', { name: '移出列表' }))
    await waitFor(() => expect(screen.queryByTestId('iso-inst-ws-rem')).toBeNull())
    expect(await screen.findByText('已移出列表（磁盘文件已保留）')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(await screen.findByTestId('iso-inst-ws-rem')).toBeTruthy()
    expect(calls).toEqual([{ restore: false }, { restore: true }])
  })
})
