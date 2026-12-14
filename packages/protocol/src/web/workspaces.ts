import { z } from 'zod'
import { GitStatus, WorkspaceBacking } from '../common.js'
import {
  WorkspaceInstancePhase,
  WorkspaceInstanceSourceKind,
  WorkspaceSubmoduleFailure,
} from '../daemon/workspaces.js'
import { isGitRefName } from '../repo.js'

const hasControl = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

const workspaceBaseRef = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((s) => !s.startsWith('-') && !/\s/.test(s) && !hasControl(s), '无效的修订')

const workspaceBranchName = z.string().trim().min(1).max(255).refine(isGitRefName, '无效的分支或标签名')

/** Web DTO for one isolated workspace instance of a (group, bot); non-owners receive redacted paths and failures. */
export const WorkspaceInstanceDto = z.object({
  id: z.string(),
  machineId: z.string(),
  groupId: z.string(),
  botId: z.string(),
  repoKey: z.string().nullable(),
  sourceKind: WorkspaceInstanceSourceKind,
  sourcePath: z.string().nullable(),
  path: z.string().nullable(),
  baseRef: z.string(),
  targetCommit: z.string().nullable(),
  branch: z.string(),
  newBranch: z.boolean(),
  backing: WorkspaceBacking.nullable(),
  state: WorkspaceInstancePhase,
  attempt: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  allowNetwork: z.boolean(),
  autoSwitch: z.boolean(),
  verifiedTop: z.number().int().nonnegative(),
  totalTop: z.number().int().nonnegative(),
  failures: z.array(WorkspaceSubmoduleFailure),
  failureCount: z.number().int().nonnegative(),
  git: GitStatus.nullable(),
  error: z.string().nullable(),
  errorCode: z.string().nullable(),
  active: z.boolean(),
  removable: z.boolean(),
  redacted: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type WorkspaceInstanceDto = z.infer<typeof WorkspaceInstanceDto>

/** Shared extra repo mapping displayed when switching into an isolated workspace. */
export const SharedExtraRepoDto = z.object({
  id: z.string(),
  url: z.string(),
  branch: z.string(),
  localPath: z.string().nullable(),
})
export type SharedExtraRepoDto = z.infer<typeof SharedExtraRepoDto>

/** Unified workspace listing for GET /api/groups/:id/bots/:botId/workspaces. */
export const BotWorkspacesDto = z.object({
  activeKind: z.enum(['managed', 'cd', 'isolated']),
  activeWorkspaceId: z.string().nullable(),
  bindingVersion: z.number().int().positive(),
  defaultManagedPath: z.string().nullable().optional(),
  savedCdPath: z.string().nullable().optional(),
  hasSavedCd: z.boolean().optional(),
  extraDirsSuspended: z.boolean(),
  sharedExtraRepos: z.array(SharedExtraRepoDto),
  instances: z.array(WorkspaceInstanceDto),
  capabilities: z.object({
    worktreeSubmoduleGuard: z.boolean(),
    isolatedWorkspace: z.boolean(),
  }),
})
export type BotWorkspacesDto = z.infer<typeof BotWorkspacesDto>

/** POST /api/groups/:id/bots/:botId/workspaces */
export const CreateWorkspaceInstanceReq = z.object({
  sourceKind: WorkspaceInstanceSourceKind,
  localPath: z.string().trim().min(1).max(4096).nullable().optional(),
  baseRef: workspaceBaseRef,
  branch: workspaceBranchName,
  newBranch: z.boolean().default(true),
  allowNetwork: z.boolean().optional(),
  autoSwitch: z.boolean().optional(),
  force: z.boolean().optional(),
  requestId: z.string().trim().min(1).max(128),
})
export type CreateWorkspaceInstanceReq = z.infer<typeof CreateWorkspaceInstanceReq>

/** POST /api/groups/:id/bots/:botId/workspaces/:workspaceId/retry */
export const RetryWorkspaceInstanceReq = z.object({
  allowNetwork: z.boolean().optional(),
  autoSwitch: z.boolean().optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
})
export type RetryWorkspaceInstanceReq = z.infer<typeof RetryWorkspaceInstanceReq>

/** POST /api/groups/:id/bots/:botId/workspaces/switch */
export const SwitchWorkspaceReq = z.object({
  targetKind: z.enum(['isolated', 'managed', 'cd']),
  workspaceId: z.string().nullable().optional(),
  cdPath: z.string().trim().min(1).max(4096).nullable().optional(),
  expectedBindingVersion: z.number().int().positive(),
  confirmSharedExtraRepos: z.boolean().optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
})
export type SwitchWorkspaceReq = z.infer<typeof SwitchWorkspaceReq>

/** POST /api/groups/:id/bots/:botId/workspaces/:workspaceId/remove */
export const RemoveWorkspaceInstanceReq = z.object({
  restore: z.boolean().optional(),
})
export type RemoveWorkspaceInstanceReq = z.infer<typeof RemoveWorkspaceInstanceReq>
