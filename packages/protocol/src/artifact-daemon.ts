import { z } from 'zod'
import { ArtifactKind } from './artifact-kind.js'
import { SyncHash, SyncPath } from './sync.js'

export const ARTIFACT_FILE_MAX_BYTES = 10 * 1024 * 1024
export const ARTIFACT_VERSION_MAX_BYTES = 200 * 1024 * 1024
export const ARTIFACT_MAX_FILES = 500

/** `design/<slug>`, unique in the group. */
export const ArtifactDir = z.string().regex(/^design\/[a-z0-9][a-z0-9-]{0,63}$/)

/** No dot-file segment and no `node_modules`: the daemon never uploads them and refuses to check them out. */
const ArtifactPath = SyncPath.refine(
  (p) => p.split('/').every((s) => !s.startsWith('.') && s !== 'node_modules'),
  {
    message: '路径无效',
  },
)
export const ArtifactFile = z.object({
  path: ArtifactPath,
  hash: SyncHash,
  size: z.number().int().min(0).max(ARTIFACT_FILE_MAX_BYTES),
})
export type ArtifactFile = z.infer<typeof ArtifactFile>
/** At most ARTIFACT_MAX_FILES unique paths totalling ARTIFACT_VERSION_MAX_BYTES. */
export const ArtifactFiles = z
  .array(ArtifactFile)
  .max(ARTIFACT_MAX_FILES)
  .superRefine((files, ctx) => {
    if (new Set(files.map((f) => f.path)).size !== files.length)
      ctx.addIssue({ code: 'custom', message: '路径重复' })
    if (files.reduce((n, f) => n + f.size, 0) > ARTIFACT_VERSION_MAX_BYTES)
      ctx.addIssue({ code: 'custom', message: '超出单版大小上限' })
  })

/** An artifact a run checks out before the agent starts (RunStart.artifacts). */
export const DaemonArtifactRef = z.object({
  id: z.string(),
  dir: ArtifactDir,
  headVersionId: z.string().nullable(),
  digest: SyncHash.nullable(),
  /** Its plugin (name): the turn's copy of it gives the shell screenshots are framed in. */
  plugin: z.string().nullable().default(null),
  /** Older servers send none: they only checked out prototypes. */
  kind: ArtifactKind.default('prototype'),
})
export type DaemonArtifactRef = z.infer<typeof DaemonArtifactRef>
/** GET /api/daemon/artifacts/:id/versions/:versionId */
export const ArtifactManifestRes = z.object({ versionId: z.string(), files: z.array(ArtifactFile) })
export type ArtifactManifestRes = z.infer<typeof ArtifactManifestRes>
/** POST /api/daemon/runs/:runId/artifacts/:id/versions — every blob uploaded first; `submitKey` makes retries idempotent. */
export const ArtifactSubmitReq = z.object({
  parentVersionId: z.string().nullable(),
  /** `local`: changes found on the machine before the run started; `host`: a hosted site (machine routes only). */
  source: z.enum(['run', 'local', 'host']).default('run'),
  submitKey: z.uuid(),
  files: ArtifactFiles,
})
export type ArtifactSubmitReq = z.infer<typeof ArtifactSubmitReq>
/** `head` false with `stale` true: kept as a candidate, the head moved on meanwhile. */
export const ArtifactSubmitRes = z.object({
  versionId: z.string(),
  n: z.number().int().min(1),
  head: z.boolean(),
  stale: z.boolean(),
})
export type ArtifactSubmitRes = z.infer<typeof ArtifactSubmitRes>

/**
 * POST /api/daemon/runs/:runId/sites — the run's bot hosts a workspace dir (relative to its root, '' the root): the
 * site artifact to upload into (made on first use). Uploads go through the machine routes; the head is the parent.
 */
export const SiteOpenReq = z.object({ dir: z.string().max(500), title: z.string().min(1).max(60) })
export type SiteOpenReq = z.infer<typeof SiteOpenReq>
export const SiteOpenRes = z.object({ artifactId: z.string() })
export type SiteOpenRes = z.infer<typeof SiteOpenRes>
