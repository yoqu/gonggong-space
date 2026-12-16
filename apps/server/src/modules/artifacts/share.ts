import { randomInt } from 'node:crypto'
import { type ArtifactShareDto, type ArtifactShareReq, PREVIEW_SHARE_DEFAULT_DAYS } from '@gonggong/protocol'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { artifacts, artifactVersions, bots, groups, previewShares, previews } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { newToken, sha256 } from '../../lib/crypto.js'
import { fail } from '../../lib/errors.js'
import { open, seal } from '../../lib/seal.js'
import { sysParams } from '../admin/params.js'
import { findMember } from '../groups/service.js'
import { sanitizeForShare } from '../personal/sanitize.js'
import { openPortListener } from '../previews/gateway.js'
import { previewOrigin } from '../previews/routes.js'
import { newSlug } from '../previews/service.js'
import { type Artifact, findArtifact, isArtifactManager, requireVersion } from './service.js'

const DAY = 86400_000
const OFF: ArtifactShareDto = {
  enabled: false,
  url: null,
  expiresAt: null,
  version: null,
  latest: null,
  password: null,
}
const newPassword = () => seal(String(randomInt(10_000)).padStart(4, '0'))

/** Opens the artifact's preview (one following the head, one per pinned version), reusing an open one. */
export async function openArtifactPreview(ctx: Ctx, a: Artifact, versionId: string | null) {
  const v = versionId ? await requireVersion(ctx.db, a, versionId) : null
  const pinned = v ? eq(previews.artifactVersionId, v.id) : isNull(previews.artifactVersionId)
  const [open] = await ctx.db
    .select()
    .from(previews)
    .where(and(eq(previews.artifactId, a.id), pinned, isNull(previews.closedAt)))
    .limit(1)
  if (open) return open
  const [[bot], [home]] = await Promise.all([
    a.botId ? ctx.db.select().from(bots).where(eq(bots.id, a.botId)) : [],
    ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId)),
  ])
  if (!bot?.machineId) return fail('conflict', '产物所属的 Bot 没有绑定电脑')
  const safeTitle = home?.kind === 'task' ? sanitizeForShare(a.title) : a.title
  const [p] = await ctx.db
    .insert(previews)
    .values({
      slug: newSlug(),
      kind: 'artifact',
      machineId: bot.machineId,
      groupId: a.groupId,
      botId: bot.id,
      title: v ? `${safeTitle} v${v.n}` : safeTitle,
      artifactId: a.id,
      artifactVersionId: v?.id ?? null,
    })
    .returning()
  const preview = p as typeof previews.$inferSelect
  if (ctx.config.preview.domain) return preview
  return { ...preview, publicPort: await openPortListener(ctx, preview.id) }
}

/** The artifact's own share: the one its (sealed) `shareToken` opens, while valid and its preview is open. */
async function liveShare(ctx: Ctx, a: Artifact) {
  if (!a.shareToken) return null
  const token = open(a.shareToken)
  const [row] = await ctx.db
    .select({ s: previewShares, p: previews })
    .from(previewShares)
    .innerJoin(previews, eq(previews.id, previewShares.previewId))
    .where(
      and(
        eq(previewShares.tokenHash, sha256(token)),
        eq(previews.artifactId, a.id),
        isNull(previewShares.revokedAt),
        gt(previewShares.expiresAt, ctx.now()),
        isNull(previews.closedAt),
      ),
    )
  return row ? { ...row, token } : null
}

const versionNumber = async (ctx: Ctx, id: string | null) => {
  if (!id) return null
  const [v] = await ctx.db
    .select({ n: artifactVersions.n })
    .from(artifactVersions)
    .where(eq(artifactVersions.id, id))
  return v?.n ?? null
}

/** GET /api/artifacts/:id/share. */
export async function shareState(ctx: Ctx, a: Artifact, req: FastifyRequest): Promise<ArtifactShareDto> {
  const live = await liveShare(ctx, a)
  if (!live || (await sysParams(ctx.db)).demoMode) return OFF
  return {
    enabled: true,
    url: `${previewOrigin(ctx, live.p, req)}/__gg/share/${live.token}`,
    expiresAt: live.s.expiresAt.toISOString(),
    version: await versionNumber(ctx, live.s.artifactVersionId),
    latest: await versionNumber(ctx, a.headVersionId),
    password: live.s.password ? open(live.s.password) : null,
  }
}

/** Revokes the artifact's active public share link (if any) and clears `shareToken`. */
export async function revokeArtifactShare(ctx: Ctx, a: Artifact, actorUserId: string) {
  const live = await liveShare(ctx, a)
  if (live) {
    await ctx.db.update(previewShares).set({ revokedAt: ctx.now() }).where(eq(previewShares.id, live.s.id))
    await audit(ctx, {
      category: 'preview',
      actorUserId,
      action: 'share.revoke',
      groupId: a.groupId,
      detail: { shareId: live.s.id, previewId: live.p.id, title: live.p.title },
    })
  }
  if (a.shareToken) await ctx.db.update(artifacts).set({ shareToken: null }).where(eq(artifacts.id, a.id))
}

/**
 * POST /api/artifacts/:id/share (managers of the artifact's bot, like preview shares): on reuses the live link or
 * makes one to the head preview for the default days (capped by the system limit), pinned to the head version unless
 * `follow`; with `follow` given a live link is re-pinned to the head or set to follow it, keeping its URL. `locked`
 * gives the link a fresh password or drops it, keeping its URL too. Off revokes.
 */
export async function setShare(
  ctx: Ctx,
  me: { id: string },
  a: Artifact,
  { enabled, follow, locked }: ArtifactShareReq,
  req: FastifyRequest,
): Promise<ArtifactShareDto> {
  const m = await findMember(ctx, a.groupId, me.id)
  if (!(await isArtifactManager(ctx, a, me.id, !!m?.member.isAdmin)))
    fail(
      'forbidden',
      enabled ? '只有作品所有者或文档管理员能管理公开链接' : '只有作品所有者或文档管理员能关闭公开链接',
    )
  if (!enabled) {
    await revokeArtifactShare(ctx, a, me.id)
    return OFF
  }
  const { previewShareMaxDays, demoMode } = await sysParams(ctx.db)
  if (demoMode) fail('forbidden', '演示模式下不能创建公开链接')
  const preview = await openArtifactPreview(ctx, a, null)
  const pin = follow ? null : a.headVersionId
  const live = await liveShare(ctx, a)
  const password = locked === undefined ? undefined : locked ? newPassword() : null
  if (live) {
    const patch = {
      ...(follow === undefined ? {} : { artifactVersionId: pin }),
      ...(password === undefined ? {} : { password }),
    }
    if (Object.keys(patch).length)
      await ctx.db.update(previewShares).set(patch).where(eq(previewShares.id, live.s.id))
    return shareState(ctx, a, req)
  }
  const days = Math.min(PREVIEW_SHARE_DEFAULT_DAYS, previewShareMaxDays)
  const token = newToken('ps')
  const [s] = await ctx.db
    .insert(previewShares)
    .values({
      previewId: preview.id,
      tokenHash: sha256(token),
      artifactVersionId: pin,
      password: password ?? null,
      createdBy: me.id,
      expiresAt: new Date(ctx.now().getTime() + days * DAY),
    })
    .returning({ id: previewShares.id })
  await ctx.db
    .update(artifacts)
    .set({ shareToken: seal(token) })
    .where(eq(artifacts.id, a.id))
  await audit(ctx, {
    category: 'preview',
    actorUserId: me.id,
    action: 'share.create',
    groupId: a.groupId,
    detail: { shareId: s?.id, previewId: preview.id, title: preview.title, days },
  })
  return shareState(ctx, (await findArtifact(ctx.db, a.id)) as Artifact, req)
}
