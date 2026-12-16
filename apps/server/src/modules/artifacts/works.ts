import {
  type ArtifactAccess,
  type ArtifactKind,
  type ArtifactMemberDto,
  type ArtifactVisibility,
  createsArtifacts,
  type PluginManifest,
  type ProtocolKey,
  type TrashWorkDto,
  type WorkDto,
  type WorkGroupDto,
  type WorkViewerBriefDto,
  type WorkViewerDto,
} from '@gonggong/protocol'
import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  artifactAnnotations,
  artifactMembers,
  artifacts,
  artifactThreads,
  artifactVersions,
  bots,
  groupMembers,
  groups,
  pluginVersions,
  previewShares,
  previews,
  teamMembers,
  teams,
  users,
} from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { findMember, inTeamOfGroup } from '../groups/service.js'
import { groupTitle, translateGroupTitle } from '../groups/title.js'
import { forgetGuests } from '../messages/guests.js'
import { postEvent } from '../messages/service.js'
import { sanitizeForShare } from '../personal/sanitize.js'
import { groupPluginLists, pluginsOn } from '../plugins/service.js'
import { avatarUrl } from '../users/dto.js'
import {
  artifactWorkType,
  canEditWorkType,
  getWorkPermission,
  isWorkAdminForType,
  resolveWorkType,
} from './doc-permissions.js'
import { type Artifact, cardOf, findArtifact, refreshCard, thumbnailUrl, viewArtifact } from './service.js'
import { revokeArtifactShare } from './share.js'

const EVENT: Record<ArtifactVisibility, ProtocolKey> = {
  private: '{user} 把「{title}」设为仅所有者可见',
  group: '{user} 把「{title}」设为本群可见',
  team: '{user} 把「{title}」设为团队可见',
}

/** Its owner sets who may open it; the bound group hears of it. */
export async function setVisibility(
  ctx: Ctx,
  me: { id: string; name: string },
  { a, manager }: { a: Artifact; manager: boolean },
  visibility: ArtifactVisibility,
) {
  if (!manager) return fail('forbidden', '只有作品所有者或文档管理员能修改可见范围')
  if (a.visibility === visibility) return a
  const [updated] = await ctx.db
    .update(artifacts)
    .set({ visibility })
    .where(eq(artifacts.id, a.id))
    .returning()
  await refreshCard(ctx, a.id)
  const [g] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
  if (g?.kind === 'group')
    await postEvent(ctx, a.groupId, EVENT[visibility], { user: me.name, title: a.title })
  return updated as Artifact
}

/** GET /api/artifacts/:id/viewers — full list of people who can open `a`, owner first then explicit grants, group, team. */
export async function listArtifactViewers(ctx: Ctx, a: Artifact, teamId: string): Promise<WorkViewerDto[]> {
  const [groupRow] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
  const [ownerRow, explicitRows, groupRows, teamRows] = await Promise.all([
    a.createdBy
      ? ctx.db
          .select({ userId: users.id, name: users.name, avatar: users.avatar })
          .from(users)
          .where(and(eq(users.id, a.createdBy), isNull(users.disabledAt)))
      : Promise.resolve([]),
    ctx.db
      .select({ userId: users.id, name: users.name, avatar: users.avatar, role: artifactMembers.role })
      .from(artifactMembers)
      .innerJoin(users, and(eq(users.id, artifactMembers.userId), isNull(users.disabledAt)))
      .where(eq(artifactMembers.artifactId, a.id))
      .orderBy(asc(artifactMembers.createdAt)),
    a.visibility === 'group' && groupRow?.kind === 'group'
      ? ctx.db
          .select({ userId: users.id, name: users.name, avatar: users.avatar })
          .from(groupMembers)
          .innerJoin(users, and(eq(users.id, groupMembers.userId), isNull(users.disabledAt)))
          .where(eq(groupMembers.groupId, a.groupId))
          .orderBy(asc(groupMembers.joinedAt))
      : Promise.resolve([]),
    a.visibility === 'team'
      ? ctx.db
          .select({ userId: users.id, name: users.name, avatar: users.avatar })
          .from(teamMembers)
          .innerJoin(users, and(eq(users.id, teamMembers.userId), isNull(users.disabledAt)))
          .where(eq(teamMembers.teamId, teamId))
          .orderBy(asc(teamMembers.joinedAt))
      : Promise.resolve([]),
  ])

  const out: WorkViewerDto[] = []
  const seen = new Set<string>()
  const push = (
    u: { userId: string; name: string; avatar: string | null },
    access: WorkViewerDto['access'],
    source: WorkViewerDto['source'],
  ) => {
    if (seen.has(u.userId)) return
    seen.add(u.userId)
    out.push({ userId: u.userId, name: u.name, avatar: avatarUrl(u.avatar), access, source })
  }

  for (const o of ownerRow) push(o, 'owner', 'owner')
  for (const m of explicitRows) push(m, m.role as ArtifactAccess, 'member')
  for (const g of groupRows) push(g, 'view', 'group')
  for (const tm of teamRows) push(tm, 'view', 'team')
  return out
}

/** 作品权限: who was given access beyond its group, earliest first. */
export async function listArtifactMembers(ctx: Ctx, a: Artifact): Promise<ArtifactMemberDto[]> {
  const rows = await ctx.db
    .select({ userId: users.id, name: users.name, avatar: users.avatar, role: artifactMembers.role })
    .from(artifactMembers)
    .innerJoin(users, eq(users.id, artifactMembers.userId))
    .where(eq(artifactMembers.artifactId, a.id))
    .orderBy(asc(artifactMembers.createdAt))
  return rows.map((r) => ({ ...r, avatar: avatarUrl(r.avatar), role: r.role as ArtifactAccess }))
}

/** Its owner gives someone of its team 可看 or 可协作 (`null` takes it back); answers the new list. */
export async function setArtifactMember(
  ctx: Ctx,
  meId: string,
  { a, manager }: { a: Artifact; manager: boolean },
  userId: string,
  role: ArtifactAccess | null,
) {
  if (!manager) return fail('forbidden', '只有作品所有者或文档管理员能设置权限')
  if (!isUuid(userId) || !(await inTeamOfGroup(ctx, a.groupId, userId)))
    return fail('not_found', '成员不在本团队')
  if (userId === a.createdBy) return fail('conflict', '所有者始终拥有全部权限')
  if (role)
    await ctx.db
      .insert(artifactMembers)
      .values({ artifactId: a.id, userId, role, grantedBy: meId })
      .onConflictDoUpdate({
        target: [artifactMembers.artifactId, artifactMembers.userId],
        set: { role, grantedBy: meId },
      })
  else
    await ctx.db
      .delete(artifactMembers)
      .where(and(eq(artifactMembers.artifactId, a.id), eq(artifactMembers.userId, userId)))
  forgetGuests()
  return listArtifactMembers(ctx, a)
}

/** Transfers work ownership (`createdBy`) to another member of its team; previous owner optionally stays as collaborator. */
export async function setArtifactOwner(
  ctx: Ctx,
  me: { id: string; name: string },
  { a, manager, teamId }: { a: Artifact; manager: boolean; teamId: string },
  userId: string,
  keepCollaborator = true,
) {
  if (!manager) return fail('forbidden', '只有作品所有者或文档管理员能转让所有权')
  if (!isUuid(userId) || !(await inTeamOfGroup(ctx, a.groupId, userId)))
    return fail('not_found', '成员不在本团队')
  if (userId === a.createdBy) return fail('conflict', '该成员已是所有者')
  const [nextOwner] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId))
  if (!nextOwner) return fail('not_found', '成员不在本团队')
  const updated = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(artifacts)
      .set({ createdBy: userId, updatedAt: ctx.now() })
      .where(eq(artifacts.id, a.id))
      .returning()
    await tx
      .delete(artifactMembers)
      .where(and(eq(artifactMembers.artifactId, a.id), eq(artifactMembers.userId, userId)))
    if (a.createdBy) {
      if (keepCollaborator)
        await tx
          .insert(artifactMembers)
          .values({ artifactId: a.id, userId: a.createdBy, role: 'edit', grantedBy: me.id })
          .onConflictDoUpdate({
            target: [artifactMembers.artifactId, artifactMembers.userId],
            set: { role: 'edit', grantedBy: me.id },
          })
      else
        await tx
          .delete(artifactMembers)
          .where(and(eq(artifactMembers.artifactId, a.id), eq(artifactMembers.userId, a.createdBy)))
    }
    return row as Artifact
  })
  forgetGuests()
  await refreshCard(ctx, a.id)
  await audit(ctx, {
    category: 'admin',
    actorUserId: me.id,
    teamId,
    groupId: a.groupId,
    action: 'artifact.transfer_owner',
    detail: {
      artifactId: a.id,
      title: a.title,
      fromUserId: a.createdBy,
      toUserId: userId,
      toUserName: nextOwner.name,
      keepCollaborator,
    },
  })
  const [g] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
  if (g?.kind === 'group')
    await postEvent(ctx, a.groupId, '{user} 把「{title}」的所有者转让给 {owner}', {
      user: me.name,
      title: a.title,
      owner: nextOwner.name,
    })
  return updated
}

/** Moves a work to the recycle bin (owner or work admin for its type) and revokes any public share link. */
export async function archiveWork(ctx: Ctx, me: { id: string }, artifactId: string): Promise<Artifact> {
  const { a, manager, teamId } = await viewArtifact(ctx, artifactId, me.id)
  if (!manager) return fail('forbidden', '只有作品所有者或文档管理员能删除作品')
  if (a.archivedAt) return a
  await revokeArtifactShare(ctx, a, me.id)
  const [updated] = await ctx.db
    .update(artifacts)
    .set({ archivedAt: ctx.now(), archivedBy: me.id, shareToken: null })
    .where(eq(artifacts.id, a.id))
    .returning()
  await audit(ctx, {
    category: 'admin',
    actorUserId: me.id,
    teamId,
    groupId: a.groupId,
    action: 'artifact.archive',
    detail: { artifactId: a.id, title: a.title },
  })
  return updated as Artifact
}

/** Restores a work from the recycle bin (work admin for its type only). */
export async function unarchiveWork(ctx: Ctx, me: { id: string }, artifactId: string): Promise<Artifact> {
  const a = (await findArtifact(ctx.db, artifactId)) ?? fail('not_found', '产物不存在')
  const teamId = await inTeamOfGroup(ctx, a.groupId, me.id)
  if (!teamId) return fail('not_found', '产物不存在')
  const [perm, type] = await Promise.all([getWorkPermission(ctx.db, me.id), artifactWorkType(ctx.db, a)])
  if (!isWorkAdminForType(perm, type)) return fail('forbidden', '只有文档管理员可以恢复已删除作品')
  if (!a.archivedAt) return a
  const [updated] = await ctx.db
    .update(artifacts)
    .set({ archivedAt: null, archivedBy: null, updatedAt: ctx.now() })
    .where(eq(artifacts.id, a.id))
    .returning()
  await refreshCard(ctx, a.id)
  await audit(ctx, {
    category: 'admin',
    actorUserId: me.id,
    teamId,
    groupId: a.groupId,
    action: 'artifact.unarchive',
    detail: { artifactId: a.id, title: a.title },
  })
  return updated as Artifact
}

/** Permanently deletes a work already in the recycle bin (work admin for its type only). */
export async function deleteWorkPermanently(ctx: Ctx, me: { id: string }, artifactId: string): Promise<void> {
  const a = (await findArtifact(ctx.db, artifactId)) ?? fail('not_found', '产物不存在')
  const teamId = await inTeamOfGroup(ctx, a.groupId, me.id)
  if (!teamId) return fail('not_found', '产物不存在')
  const [perm, type] = await Promise.all([getWorkPermission(ctx.db, me.id), artifactWorkType(ctx.db, a)])
  if (!isWorkAdminForType(perm, type)) return fail('forbidden', '只有文档管理员可以彻底删除作品')
  if (!a.archivedAt) return fail('conflict', '请先将作品移入回收站后再彻底删除')
  await revokeArtifactShare(ctx, a, me.id)
  await ctx.db.transaction(async (tx) => {
    await tx.delete(artifactThreads).where(eq(artifactThreads.artifactId, a.id))
    await tx.delete(artifactAnnotations).where(eq(artifactAnnotations.artifactId, a.id))
    const ps = await tx.select({ id: previews.id }).from(previews).where(eq(previews.artifactId, a.id))
    if (ps.length) {
      const pIds = ps.map((p) => p.id)
      await tx.delete(previewShares).where(inArray(previewShares.previewId, pIds))
      await tx.delete(previews).where(inArray(previews.id, pIds))
    }
    await tx.delete(artifactMembers).where(eq(artifactMembers.artifactId, a.id))
    await tx.delete(artifactVersions).where(eq(artifactVersions.artifactId, a.id))
    await tx.delete(artifacts).where(eq(artifacts.id, a.id))
  })
  forgetGuests()
  await audit(ctx, {
    category: 'admin',
    actorUserId: me.id,
    teamId,
    groupId: a.groupId,
    action: 'artifact.delete',
    detail: { artifactId: a.id, title: a.title },
  })
}

/**
 * Shares a work the caller may open into one of their group chats as a card, so its members discuss it there; editing
 * stays on the work's own page. Another group's members can only open it once it is visible to the team.
 */
export async function postWork(ctx: Ctx, me: { id: string; name: string }, a: Artifact, groupId: string) {
  if (a.archivedAt) return fail('conflict', '作品已删除')
  const to = (await findMember(ctx, groupId, me.id)) ?? fail('not_found', '群不存在或你已不在群内')
  let sanitizeExternalTask = false
  if (groupId !== a.groupId) {
    const [home] = await ctx.db
      .select({ teamId: groups.teamId, kind: groups.kind })
      .from(groups)
      .where(eq(groups.id, a.groupId))
    if (home?.teamId !== to.group.teamId) return fail('forbidden', '只能分享到本团队的群')
    if (a.visibility !== 'team') return fail('conflict', '先把作品设为团队可见，其他群的成员才能打开')
    sanitizeExternalTask = home?.kind === 'task'
  }
  const rawCard = await cardOf(ctx.db, a)
  await postEvent(
    ctx,
    groupId,
    '{user} 分享了作品「{title}」',
    { user: me.name, title: sanitizeExternalTask ? sanitizeForShare(a.title) : a.title },
    { card: sanitizeExternalTask ? { ...rawCard, title: sanitizeForShare(rawCard.title) } : rawCard },
  )
}

export const workType = resolveWorkType

/** Every artifact `userId` may open in `teamId` (作品): their groups' works, team-shared works, and all works for assigned work admins. */
export async function listWorks(ctx: Ctx, userId: string, teamId: string): Promise<WorkDto[]> {
  const perm = await getWorkPermission(ctx.db, userId)
  const isAdminAny = perm.role === 'admin' && perm.allowedTypes.length > 0
  const rows = await ctx.db
    .select({
      a: artifacts,
      groupTitle,
      groupKind: groups.kind,
      groupVisibility: groups.visibility,
      member: groupMembers.userId,
      isAdmin: groupMembers.isAdmin,
      grant: artifactMembers.role,
      owner: bots.ownerId,
      creatorName: users.name,
      creatorAvatar: users.avatar,
      manifest: pluginVersions.manifest,
      head: {
        id: artifactVersions.id,
        artifactId: artifactVersions.artifactId,
        thumbnailHash: artifactVersions.thumbnailHash,
      },
    })
    .from(artifacts)
    .innerJoin(
      groups,
      and(eq(groups.id, artifacts.groupId), eq(groups.teamId, teamId), isNull(groups.archivedAt)),
    )
    .innerJoin(teams, and(eq(teams.id, groups.teamId), isNull(teams.archivedAt)))
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .leftJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .leftJoin(
      artifactMembers,
      and(eq(artifactMembers.artifactId, artifacts.id), eq(artifactMembers.userId, userId)),
    )
    .leftJoin(bots, eq(bots.id, artifacts.botId))
    .leftJoin(users, eq(users.id, artifacts.createdBy))
    .leftJoin(pluginVersions, eq(pluginVersions.id, artifacts.pluginVersionId))
    .leftJoin(artifactVersions, eq(artifactVersions.id, artifacts.headVersionId))
    .where(
      isAdminAny
        ? isNull(artifacts.archivedAt)
        : and(
            isNull(artifacts.archivedAt),
            or(
              eq(artifacts.visibility, 'team'),
              eq(groupMembers.userId, userId),
              eq(artifacts.createdBy, userId),
              eq(artifactMembers.userId, userId),
            ),
          ),
    )
    .orderBy(desc(artifacts.updatedAt))
  // As artifactAccess: work admins manage their allowed types; owners edit & manage; collaborators follow role/types; bound group members get view.
  const visible = rows.flatMap((r) => {
    const type = workType(r.a.kind as ArtifactKind, r.a.siteDir !== null, r.manifest as PluginManifest | null)
    const adminForType = isWorkAdminForType(perm, type)
    const editable = canEditWorkType(perm, type)
    const owned = !!r.a.createdBy
    const baseManager = owned ? r.a.createdBy === userId : Boolean(r.isAdmin || r.owner === userId)
    const manager = adminForType || (editable && baseManager)
    const baseAccess: ArtifactAccess | null = adminForType
      ? 'edit'
      : owned
        ? r.a.createdBy === userId
          ? 'edit'
          : ((r.grant as ArtifactAccess | null) ??
            (r.member && r.a.visibility !== 'private' ? 'view' : r.a.visibility === 'team' ? 'view' : null))
        : r.member && (r.a.visibility !== 'private' || baseManager)
          ? 'edit'
          : ((r.grant as ArtifactAccess | null) ?? (r.a.visibility === 'team' ? 'view' : null))
    if (!baseAccess) return []
    const access: ArtifactAccess = adminForType || editable ? baseAccess : 'view'
    const groupKind = r.groupKind as WorkDto['groupKind']
    const groupVisibility = r.groupVisibility as WorkDto['groupVisibility']
    return [{ r, type, access, manager, groupKind, groupVisibility }]
  })

  const artifactIds = visible.map((v) => v.r.a.id)
  const groupVisIds = [
    ...new Set(
      visible
        .filter((v) => v.r.a.visibility === 'group' && v.groupKind === 'group')
        .map((v) => v.r.a.groupId),
    ),
  ]
  const hasTeamVis = visible.some((v) => v.r.a.visibility === 'team')
  const [explicitPeople, groupPeople, teamPeople] = await Promise.all([
    artifactIds.length
      ? ctx.db
          .select({
            artifactId: artifactMembers.artifactId,
            userId: users.id,
            name: users.name,
            avatar: users.avatar,
          })
          .from(artifactMembers)
          .innerJoin(users, and(eq(users.id, artifactMembers.userId), isNull(users.disabledAt)))
          .where(inArray(artifactMembers.artifactId, artifactIds))
          .orderBy(asc(artifactMembers.createdAt))
      : Promise.resolve([]),
    groupVisIds.length
      ? ctx.db
          .select({
            groupId: groupMembers.groupId,
            userId: users.id,
            name: users.name,
            avatar: users.avatar,
          })
          .from(groupMembers)
          .innerJoin(users, and(eq(users.id, groupMembers.userId), isNull(users.disabledAt)))
          .where(inArray(groupMembers.groupId, groupVisIds))
          .orderBy(asc(groupMembers.joinedAt))
      : Promise.resolve([]),
    hasTeamVis
      ? ctx.db
          .select({ userId: users.id, name: users.name, avatar: users.avatar })
          .from(teamMembers)
          .innerJoin(users, and(eq(users.id, teamMembers.userId), isNull(users.disabledAt)))
          .where(eq(teamMembers.teamId, teamId))
          .orderBy(asc(teamMembers.joinedAt))
      : Promise.resolve([]),
  ])

  const explicitByArtifact = new Map<string, WorkViewerBriefDto[]>()
  for (const p of explicitPeople) {
    const arr = explicitByArtifact.get(p.artifactId) ?? []
    arr.push({ userId: p.userId, name: p.name, avatar: avatarUrl(p.avatar) })
    explicitByArtifact.set(p.artifactId, arr)
  }
  const groupByGroup = new Map<string, WorkViewerBriefDto[]>()
  for (const p of groupPeople) {
    const arr = groupByGroup.get(p.groupId) ?? []
    arr.push({ userId: p.userId, name: p.name, avatar: avatarUrl(p.avatar) })
    groupByGroup.set(p.groupId, arr)
  }
  const teamList: WorkViewerBriefDto[] = teamPeople.map((p) => ({
    userId: p.userId,
    name: p.name,
    avatar: avatarUrl(p.avatar),
  }))

  return visible.map(({ r, type, access, manager, groupKind, groupVisibility }) => {
    const seen = new Set<string>(r.a.createdBy ? [r.a.createdBy] : [])
    const others: WorkViewerBriefDto[] = []
    const addList = (list: WorkViewerBriefDto[] | undefined) => {
      if (!list) return
      for (const p of list) {
        if (seen.has(p.userId)) continue
        seen.add(p.userId)
        others.push(p)
      }
    }
    addList(explicitByArtifact.get(r.a.id))
    if (r.a.visibility === 'group' && groupKind === 'group') addList(groupByGroup.get(r.a.groupId))
    else if (r.a.visibility === 'team') addList(teamList)

    return {
      id: r.a.id,
      groupId: r.a.groupId,
      // Mask standalone works spaces and other members' DM/personal-task titles so internal/private titles never leak.
      groupTitle:
        groupKind === 'works' || ((groupKind === 'dm' || groupKind === 'task') && !r.member)
          ? ''
          : translateGroupTitle(r.groupTitle),
      groupKind,
      groupVisibility,
      title: groupKind === 'task' && !r.member ? sanitizeForShare(r.a.title) : r.a.title,
      pluginTitle: (r.manifest as PluginManifest | null)?.title ?? null,
      site: r.a.siteDir !== null,
      type,
      visibility: r.a.visibility as ArtifactVisibility,
      createdBy: r.a.createdBy,
      creatorName: r.creatorName,
      creatorAvatar: avatarUrl(r.creatorAvatar),
      viewers: others.slice(0, 3),
      viewerCount: others.length,
      thumbnailUrl: r.head ? thumbnailUrl(r.head) : null,
      createdAt: r.a.createdAt.toISOString(),
      updatedAt: r.a.updatedAt.toISOString(),
      access,
      canManage: manager,
    }
  })
}

/** GET /api/works/trash — archived works in `teamId` for the caller's allowed admin work types. */
export async function listTrashWorks(ctx: Ctx, userId: string, teamId: string): Promise<TrashWorkDto[]> {
  const perm = await getWorkPermission(ctx.db, userId)
  if (perm.role !== 'admin') return fail('forbidden', '只有文档管理员可以查看回收站')
  if (!perm.allowedTypes.length) return []
  const rows = await ctx.db
    .select({
      a: artifacts,
      groupTitle,
      groupKind: groups.kind,
      groupVisibility: groups.visibility,
      member: groupMembers.userId,
      creatorName: users.name,
      creatorAvatar: users.avatar,
      manifest: pluginVersions.manifest,
      head: {
        id: artifactVersions.id,
        artifactId: artifactVersions.artifactId,
        thumbnailHash: artifactVersions.thumbnailHash,
      },
    })
    .from(artifacts)
    .innerJoin(
      groups,
      and(eq(groups.id, artifacts.groupId), eq(groups.teamId, teamId), isNull(groups.archivedAt)),
    )
    .innerJoin(teams, and(eq(teams.id, groups.teamId), isNull(teams.archivedAt)))
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .leftJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .leftJoin(users, eq(users.id, artifacts.createdBy))
    .leftJoin(pluginVersions, eq(pluginVersions.id, artifacts.pluginVersionId))
    .leftJoin(artifactVersions, eq(artifactVersions.id, artifacts.headVersionId))
    .where(isNotNull(artifacts.archivedAt))
    .orderBy(desc(artifacts.archivedAt))

  const archiverIds = [...new Set(rows.map((r) => r.a.archivedBy).filter((x): x is string => !!x))]
  const archivers = archiverIds.length
    ? await ctx.db
        .select({ id: users.id, name: users.name, avatar: users.avatar })
        .from(users)
        .where(inArray(users.id, archiverIds))
    : []
  const archiverById = new Map(archivers.map((u) => [u.id, u]))

  return rows.flatMap((r) => {
    const type = workType(r.a.kind as ArtifactKind, r.a.siteDir !== null, r.manifest as PluginManifest | null)
    if (!isWorkAdminForType(perm, type) || !r.a.archivedAt) return []
    const groupKind = r.groupKind as WorkDto['groupKind']
    const groupVisibility = r.groupVisibility as WorkDto['groupVisibility']
    const archiver = r.a.archivedBy ? archiverById.get(r.a.archivedBy) : undefined
    return [
      {
        id: r.a.id,
        groupId: r.a.groupId,
        groupTitle:
          groupKind === 'works' || ((groupKind === 'dm' || groupKind === 'task') && !r.member)
            ? ''
            : translateGroupTitle(r.groupTitle),
        groupKind,
        groupVisibility,
        title: groupKind === 'task' && !r.member ? sanitizeForShare(r.a.title) : r.a.title,
        pluginTitle: (r.manifest as PluginManifest | null)?.title ?? null,
        site: r.a.siteDir !== null,
        type,
        visibility: r.a.visibility as ArtifactVisibility,
        createdBy: r.a.createdBy,
        creatorName: r.creatorName,
        creatorAvatar: avatarUrl(r.creatorAvatar),
        thumbnailUrl: r.head ? thumbnailUrl(r.head) : null,
        createdAt: r.a.createdAt.toISOString(),
        updatedAt: r.a.updatedAt.toISOString(),
        access: 'edit' as const,
        canManage: true,
        archivedAt: r.a.archivedAt.toISOString(),
        archivedBy: r.a.archivedBy,
        archivedByName: archiver?.name ?? null,
        archivedByAvatar: avatarUrl(archiver?.avatar ?? null),
      },
    ]
  })
}

/** The caller's groups in `teamId` with a creation plugin on: 作品 shows when there is one, and 新建 picks among them. */
export async function workGroups(ctx: Ctx, userId: string, teamId: string): Promise<WorkGroupDto[]> {
  if (!(await pluginsOn(ctx.db))) return []
  const mine = await ctx.db
    .selectDistinct({ id: groups.id, title: groupTitle, kind: groups.kind })
    .from(groups)
    .innerJoin(teams, and(eq(teams.id, groups.teamId), isNull(teams.archivedAt)))
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .where(and(eq(groups.teamId, teamId), inArray(groups.kind, ['group', 'dm']), isNull(groups.archivedAt)))
  const lists = await groupPluginLists(
    ctx.db,
    mine.map((g) => g.id),
  )
  return mine
    .filter((g) => lists.get(g.id)?.some((p) => p.enabledInGroup && createsArtifacts(p.version.manifest)))
    .map((g) => ({ id: g.id, title: translateGroupTitle(g.title), kind: g.kind as WorkGroupDto['kind'] }))
    .sort((x, y) => (x.kind === y.kind ? x.title.localeCompare(y.title, 'zh') : x.kind === 'group' ? -1 : 1))
}
