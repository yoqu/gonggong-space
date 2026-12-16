import { describe, expect, it } from 'vitest'
import {
  ArtifactDto,
  CreatePersonalProjectReq,
  CreateTaskReq,
  GroupDto,
  GroupKind,
  MAX_ATTACHMENTS,
  PersonalBootstrapDto,
  PersonalProjectDto,
  PersonalTaskDto,
  PersonalWorkspaceConfig,
  PersonalWorkspaceMode,
  protocolEn,
  ReorderPersonalProjectsReq,
  SearchQuery,
  SearchResultDto,
  SearchScope,
  ShareTaskReq,
  ShareTaskRes,
  TaskStatus,
  UpdatePersonalProjectReq,
  UpdateTaskReq,
  WebEvent,
  WorkDto,
} from './index.js'

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'
const UUID_3 = '33333333-3333-4333-8333-333333333333'
const UUID_4 = '44444444-4444-4444-8444-444444444444'
const ISO = '2026-12-16T00:00:00.000Z'

const sampleGroupDto = {
  id: UUID_1,
  teamId: UUID_2,
  name: '重构登录流',
  kind: 'task' as const,
  avatar: null,
  mode: 'partition' as const,
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  repo: null,
  members: [{ userId: UUID_3, name: '张三', avatar: null, isAdmin: true }],
  botIds: [UUID_4],
  unread: 0,
  lastSeq: 1,
  last: '你好',
  pinned: false,
  notifyLevel: 'mentions' as const,
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
}

const sampleProjectDto = {
  id: UUID_1,
  teamId: UUID_2,
  ownerId: UUID_3,
  name: '个人工作台',
  defaultBotId: UUID_4,
  defaultModel: 'claude-sonnet-4-6',
  workspaceConfig: { kind: 'local' as const, machineId: UUID_2, path: '/Users/me/code/app' },
  sortOrder: 0,
  archivedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
}

const sampleTaskDto = {
  id: UUID_1,
  group: sampleGroupDto,
  projectId: UUID_1,
  primaryBotId: UUID_4,
  status: 'idle' as const,
  titleLocked: false,
  workspaceMode: 'local' as const,
  unreadCompleted: false,
  archivedAt: null,
  lastSharedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
}

describe('personal mode groupKind extensions', () => {
  it('supports task in GroupKind and GroupDto', () => {
    expect(GroupKind.options).toEqual(['group', 'dm', 'works', 'task'])
    expect(GroupKind.parse('task')).toBe('task')
    expect(GroupDto.parse(sampleGroupDto).kind).toBe('task')
  })

  it('supports task in ArtifactDto.groupKind and WorkDto.groupKind', () => {
    expect(ArtifactDto.shape.groupKind.parse('task')).toBe('task')
    expect(ArtifactDto.shape.groupKind.parse(undefined)).toBeUndefined()
    expect(WorkDto.shape.groupKind.parse('task')).toBe('task')
  })
})

describe('personal mode enums and workspace config', () => {
  it('validates TaskStatus and PersonalWorkspaceMode', () => {
    for (const s of ['idle', 'running', 'awaiting', 'completed', 'failed']) {
      expect(TaskStatus.parse(s)).toBe(s)
    }
    expect(TaskStatus.safeParse('paused').success).toBe(false)

    for (const m of ['none', 'local', 'worktree']) {
      expect(PersonalWorkspaceMode.parse(m)).toBe(m)
    }
    expect(PersonalWorkspaceMode.safeParse('managed').success).toBe(false)
  })

  it('validates PersonalWorkspaceConfig discriminated union', () => {
    expect(PersonalWorkspaceConfig.parse({ kind: 'none' })).toEqual({ kind: 'none' })
    expect(
      PersonalWorkspaceConfig.parse({ kind: 'local', machineId: UUID_1, path: '  /Users/me/repo  ' }),
    ).toEqual({
      kind: 'local',
      machineId: UUID_1,
      path: '/Users/me/repo',
    })
    expect(PersonalWorkspaceConfig.safeParse({ kind: 'local', machineId: 'bad', path: '/a' }).success).toBe(
      false,
    )
    expect(PersonalWorkspaceConfig.safeParse({ kind: 'local', machineId: UUID_1, path: '   ' }).success).toBe(
      false,
    )
    expect(
      PersonalWorkspaceConfig.safeParse({ kind: 'local', machineId: UUID_1, path: 'a'.repeat(1025) }).success,
    ).toBe(false)
    expect(PersonalWorkspaceConfig.safeParse({ kind: 'worktree' }).success).toBe(false)
  })
})

describe('personal project and task DTOs', () => {
  it('parses project, task, and bootstrap DTOs', () => {
    expect(PersonalProjectDto.parse(sampleProjectDto)).toEqual(sampleProjectDto)
    expect(PersonalTaskDto.parse(sampleTaskDto)).toEqual(sampleTaskDto)
    expect(
      PersonalBootstrapDto.parse({
        projects: [sampleProjectDto],
        tasks: [sampleTaskDto],
        archivedCount: 2,
      }),
    ).toEqual({
      projects: [sampleProjectDto],
      tasks: [sampleTaskDto],
      archivedCount: 2,
    })
    expect(PersonalBootstrapDto.safeParse({ projects: [], tasks: [], archivedCount: -1 }).success).toBe(false)
    expect(PersonalBootstrapDto.safeParse({ projects: [], tasks: [], archivedCount: 1.5 }).success).toBe(
      false,
    )
  })
})

describe('personal request and response schemas', () => {
  it('validates CreatePersonalProjectReq with defaults and constraints', () => {
    expect(CreatePersonalProjectReq.parse({ name: '  测试项目  ' })).toEqual({
      name: '测试项目',
      workspaceConfig: { kind: 'none' },
    })
    expect(
      CreatePersonalProjectReq.parse({
        name: '项目A',
        defaultBotId: null,
        defaultModel: '  opus  ',
        workspaceConfig: { kind: 'local', machineId: UUID_1, path: '/tmp/ws' },
      }),
    ).toEqual({
      name: '项目A',
      defaultBotId: null,
      defaultModel: 'opus',
      workspaceConfig: { kind: 'local', machineId: UUID_1, path: '/tmp/ws' },
    })

    const blank = CreatePersonalProjectReq.safeParse({ name: '   ' })
    expect(blank.success).toBe(false)
    if (!blank.success) expect(blank.error.issues[0]?.message).toBe('填写项目名称')

    expect(CreatePersonalProjectReq.safeParse({ name: 'a'.repeat(61) }).success).toBe(false)
    expect(CreatePersonalProjectReq.safeParse({ name: 'a', defaultBotId: 'not-uuid' }).success).toBe(false)
    expect(CreatePersonalProjectReq.safeParse({ name: 'a', defaultModel: 'm'.repeat(121) }).success).toBe(
      false,
    )
  })

  it('validates UpdatePersonalProjectReq and ReorderPersonalProjectsReq', () => {
    expect(UpdatePersonalProjectReq.parse({})).toEqual({})
    expect(UpdatePersonalProjectReq.parse({ name: ' 新名字 ', archived: true })).toEqual({
      name: '新名字',
      archived: true,
    })
    const blank = UpdatePersonalProjectReq.safeParse({ name: '' })
    expect(blank.success).toBe(false)
    if (!blank.success) expect(blank.error.issues[0]?.message).toBe('填写项目名称')

    expect(ReorderPersonalProjectsReq.parse({ ids: [UUID_1, UUID_2] })).toEqual({ ids: [UUID_1, UUID_2] })
    expect(ReorderPersonalProjectsReq.safeParse({ ids: ['bad'] }).success).toBe(false)
    expect(
      ReorderPersonalProjectsReq.safeParse({ ids: Array.from({ length: 201 }, () => UUID_1) }).success,
    ).toBe(false)
  })

  it('validates CreateTaskReq and UpdateTaskReq', () => {
    expect(
      CreateTaskReq.parse({
        botId: UUID_1,
        body: '帮我分析一下',
        clientId: 'client-1234',
      }),
    ).toEqual({
      botId: UUID_1,
      body: '帮我分析一下',
      clientId: 'client-1234',
      attachmentIds: [],
    })
    expect(
      CreateTaskReq.parse({
        projectId: null,
        botId: UUID_1,
        title: '  标题  ',
        body: '',
        clientId: '12345678',
        attachmentIds: ['att-1'],
        runOptions: { model: 'sonnet', effort: 'high' },
        workspaceConfig: { kind: 'none' },
      }),
    ).toEqual({
      projectId: null,
      botId: UUID_1,
      title: '标题',
      body: '',
      clientId: '12345678',
      attachmentIds: ['att-1'],
      runOptions: { model: 'sonnet', effort: 'high' },
      workspaceConfig: { kind: 'none' },
    })

    expect(CreateTaskReq.safeParse({ botId: 'bad', body: 'hi', clientId: '12345678' }).success).toBe(false)
    expect(CreateTaskReq.safeParse({ botId: UUID_1, body: 'hi', clientId: 'short' }).success).toBe(false)
    expect(
      CreateTaskReq.safeParse({ botId: UUID_1, body: 'x'.repeat(20001), clientId: '12345678' }).success,
    ).toBe(false)
    expect(
      CreateTaskReq.safeParse({
        botId: UUID_1,
        title: 't'.repeat(81),
        body: 'hi',
        clientId: '12345678',
      }).success,
    ).toBe(false)
    expect(
      CreateTaskReq.safeParse({
        botId: UUID_1,
        body: 'hi',
        clientId: '12345678',
        attachmentIds: Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => `a${i}`),
      }).success,
    ).toBe(false)

    expect(UpdateTaskReq.parse({ title: '  新任务  ', projectId: null, archived: false })).toEqual({
      title: '新任务',
      projectId: null,
      archived: false,
    })
    const blankTitle = UpdateTaskReq.safeParse({ title: '  ' })
    expect(blankTitle.success).toBe(false)
    if (!blankTitle.success) expect(blankTitle.error.issues[0]?.message).toBe('填写对话标题')
  })

  it('validates ShareTaskReq mode refinements and ShareTaskRes', () => {
    expect(
      ShareTaskReq.parse({
        targetGroupId: UUID_1,
        mode: 'reply',
        messageId: UUID_2,
        note: '  供参考  ',
      }),
    ).toEqual({
      targetGroupId: UUID_1,
      mode: 'reply',
      messageId: UUID_2,
      note: '供参考',
    })
    expect(
      ShareTaskReq.parse({
        targetGroupId: UUID_1,
        mode: 'artifact',
        artifactId: UUID_3,
      }),
    ).toEqual({
      targetGroupId: UUID_1,
      mode: 'artifact',
      artifactId: UUID_3,
      note: '',
    })

    const missingReply = ShareTaskReq.safeParse({ targetGroupId: UUID_1, mode: 'reply' })
    expect(missingReply.success).toBe(false)
    if (!missingReply.success) {
      expect(missingReply.error.issues[0]?.message).toBe('选择要分享的回复')
      expect(missingReply.error.issues[0]?.path).toEqual(['messageId'])
    }

    const missingArtifact = ShareTaskReq.safeParse({ targetGroupId: UUID_1, mode: 'artifact' })
    expect(missingArtifact.success).toBe(false)
    if (!missingArtifact.success) {
      expect(missingArtifact.error.issues[0]?.message).toBe('选择要分享的作品')
      expect(missingArtifact.error.issues[0]?.path).toEqual(['artifactId'])
    }

    expect(
      ShareTaskReq.safeParse({
        targetGroupId: UUID_1,
        mode: 'reply',
        messageId: UUID_2,
        note: 'n'.repeat(501),
      }).success,
    ).toBe(false)

    expect(ShareTaskRes.parse({ targetGroupId: UUID_1, messageId: UUID_2 })).toEqual({
      targetGroupId: UUID_1,
      messageId: UUID_2,
    })
  })
})

describe('search scope and personal WebEvents', () => {
  it('validates SearchScope, SearchQuery default scope, and SearchResultDto.groupKind', () => {
    for (const scope of ['collab', 'personal', 'all']) {
      expect(SearchScope.parse(scope)).toBe(scope)
    }
    expect(SearchScope.safeParse('team').success).toBe(false)
    expect(SearchQuery.parse({ q: 'hello', tab: 'msg' })).toEqual({
      q: 'hello',
      tab: 'msg',
      scope: 'collab',
    })
    expect(SearchQuery.parse({ q: 'hello', tab: 'run', scope: 'personal' })).toEqual({
      q: 'hello',
      tab: 'run',
      scope: 'personal',
    })

    const baseHit = {
      kind: 'msg' as const,
      title: 'hello',
      sub: 'sub',
      groupId: UUID_1,
      messageId: UUID_2,
      runId: null,
      at: ISO,
    }
    expect(SearchResultDto.parse(baseHit)).toEqual(baseHit)
    expect(SearchResultDto.parse({ ...baseHit, groupKind: 'task' }).groupKind).toBe('task')
  })

  it('parses personal realtime WebEvent variants', () => {
    expect(WebEvent.parse({ t: 'personal.taskUpdated', task: sampleTaskDto })).toEqual({
      t: 'personal.taskUpdated',
      task: sampleTaskDto,
    })
    expect(WebEvent.parse({ t: 'personal.taskRemoved', taskId: UUID_1 })).toEqual({
      t: 'personal.taskRemoved',
      taskId: UUID_1,
    })
    expect(WebEvent.parse({ t: 'personal.projectUpdated', project: sampleProjectDto })).toEqual({
      t: 'personal.projectUpdated',
      project: sampleProjectDto,
    })
    expect(WebEvent.parse({ t: 'personal.projectRemoved', projectId: UUID_1 })).toEqual({
      t: 'personal.projectRemoved',
      projectId: UUID_1,
    })
    expect(WebEvent.safeParse({ t: 'personal.taskRemoved' }).success).toBe(false)
  })

  it('includes English translations in protocolEn for all new Chinese validation messages', () => {
    for (const key of ['填写项目名称', '填写对话标题', '选择要分享的回复', '选择要分享的作品'] as const) {
      const value = protocolEn[key]
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(0)
      expect(/[\u4e00-\u9fff]/.test(value)).toBe(false)
    }
  })
})
