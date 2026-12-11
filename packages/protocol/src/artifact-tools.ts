import { z } from 'zod'
import { GONGGONG_TOOL_TITLES } from './tool-titles.js'

// ── Hosted artifact / work tools (agent-facing, not translated) ──────────────

const artifactRef = z
  .string()
  .min(1)
  .max(300)
  .describe('Work / artifact id, /works/<id> URL, or exact title (see artifact_list)')

export const ArtifactListArgs = z.object({
  q: z.string().max(100).describe('Keyword in title').optional(),
  scope: z
    .enum(['team', 'group'])
    .describe('team: every work the turn initiator may view in this team (default) / group: this group only')
    .optional(),
})

export const ArtifactGetArgs = z.object({
  artifact: artifactRef,
  path: z
    .string()
    .min(1)
    .max(255)
    .describe(
      "Read this file's content instead of the overview (e.g. tokens.css, DESIGN.md, screens/home.html)",
    )
    .optional(),
  version: z
    .number()
    .int()
    .min(1)
    .describe('Version number (e.g. 3 for v3); default current head')
    .optional(),
  offset: z.number().int().min(0).describe('Start line (0-based) when reading a file with path').optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .describe('Max lines to return when reading a file with path')
    .optional(),
})

export const ArtifactCheckoutArgs = z.object({
  artifact: artifactRef,
})

export const ARTIFACT_TOOLS = {
  artifact_list: {
    title: GONGGONG_TOOL_TITLES.artifact_list,
    description:
      'Works (artifacts: prototypes, slides, docs, sites…) the turn initiator may view in this team (this group, other groups and standalone works): title, type, source group, access, updated time and id.',
    input: ArtifactListArgs,
  },
  artifact_get: {
    title: GONGGONG_TOOL_TITLES.artifact_get,
    description:
      "Read a work (artifact) the turn initiator may view in this team right away — by id, /works/<id> URL, or title: overview (version, screens, file list) or one file's content with path. Works across groups in the same turn without checkout.",
    input: ArtifactGetArgs,
  },
  artifact_checkout: {
    title: GONGGONG_TOOL_TITLES.artifact_checkout,
    description:
      'Check out a hosted artifact (design/<slug>/, the server copy wins) into the workspace for the next turn (cross-group works are checked out as read-only reference). For reading files right now, use artifact_get instead.',
    input: ArtifactCheckoutArgs,
  },
} as const
