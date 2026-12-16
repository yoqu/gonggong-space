import { and, eq } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { artifacts, artifactVersions, groups, previews } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { findMember } from '../groups/service.js'
import { postEvent } from '../messages/service.js'
import { artifactBlobs } from './blobs.js'
import { worksSpace } from './new-work.js'
import { type Artifact, cardOf, isArtifactManager, runners } from './service.js'

/** Every blob the artifact's versions list or show (files, thumbnails, screen PNGs). */
async function blobsOf(ctx: Ctx, a: Artifact) {
  const vs = await ctx.db
    .select({
      files: artifactVersions.files,
      thumb: artifactVersions.thumbnailHash,
      screens: artifactVersions.screenThumbs,
    })
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, a.id))
  const out = new Set<string>()
  for (const v of vs) {
    for (const f of v.files) out.add(f.hash)
    if (v.thumb) out.add(v.thumb)
    for (const s of v.screens) out.add(s.hash)
  }
  return out
}

/**
 * POST /api/artifacts/:id/move — binds/moves the artifact to `groupId` (or unbinds to personal `works` space when
 * `groupId` is `null`), copying its blobs and preserving versions, previews and share link.
 */
export async function moveArtifact(ctx: Ctx, a: Artifact, userId: string, groupId: string | null) {
  const [fromGroup] = await ctx.db.select().from(groups).where(eq(groups.id, a.groupId))
  if (!fromGroup) return fail('not_found', '群不存在或你已不在群内')
  const fromMember = await findMember(ctx, a.groupId, userId)
  if (!(await isArtifactManager(ctx, a, userId, !!fromMember?.member.isAdmin)))
    return fail('forbidden', '只有作品所有者或文档管理员能更改关联群')
  if (a.archivedAt) return fail('conflict', '已删除的产物不能移动')

  let targetGroup: typeof groups.$inferSelect
  if (groupId === null) {
    if (fromGroup.kind === 'works') return fail('conflict', '作品未关联群')
    targetGroup = await worksSpace(ctx, a.createdBy ?? userId, fromGroup.teamId)
  } else {
    const to = (await findMember(ctx, groupId, userId)) ?? fail('not_found', '群不存在或你已不在群内')
    if (fromGroup.teamId !== to.group.teamId) return fail('forbidden', '不能跨团队移动产物')
    if (groupId === a.groupId) return fail('conflict', '产物已在这个群')
    targetGroup = to.group
  }

  const [taken] = await ctx.db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.groupId, targetGroup.id), eq(artifacts.dir, a.dir)))
  if (taken) return fail('conflict', '目标群已有同一目录的产物：{dir}', { dir: a.dir })
  if ((await runners(ctx.db, a.groupId)).has(a.id))
    return fail('conflict', 'Bot 正在修改这个产物，等本轮结束后再移动')

  for (const hash of await blobsOf(ctx, a))
    if ((await artifactBlobs.touch(targetGroup.id, hash)) === null)
      await artifactBlobs.write(targetGroup.id, hash, await artifactBlobs.open(a.groupId, hash), false)

  // Binding a private standalone/DM work to a group makes it visible to that group; unbinding a group-only work makes it private.
  const nextVisibility =
    targetGroup.kind === 'works'
      ? a.visibility === 'group'
        ? 'private'
        : a.visibility
      : fromGroup.kind !== 'group' && targetGroup.kind === 'group' && a.visibility === 'private'
        ? 'group'
        : a.visibility

  const moved = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(artifacts)
      .set({
        groupId: targetGroup.id,
        visibility: nextVisibility,
        checkoutBotIds: [],
        updatedAt: ctx.now(),
      })
      .where(and(eq(artifacts.id, a.id), eq(artifacts.groupId, a.groupId)))
      .returning()
    if (!row) return fail('conflict', '产物已在这个群')
    await tx.update(previews).set({ groupId: targetGroup.id }).where(eq(previews.artifactId, a.id))
    return row
  })

  const params = { title: moved.title }
  if (targetGroup.kind === 'works') {
    if (fromGroup.kind === 'group') await postEvent(ctx, a.groupId, '产物「{title}」已取消关联本群', params)
    return moved as Artifact
  }
  if (fromGroup.kind === 'group')
    await postEvent(ctx, a.groupId, '产物「{title}」已移到群「{group}」', {
      ...params,
      group: targetGroup.name,
    })
  const posted = await postEvent(
    ctx,
    targetGroup.id,
    fromGroup.kind === 'group' ? '产物「{title}」从群「{group}」移入' : '产物「{title}」已关联到本群',
    fromGroup.kind === 'group' ? { ...params, group: fromGroup.name } : params,
    { card: await cardOf(ctx.db, moved) },
  )
  const [withCard] = await ctx.db
    .update(artifacts)
    .set({ messageId: posted.id })
    .where(eq(artifacts.id, a.id))
    .returning()
  return withCard as Artifact
}
