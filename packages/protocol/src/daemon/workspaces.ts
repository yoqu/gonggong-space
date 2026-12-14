import { z } from 'zod'
import { GitStatus, WorkspaceBacking } from '../common.js'

/** Source type of an isolated workspace instance (group-bound repo or local repo on owner's machine). */
export const WorkspaceInstanceSourceKind = z.enum(['group_repo', 'local_path'])
export type WorkspaceInstanceSourceKind = z.infer<typeof WorkspaceInstanceSourceKind>

/** Lifecycle state of a persisted isolated workspace instance. */
export const WorkspaceInstancePhase = z.enum(['preparing', 'verifying', 'ready', 'attention', 'removed'])
export type WorkspaceInstancePhase = z.infer<typeof WorkspaceInstancePhase>

/** Per-submodule verification failure recorded on the daemon and surfaced to the owner. */
export const WorkspaceSubmoduleFailure = z.object({
  path: z.string(),
  expectedOid: z.string(),
  actualOid: z.string().nullable(),
  reason: z.string(),
})
export type WorkspaceSubmoduleFailure = z.infer<typeof WorkspaceSubmoduleFailure>

/** Authoritative isolated workspace metadata mirrored between `<home>/instances.json` and the server. */
export const WorkspaceInstanceRecord = z.object({
  workspaceId: z.string(),
  groupId: z.string(),
  botId: z.string(),
  repoKey: z.string().nullable(),
  sourceKind: WorkspaceInstanceSourceKind,
  sourcePath: z.string().nullable(),
  path: z.string().nullable(),
  branch: z.string(),
  baseRef: z.string(),
  targetCommit: z.string().nullable(),
  backing: WorkspaceBacking.nullable(),
  state: WorkspaceInstancePhase,
  attempt: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  verifiedTop: z.number().int().nonnegative(),
  totalTop: z.number().int().nonnegative(),
  failures: z.array(WorkspaceSubmoduleFailure),
  git: GitStatus.nullable(),
  error: z.string().nullable(),
  errorCode: z.string().nullable(),
  allowNetwork: z.boolean(),
})
export type WorkspaceInstanceRecord = z.infer<typeof WorkspaceInstanceRecord>
