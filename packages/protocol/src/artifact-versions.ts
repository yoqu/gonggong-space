import { z } from 'zod'
import { ArtifactVersionKind, ArtifactVersionSource, ArtifactVersionSummary } from './artifacts.js'

// ── Prototype version management (manual milestones, session sealing, presence & safe restore) ──

/** POST /api/artifacts/:id/versions/manual — saves the current state (or `versionId`) as a named milestone. */
export const ArtifactManualVersionReq = z.object({
  label: z.string().trim().min(1).max(60),
  versionId: z.string().optional(),
  sessionId: z.string().trim().min(1).max(64).optional(),
})
export type ArtifactManualVersionReq = z.infer<typeof ArtifactManualVersionReq>

/** PATCH /api/artifacts/:id/versions/:vid — renames a manual version milestone. */
export const ArtifactRenameVersionReq = z.object({
  label: z.string().trim().min(1).max(60),
})
export type ArtifactRenameVersionReq = z.infer<typeof ArtifactRenameVersionReq>

/** POST /api/artifacts/:id/versions/seal — seals an editing session's latest action into an auto-saved version. */
export const ArtifactSealSessionReq = z.object({
  sessionId: z.string().trim().min(1).max(64),
})
export type ArtifactSealSessionReq = z.infer<typeof ArtifactSealSessionReq>

export const ArtifactSealSessionRes = z.object({
  sealed: z.boolean(),
  versionId: z.string().nullable(),
})
export type ArtifactSealSessionRes = z.infer<typeof ArtifactSealSessionRes>

/** PUT /api/artifacts/:id/presence — heartbeats active collaborative editing on this artifact. */
export const ArtifactPresenceReq = z.object({
  sessionId: z.string().trim().min(1).max(64),
  active: z.boolean().optional(),
})
export type ArtifactPresenceReq = z.infer<typeof ArtifactPresenceReq>

/** POST /api/artifacts/:id/versions/:vid/restore — optional body; `backup: true` backs up head and creates a restored version. */
export const ArtifactRestoreVersionReq = z.object({
  backup: z.boolean().optional(),
})
export type ArtifactRestoreVersionReq = z.infer<typeof ArtifactRestoreVersionReq>

export const ArtifactCollaboratorDto = z.object({
  userId: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
  since: z.string(),
})
export type ArtifactCollaboratorDto = z.infer<typeof ArtifactCollaboratorDto>

export const ArtifactSubsequentChangeDto = z.object({
  versionId: z.string(),
  n: z.number().int().min(1),
  kind: ArtifactVersionKind,
  label: z.string().nullable(),
  summary: z.string().nullable(),
  source: ArtifactVersionSource,
  authorId: z.string().nullable(),
  authorName: z.string().nullable(),
  authorAvatar: z.string().nullable(),
  createdAt: z.string(),
})
export type ArtifactSubsequentChangeDto = z.infer<typeof ArtifactSubsequentChangeDto>

/** GET /api/artifacts/:id/versions/:vid/restore-check — pre-restore conflict & collaborator check. */
export const ArtifactRestoreCheckRes = z.object({
  target: ArtifactVersionSummary,
  currentHead: ArtifactVersionSummary.nullable(),
  activeCollaborators: z.array(ArtifactCollaboratorDto),
  activeBot: z.object({ botId: z.string(), name: z.string(), avatar: z.string().nullable() }).nullable(),
  otherChanges: z.array(ArtifactSubsequentChangeDto),
  laterVersionCount: z.number().int().min(0),
})
export type ArtifactRestoreCheckRes = z.infer<typeof ArtifactRestoreCheckRes>
