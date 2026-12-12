import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CreateGroupReq,
  DaemonToServer,
  GroupDto,
  isGitRefName,
  protocolEn,
  publicRepoUrl,
  RepoReq,
  repoKey,
  repoName,
  ServerToDaemon,
  validateWorkBranch,
  WorkBranchConflict,
} from '../src/index.js'

const cases: { url: string; key: string }[] = JSON.parse(
  readFileSync(join(import.meta.dirname, '../cases/repo-keys.json'), 'utf8'),
)

describe('repoKey (cases shared with the Rust daemon)', () => {
  for (const c of cases) it(c.url, () => expect(repoKey(c.url)).toBe(c.key))

  it('is null for addresses that are not remote git URLs', () => {
    expect(repoKey('not a url')).toBeNull()
    expect(repoKey('file:///tmp/repo')).toBeNull()
  })
})

describe('publicRepoUrl', () => {
  it('drops credentials but keeps everything else', () => {
    expect(publicRepoUrl('https://oauth2:tok3n@git.corp:8443/team/app.git')).toBe(
      'https://git.corp:8443/team/app.git',
    )
    expect(publicRepoUrl('https://tok3n@github.com/org/app')).toBe('https://github.com/org/app')
    expect(publicRepoUrl('git@git.corp:team/app.git')).toBe('git@git.corp:team/app.git')
    expect(publicRepoUrl('ssh://git@git.corp:2222/team/app')).toBe('ssh://git@git.corp:2222/team/app')
  })
})

describe('repoName', () => {
  it('is the last path segment in its original case', () => {
    expect(repoName('git@git.corp:team/sub/MyApp.git')).toBe('MyApp')
    expect(repoName('https://github.com/org/app/')).toBe('app')
  })
})

describe('validateWorkBranch', () => {
  it('accepts valid branch names distinct from baseBranch and outside gg/', () => {
    for (const ok of ['feat/login', 'fix-123', 'release/1.2', 'feat/退款', 'a.b', 'x_y', 'gg-bot']) {
      expect(validateWorkBranch(ok, 'main'), ok).toBeNull()
    }
  })

  it('rejects a work branch equal to baseBranch', () => {
    const err = validateWorkBranch('main', 'main')
    expect(err).toBe('工作分支不能与基准分支相同')
    expect(err !== null && err in protocolEn).toBe(true)
    expect(validateWorkBranch('develop', ' develop ')).toBe('工作分支不能与基准分支相同')
  })

  it('rejects the reserved gg/ prefix', () => {
    for (const reserved of ['gg/feat', 'gg/a/b', 'gg']) {
      const err = validateWorkBranch(reserved, 'main')
      expect(err, reserved).toBe('工作分支不能使用保留前缀 gg/')
      expect(err !== null && err in protocolEn).toBe(true)
    }
  })

  it('rejects invalid git ref formats', () => {
    for (const bad of [
      '',
      '   ',
      ' feat/login ',
      'HEAD',
      '@',
      'refs/heads/feat',
      '-bad',
      '+feat:main',
      'feat:main',
      'feat..bar',
      'feat bar',
      'feat~1',
      'feat^',
      'feat?',
      'feat*',
      'feat[1]',
      'feat\\x',
      'feat@{0}',
      'feat/',
      '/feat',
      'feat//x',
      'feat.',
      'feat.lock',
      '.hidden',
      'feat/.x',
      'a\u0001',
      'feat\u00a0x',
      'feat\u3000x',
      'a'.repeat(256),
    ]) {
      const err = validateWorkBranch(bad, 'main')
      expect(err, bad).toBe('工作分支名格式无效')
      expect(err !== null && err in protocolEn).toBe(true)
    }
  })

  it('keeps existing isGitRefName permissive for NBSP/U+3000/length while validateWorkBranch rejects them', () => {
    expect(isGitRefName('feat\u00a0x')).toBe(true)
    expect(isGitRefName('feat\u3000x')).toBe(true)
    expect(isGitRefName('a'.repeat(256))).toBe(true)
  })
})

describe('workBranch web DTOs', () => {
  it('accepts optional workBranch on RepoReq and CreateGroupReq.repo', () => {
    expect(
      RepoReq.parse({ url: 'git@git.corp:pay/app.git', branch: 'main', workBranch: 'feat/pay' }),
    ).toEqual({ url: 'git@git.corp:pay/app.git', branch: 'main', workBranch: 'feat/pay' })
    expect(RepoReq.parse({ url: 'git@git.corp:pay/app.git', branch: 'main', workBranch: null })).toEqual({
      url: 'git@git.corp:pay/app.git',
      branch: 'main',
      workBranch: null,
    })
    expect(RepoReq.parse({ url: 'git@git.corp:pay/app.git', branch: 'main' })).toEqual({
      url: 'git@git.corp:pay/app.git',
      branch: 'main',
    })
    const created = CreateGroupReq.parse({
      name: '支付重构',
      kind: 'group',
      repo: { url: 'git@git.corp:pay/app.git', branch: 'main', workBranch: 'feat/pay' },
    })
    expect(created.repo?.workBranch).toBe('feat/pay')
  })

  it('parses WorkBranchConflict and GroupDto with repo.workBranch and workBranchConflicts', () => {
    const conflict = WorkBranchConflict.parse({ groupId: 'g2', groupName: '订单重构' })
    expect(conflict).toEqual({ groupId: 'g2', groupName: '订单重构' })
    const parsed = GroupDto.shape.repo.parse({
      url: 'git@git.corp:pay/app.git',
      branch: 'main',
      workBranch: 'feat/pay',
    })
    expect(parsed?.workBranch).toBe('feat/pay')
    expect(GroupDto.shape.workBranchConflicts.parse([conflict])).toEqual([conflict])
  })

  it('preserves worktree wire fields across ServerToDaemon and DaemonToServer schemas', () => {
    const readFixture = (name: string) =>
      JSON.parse(readFileSync(join(import.meta.dirname, '../fixtures', name), 'utf8'))

    const ensure = ServerToDaemon.parse(readFixture('s2d.workspace.ensure.worktree.json'))
    expect(ensure.t).toBe('workspace.ensure')
    if (ensure.t === 'workspace.ensure') {
      expect(ensure.allowWorktree).toBe(true)
      expect(ensure.repo?.workBranch).toBe('feat/refund')
    }

    const repair = ServerToDaemon.parse(readFixture('s2d.workspace.repair.json'))
    expect(repair.t).toBe('workspace.repair')
    if (repair.t === 'workspace.repair') {
      expect(repair.repo.workBranch).toBe('feat/refund')
    }

    const repairRes = DaemonToServer.parse(readFixture('d2s.workspace.repair.result.json'))
    expect(repairRes).toMatchObject({
      t: 'workspace.repair.result',
      requestId: 'q-repair-1',
      error: null,
      path: '/home/alice/gonggong/workspaces/demo/bot/app',
      git: { branch: 'feat/checkout', backing: 'worktree' },
    })

    const migrate = ServerToDaemon.parse(readFixture('s2d.workspace.migrate.json'))
    expect(migrate.t).toBe('workspace.migrate')
    if (migrate.t === 'workspace.migrate') {
      expect(migrate.repo.workBranch).toBe('feat/checkout')
    }

    const migrateRes = DaemonToServer.parse(readFixture('d2s.workspace.migrate.result.json'))
    expect(migrateRes).toMatchObject({
      t: 'workspace.migrate.result',
      requestId: 'q-migrate-1',
      error: null,
      path: '/home/alice/gonggong/workspaces/demo/bot/app',
      git: { branch: 'feat/checkout', backing: 'worktree' },
    })

    const runStart = ServerToDaemon.parse(readFixture('s2d.run.start.worktree.json'))
    expect(runStart.t).toBe('run.start')
    if (runStart.t === 'run.start') {
      expect(runStart.workspace.allowWorktree).toBe(true)
      expect(runStart.workspace.repo?.workBranch).toBe('feat/refund')
    }

    const state = DaemonToServer.parse(readFixture('d2s.workspace.state.worktree.json'))
    expect(state.t).toBe('workspace.state')
    if (state.t === 'workspace.state') {
      expect(state.git?.backing).toBe('worktree')
    }

    const broken = DaemonToServer.parse(readFixture('d2s.workspace.state.worktree-broken.json'))
    expect(broken.t).toBe('workspace.state')
    if (broken.t === 'workspace.state') {
      expect(broken.reason).toBe('worktree_broken')
    }

    const wsRes = DaemonToServer.parse(readFixture('d2s.workspaces.result.worktree.json'))
    expect(wsRes.t).toBe('workspaces.result')
    if (wsRes.t === 'workspaces.result') {
      expect(wsRes.entries[0]?.backing).toBe('worktree')
      expect(wsRes.entries[0]?.cacheKey).toBe('git.corp/pay/pay-server')
    }

    const refs = DaemonToServer.parse(readFixture('d2s.git.refs.result.worktree.json'))
    expect(refs.t).toBe('git.refs.result')
    if (refs.t === 'git.refs.result') {
      expect(refs.branches[1]?.checkedOutElsewhere).toBe(true)
    }

    const act = DaemonToServer.parse(readFixture('d2s.git.action.result.branch-in-use.json'))
    expect(act.t).toBe('git.action.result')
    if (act.t === 'git.action.result') {
      expect(act.detail?.code).toBe('branch_in_use_by_worktree')
    }
  })
})
