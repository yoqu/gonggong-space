import { z } from 'zod'
import { MAX_ATTACHMENTS, RunConfigPick } from '../common.js'
import { GroupDto } from './groups.js'

// ── Personal Mode ───────────────────────────────────────────────────────────
export const TaskStatus = z.enum(['idle', 'running', 'awaiting', 'completed', 'failed'])
export type TaskStatus = z.infer<typeof TaskStatus>

export const PersonalWorkspaceMode = z.enum(['none', 'local', 'worktree'])
export type PersonalWorkspaceMode = z.infer<typeof PersonalWorkspaceMode>

export const PersonalWorkspaceConfig = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('local'),
    machineId: z.string().uuid(),
    path: z.string().trim().min(1).max(1024),
  }),
])
export type PersonalWorkspaceConfig = z.infer<typeof PersonalWorkspaceConfig>

export const PersonalProjectDto = z.object({
  id: z.string(),
  teamId: z.string(),
  ownerId: z.string(),
  name: z.string(),
  defaultBotId: z.string().nullable(),
  defaultModel: z.string().nullable(),
  workspaceConfig: PersonalWorkspaceConfig,
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type PersonalProjectDto = z.infer<typeof PersonalProjectDto>

export const PersonalTaskDto = z.object({
  id: z.string(),
  group: GroupDto,
  projectId: z.string().nullable(),
  primaryBotId: z.string().nullable(),
  status: TaskStatus,
  titleLocked: z.boolean(),
  workspaceMode: PersonalWorkspaceMode,
  unreadCompleted: z.boolean(),
  archivedAt: z.string().nullable(),
  lastSharedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type PersonalTaskDto = z.infer<typeof PersonalTaskDto>

export const PersonalBootstrapDto = z.object({
  projects: z.array(PersonalProjectDto),
  tasks: z.array(PersonalTaskDto),
  archivedCount: z.number().int().nonnegative(),
})
export type PersonalBootstrapDto = z.infer<typeof PersonalBootstrapDto>

export const CreatePersonalProjectReq = z.object({
  name: z.string().trim().min(1, '填写项目名称').max(60),
  defaultBotId: z.string().uuid().nullable().optional(),
  defaultModel: z.string().trim().max(120).nullable().optional(),
  workspaceConfig: PersonalWorkspaceConfig.default({ kind: 'none' }),
})
export type CreatePersonalProjectReq = z.infer<typeof CreatePersonalProjectReq>

export const UpdatePersonalProjectReq = z.object({
  name: z.string().trim().min(1, '填写项目名称').max(60).optional(),
  defaultBotId: z.string().uuid().nullable().optional(),
  defaultModel: z.string().trim().max(120).nullable().optional(),
  workspaceConfig: PersonalWorkspaceConfig.optional(),
  archived: z.boolean().optional(),
})
export type UpdatePersonalProjectReq = z.infer<typeof UpdatePersonalProjectReq>

export const ReorderPersonalProjectsReq = z.object({
  ids: z.array(z.string().uuid()).max(200),
})
export type ReorderPersonalProjectsReq = z.infer<typeof ReorderPersonalProjectsReq>

export const CreateTaskReq = z.object({
  projectId: z.string().uuid().nullable().optional(),
  botId: z.string().uuid(),
  title: z.string().trim().max(80).optional(),
  body: z.string().max(20000),
  clientId: z.string().min(8),
  attachmentIds: z.array(z.string()).max(MAX_ATTACHMENTS).default([]),
  runOptions: RunConfigPick.optional(),
  workspaceConfig: PersonalWorkspaceConfig.optional(),
})
export type CreateTaskReq = z.infer<typeof CreateTaskReq>

export const UpdateTaskReq = z.object({
  title: z.string().trim().min(1, '填写对话标题').max(80).optional(),
  projectId: z.string().uuid().nullable().optional(),
  primaryBotId: z.string().uuid().nullable().optional(),
  archived: z.boolean().optional(),
})
export type UpdateTaskReq = z.infer<typeof UpdateTaskReq>

export const ShareTaskReq = z
  .object({
    targetGroupId: z.string().uuid(),
    mode: z.enum(['reply', 'artifact']),
    messageId: z.string().uuid().optional(),
    artifactId: z.string().uuid().optional(),
    note: z.string().trim().max(500).default(''),
  })
  .refine((v) => v.mode !== 'reply' || v.messageId !== undefined, {
    message: '选择要分享的回复',
    path: ['messageId'],
  })
  .refine((v) => v.mode !== 'artifact' || v.artifactId !== undefined, {
    message: '选择要分享的作品',
    path: ['artifactId'],
  })
export type ShareTaskReq = z.infer<typeof ShareTaskReq>

export const ShareTaskRes = z.object({
  targetGroupId: z.string(),
  messageId: z.string(),
})
export type ShareTaskRes = z.infer<typeof ShareTaskRes>
