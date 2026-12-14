import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BotWorkspacesDto,
  CreateWorkspaceInstanceReq,
  DaemonFeature,
  DaemonToServer,
  GroupBotStateDto,
  MachineWorkspace,
  RepoCandidatesDto,
  RepoFound,
  RetryWorkspaceInstanceReq,
  ServerToDaemon,
  SwitchWorkspaceReq,
  WebEvent,
  WorkspaceCd,
  WorkspaceInstanceDto,
  WorkspaceInstanceRecord,
  WorkspaceSpec,
} from '../src/index.js'

const readFixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../fixtures', name), 'utf8'))

describe('isolated workspace protocol contract', () => {
  it('supports worktreeSubmoduleGuard and isolatedWorkspace features', () => {
    expect(DaemonFeature.parse('worktreeSubmoduleGuard')).toBe('worktreeSubmoduleGuard')
    expect(DaemonFeature.parse('isolatedWorkspace')).toBe('isolatedWorkspace')
  })

  it('extends existing daemon and web schemas without breaking legacy payloads', () => {
    expect(
      WorkspaceSpec.parse({
        repo: null,
        cdPath: null,
        workspaceId: 'ws-1',
        bindingVersion: 3,
      }),
    ).toMatchObject({ workspaceId: 'ws-1', bindingVersion: 3 })

    expect(
      WorkspaceCd.parse({
        t: 'workspace.cd',
        requestId: 'r1',
        groupId: 'g1',
        botId: 'b1',
        repo: null,
        path: null,
        force: false,
        allowWorktree: true,
      }),
    ).toMatchObject({ allowWorktree: true })

    expect(
      RepoFound.parse({
        t: 'repo.found',
        requestId: 'rf-1',
        managedPath: '/home/u/.gonggong/workspaces/g/b/r',
        paths: [],
        hasSubmodules: true,
      }),
    ).toMatchObject({ hasSubmodules: true })

    expect(
      MachineWorkspace.parse({
        groupId: 'g1',
        groupName: 'Group',
        dm: false,
        botId: 'b1',
        botName: 'Bot',
        kind: 'isolated',
        path: '/home/u/.gonggong/isolated/ws-1/app',
        size: 1024,
        state: 'idle',
      }).kind,
    ).toBe('isolated')

    expect(
      RepoCandidatesDto.parse({
        managedPath: '/m',
        paths: [],
        willUseWorktree: false,
        hasSubmodules: true,
      }),
    ).toMatchObject({ hasSubmodules: true })

    expect(
      GroupBotStateDto.parse({
        botId: 'b1',
        workspace: 'managed',
        state: 'ready',
        path: '/home/u/.gonggong/isolated/ws-1/app',
        git: null,
        error: null,
        reason: null,
        tier: null,
        model: null,
        effort: null,
        context: null,
        extraDirs: ['/tmp/p'],
        repoPaths: {},
        activeWorkspaceId: 'ws-1',
        bindingVersion: 2,
        extraDirsSuspended: true,
      }),
    ).toMatchObject({
      activeWorkspaceId: 'ws-1',
      bindingVersion: 2,
      extraDirsSuspended: true,
    })
  })

  it('validates workspace.instance S2D/D2S schemas and shared fixtures', () => {
    const s2dFixtures = [
      's2d.workspace.instance.create.json',
      's2d.workspace.instance.retry.json',
      's2d.workspace.instance.cancel.json',
      's2d.workspace.instance.list.json',
      's2d.workspace.instance.bindCheck.json',
      's2d.workspace.instance.bindRelease.json',
      's2d.workspace.instance.remove.json',
    ]
    for (const f of s2dFixtures) {
      expect(() => ServerToDaemon.parse(readFixture(f))).not.toThrow()
    }

    const d2sFixtures = [
      'd2s.workspace.instance.state.json',
      'd2s.workspace.instance.list.result.json',
      'd2s.workspace.instance.bindCheck.result.json',
      'd2s.workspace.instance.remove.result.json',
    ]
    for (const f of d2sFixtures) {
      expect(() => DaemonToServer.parse(readFixture(f))).not.toThrow()
    }

    const rec = WorkspaceInstanceRecord.parse(readFixture('d2s.workspace.instance.state.json').instance)
    expect(rec.verifiedTop).toBe(10)
    expect(rec.totalTop).toBe(11)
    expect(rec.failures).toHaveLength(1)
  })

  it('validates Web workspace instance DTOs, requests, and group.workspaceInstance event', () => {
    const req = CreateWorkspaceInstanceReq.parse({
      sourceKind: 'group_repo',
      localPath: null,
      baseRef: 'main',
      branch: 'feat/task-b',
      newBranch: true,
      allowNetwork: true,
      autoSwitch: false,
      requestId: 'req-1',
    })
    expect(req.branch).toBe('feat/task-b')
    expect(() =>
      CreateWorkspaceInstanceReq.parse({
        sourceKind: 'group_repo',
        baseRef: 'main',
        branch: 'HEAD',
        requestId: 'req-2',
      }),
    ).toThrow()

    expect(RetryWorkspaceInstanceReq.parse({ allowNetwork: true, autoSwitch: true })).toMatchObject({
      allowNetwork: true,
      autoSwitch: true,
    })

    expect(
      SwitchWorkspaceReq.parse({
        targetKind: 'isolated',
        workspaceId: 'ws-1',
        expectedBindingVersion: 1,
        requestId: 'sw-1',
      }),
    ).toMatchObject({ targetKind: 'isolated', expectedBindingVersion: 1, requestId: 'sw-1' })

    const dto = WorkspaceInstanceDto.parse({
      id: 'ws-1',
      machineId: 'm-1',
      groupId: 'g-1',
      botId: 'b-1',
      repoKey: 'git.corp/team/app',
      sourceKind: 'group_repo',
      sourcePath: null,
      path: '/home/u/.gonggong/isolated/ws-1/app',
      baseRef: 'main',
      targetCommit: 'a'.repeat(40),
      branch: 'feat/task-b',
      newBranch: true,
      backing: 'clone',
      state: 'ready',
      attempt: 1,
      revision: 3,
      allowNetwork: true,
      autoSwitch: false,
      verifiedTop: 11,
      totalTop: 11,
      failures: [],
      failureCount: 0,
      git: null,
      error: null,
      errorCode: null,
      active: false,
      removable: true,
      redacted: false,
      createdAt: '2026-12-14T10:00:00.000Z',
      updatedAt: '2026-12-14T10:01:00.000Z',
    })

    const listDto = BotWorkspacesDto.parse({
      activeKind: 'managed',
      activeWorkspaceId: null,
      bindingVersion: 1,
      defaultManagedPath: '/home/u/.gonggong/workspaces/g-1/b-1/app',
      savedCdPath: null,
      hasSavedCd: false,
      extraDirsSuspended: false,
      sharedExtraRepos: [],
      instances: [dto],
      capabilities: {
        worktreeSubmoduleGuard: true,
        isolatedWorkspace: true,
      },
    })
    expect(listDto.instances).toHaveLength(1)

    const ev = WebEvent.parse({
      t: 'group.workspaceInstance',
      groupId: 'g-1',
      botId: 'b-1',
      instance: dto,
    })
    expect(ev.t).toBe('group.workspaceInstance')
  })
})
