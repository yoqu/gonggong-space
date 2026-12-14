import {
  ALL_WORK_TYPES,
  type ArtifactKind,
  type PluginManifest,
  type WorkDocRole,
  type WorkPermissionDto,
  type WorkType,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import type { Db } from '../../db/client.js'
import { type artifacts, pluginVersions, workMemberPermissions } from '../../db/schema.js'

type Read = Pick<Db, 'select'>
type ArtifactTypeInput = Pick<typeof artifacts.$inferSelect, 'kind' | 'siteDir' | 'pluginVersionId'>

/** Default permission for members without an explicit row: collaborator with all document types. */
export const DEFAULT_WORK_PERMISSION: WorkPermissionDto = {
  role: 'collaborator',
  allowedTypes: [...ALL_WORK_TYPES],
}

export function resolveWorkType(
  kind: ArtifactKind,
  site: boolean,
  manifest: PluginManifest | null,
): WorkType {
  if (site || kind === 'site') return 'site'
  if (kind !== 'prototype') return kind
  const category = manifest?.category ?? 'web'
  return category === 'web' ? 'prototype' : category === 'deck' ? 'slides' : 'other'
}

export function normalizeWorkPermission(
  role: WorkDocRole,
  allowedTypes?: readonly WorkType[],
): WorkPermissionDto {
  if (role === 'reader') return { role: 'reader', allowedTypes: [] }
  const deduped = allowedTypes ? ALL_WORK_TYPES.filter((t) => allowedTypes.includes(t)) : [...ALL_WORK_TYPES]
  return { role, allowedTypes: deduped }
}

export async function getWorkPermission(db: Read, userId: string): Promise<WorkPermissionDto> {
  const [row] = await db
    .select({ role: workMemberPermissions.role, allowedTypes: workMemberPermissions.allowedTypes })
    .from(workMemberPermissions)
    .where(eq(workMemberPermissions.userId, userId))
  if (!row) return { role: DEFAULT_WORK_PERMISSION.role, allowedTypes: [...ALL_WORK_TYPES] }
  return normalizeWorkPermission(row.role, row.allowedTypes)
}

export async function artifactWorkType(db: Read, a: ArtifactTypeInput): Promise<WorkType> {
  if (a.siteDir !== null || a.kind === 'site') return 'site'
  if (a.kind !== 'prototype') return a.kind as WorkType
  if (!a.pluginVersionId) return 'prototype'
  const [pv] = await db
    .select({ manifest: pluginVersions.manifest })
    .from(pluginVersions)
    .where(eq(pluginVersions.id, a.pluginVersionId))
  return resolveWorkType('prototype', false, (pv?.manifest as PluginManifest | undefined) ?? null)
}

export const isWorkAdminForType = (perm: WorkPermissionDto, type: WorkType) =>
  perm.role === 'admin' && perm.allowedTypes.includes(type)

export const canEditWorkType = (perm: WorkPermissionDto, type: WorkType) =>
  perm.role !== 'reader' && perm.allowedTypes.includes(type)
