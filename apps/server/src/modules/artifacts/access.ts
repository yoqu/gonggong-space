import type { ArtifactAccess } from '@gonggong/protocol'
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/client.js'
import {
  artifactMembers,
  artifacts,
  bots,
  groupMembers,
  groups,
  teamMembers,
  teams,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { findMember, inTeamOfGroup } from '../groups/service.js'
import {
  artifactWorkType,
  canEditWorkType,
  getWorkPermission,
  isWorkAdminForType,
} from './doc-permissions.js'

export type Artifact = typeof artifacts.$inferSelect
type Read = Pick<Db, 'select'>

export async function findArtifact(db: Read, id: string) {
  if (!isUuid(id)) return undefined
  const [a] = await db.select().from(artifacts).where(eq(artifacts.id, id))
  return a
}

/** Who manages an artifact: a work admin for its type in the team, its owner, or for legacy unowned rows, its bot owner / group admin. */
export async function isArtifactManager(ctx: Ctx, a: Artifact, userId: string, isAdmin: boolean) {
  const [perm, type] = await Promise.all([getWorkPermission(ctx.db, userId), artifactWorkType(ctx.db, a)])
  if (isWorkAdminForType(perm, type) && (await inTeamOfGroup(ctx, a.groupId, userId))) return true
  if (!canEditWorkType(perm, type)) return false
  if (a.createdBy) return a.createdBy === userId
  if (isAdmin) return true
  if (!a.botId) return false
  const [bot] = await ctx.db.select({ ownerId: bots.ownerId }).from(bots).where(eq(bots.id, a.botId))
  return bot?.ownerId === userId
}

/** What `userId` was given on `a` (作品权限). */
async function grantOf(db: Read, artifactId: string, userId: string) {
  const [g] = await db
    .select({ role: artifactMembers.role })
    .from(artifactMembers)
    .where(and(eq(artifactMembers.artifactId, artifactId), eq(artifactMembers.userId, userId)))
  return g?.role as ArtifactAccess | undefined
}

/** The people `a` reaches beyond its group: its owner and those given access, for realtime. */
export async function artifactGrantees(db: Read, a: Artifact): Promise<string[]> {
  const rows = await db
    .select({ userId: artifactMembers.userId })
    .from(artifactMembers)
    .where(eq(artifactMembers.artifactId, a.id))
  return [...(a.createdBy ? [a.createdBy] : []), ...rows.map((r) => r.userId)]
}

type Access = { access: ArtifactAccess; teamId: string; manager: boolean }

/**
 * The caller's access to `a`: owner has full edit & manage; designated collaborators get their granted role;
 * bound group members get view-only access (when visibility !== 'private'); team members get view when team-visible.
 */
export async function artifactAccess(
  ctx: Ctx,
  a: Artifact,
  userId: string,
): Promise<Access | 'private' | null> {
  const m = await findMember(ctx, a.groupId, userId)
  const teamId = m?.group.teamId ?? (await inTeamOfGroup(ctx, a.groupId, userId))
  if (!teamId) return null
  const [perm, type] = await Promise.all([getWorkPermission(ctx.db, userId), artifactWorkType(ctx.db, a)])
  if (isWorkAdminForType(perm, type)) return { access: 'edit', teamId, manager: true }
  const editable = canEditWorkType(perm, type)
  const cap = (access: ArtifactAccess, manager: boolean): Access =>
    editable ? { access, teamId, manager } : { access: 'view', teamId, manager: false }
  const manager = await isArtifactManager(ctx, a, userId, !!m?.member.isAdmin)
  if (a.createdBy) {
    if (a.createdBy === userId) return cap('edit', true)
    const grant = await grantOf(ctx.db, a.id, userId)
    if (grant) return cap(grant, false)
    if (m) return a.visibility === 'private' ? 'private' : { access: 'view', teamId, manager: false }
    return a.visibility === 'team' ? { access: 'view', teamId, manager: false } : null
  }
  if (m && (a.visibility !== 'private' || manager)) return cap('edit', manager)
  const grant = await grantOf(ctx.db, a.id, userId)
  if (grant) return cap(grant, manager)
  if (m) return 'private'
  return a.visibility === 'team' ? { access: 'view', teamId, manager: editable && manager } : null
}

/** SendMessageReq.foregroundArtifactId kept for any live artifact of the group the sender can view or edit. */
export async function foregroundArtifact(ctx: Ctx, groupId: string, userId: string, id: string) {
  const a = await findArtifact(ctx.db, id)
  if (!a || a.groupId !== groupId || a.archivedAt) return null
  const res = await artifactAccess(ctx, a, userId)
  return res && res !== 'private' ? a.id : null
}

/** An artifact `userId` may look at and present. */
export async function viewArtifact(ctx: Ctx, id: string, userId: string) {
  const a = (await findArtifact(ctx.db, id)) ?? fail('not_found', '产物不存在')
  const res = await artifactAccess(ctx, a, userId)
  if (res === 'private') return fail('forbidden', '仅所有者可见')
  if (!res) return fail('not_found', '群不存在或你已不在群内')
  return { a, access: res.access, teamId: res.teamId, manager: res.manager }
}

/** An artifact `userId` may change (owner, designated collaborator, or legacy group member). */
export async function requireArtifact(ctx: Ctx, id: string, userId: string) {
  const { a, access } = await viewArtifact(ctx, id, userId)
  return access === 'edit' ? a : fail('forbidden', '只能查看，仅所有者和指定协作者可修改')
}

/**
 * Artifacts a run started by `userId` in a group may check out as reference or edit: all non-private bound artifacts
 * (group members can use them as resources), plus private ones owned by or explicitly shared with `userId`.
 */
export const readableBy = (userId: string) =>
  or(
    ne(artifacts.visibility, 'private'),
    eq(artifacts.createdBy, userId),
    sql`exists (select 1 from ${artifactMembers} where ${artifactMembers.artifactId} = ${artifacts.id}
      and ${artifactMembers.userId} = ${userId})`,
    and(
      isNull(artifacts.createdBy),
      or(
        sql`exists (select 1 from ${bots} where ${bots.id} = ${artifacts.botId} and ${bots.ownerId} = ${userId})`,
        sql`exists (select 1 from ${groupMembers} where ${groupMembers.groupId} = ${artifacts.groupId}
          and ${groupMembers.userId} = ${userId} and ${groupMembers.isAdmin})`,
      ),
    ),
  )

export const changeableBy = readableBy

/**
 * Artifacts `userId` may view across any live group of `teamId` (matches `artifactAccess` and `listWorks`):
 * team-visible works, works owned by or explicitly shared with `userId`, or works of groups `userId` is in
 * (respecting private visibility).
 */
export const readableInTeam = (userId: string, teamId: string) =>
  and(
    sql`exists (select 1 from ${groups} g
      join ${teams} t on t.id = g.team_id
      join ${teamMembers} tm on tm.team_id = g.team_id and tm.user_id = ${userId}
      where g.id = ${artifacts.groupId} and g.team_id = ${teamId}
        and g.archived_at is null and t.archived_at is null)`,
    or(
      eq(artifacts.visibility, 'team'),
      eq(artifacts.createdBy, userId),
      sql`exists (select 1 from ${artifactMembers} where ${artifactMembers.artifactId} = ${artifacts.id}
        and ${artifactMembers.userId} = ${userId})`,
      and(
        sql`exists (select 1 from ${groupMembers} where ${groupMembers.groupId} = ${artifacts.groupId}
          and ${groupMembers.userId} = ${userId})`,
        readableBy(userId),
      ),
    ),
  )
