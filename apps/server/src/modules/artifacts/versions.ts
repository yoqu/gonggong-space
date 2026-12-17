import type {
  ArtifactRestoreCheckRes,
  ArtifactSealSessionRes,
  ArtifactSubsequentChangeDto,
  ArtifactVersionKind,
  ArtifactVersionSource,
  ArtifactVersionSummary,
} from '@gonggong/protocol'
import { and, desc, eq, gt, lte, ne } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Ctx } from '../../context.js'
import {
  artifactAnnotations,
  artifacts,
  artifactThreads,
  artifactVersions,
  bots,
  previewShares,
  previews,
  runs,
  users,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { avatarUrl } from '../users/dto.js'
import { diffFileLists, publishArtifactFiles } from './events.js'
import { listActiveCollaborators } from './presence.js'
import { clearBurst } from './publish.js'
import {
  type Artifact,
  refreshCard,
  requireVersion,
  runners,
  type Version,
  versionSummaryById,
} from './service.js'
import { snapshotPending } from './snapshots.js'

/**
 * Seals the caller's latest unsealed `'action'` in `sessionId` into an `'auto'` checkpoint.
 * Earlier actions in the same session keep `kind = 'action'` so the timeline groups them inside this node.
 */
export async function sealEditingSession(
  ctx: Ctx,
  a: Artifact,
  userId: string,
  sessionId: string,
): Promise<ArtifactSealSessionRes> {
  const [latest] = await ctx.db
    .select({ id: artifactVersions.id, kind: artifactVersions.kind })
    .from(artifactVersions)
    .where(
      and(
        eq(artifactVersions.artifactId, a.id),
        eq(artifactVersions.sessionId, sessionId),
        eq(artifactVersions.userId, userId),
      ),
    )
    .orderBy(desc(artifactVersions.n))
    .limit(1)
  if (latest?.kind !== 'action') return { sealed: false, versionId: null }
  await ctx.db
    .update(artifactVersions)
    .set({ kind: 'auto' })
    .where(and(eq(artifactVersions.id, latest.id), eq(artifactVersions.kind, 'action')))
  return { sealed: true, versionId: latest.id }
}

/**
 * Saves the current head (or a specified version) as a named manual milestone version.
 * Any open action in `sessionId` is sealed first so the timeline stays neatly structured.
 */
export async function createManualVersion(
  ctx: Ctx,
  a: Artifact,
  userId: string,
  input: { label: string; versionId?: string; sessionId?: string },
): Promise<ArtifactVersionSummary> {
  const sourceVersion = await requireVersion(ctx.db, a, input.versionId ?? null)
  const created = await ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(artifacts).where(eq(artifacts.id, a.id)).for('update')
    if (!locked) return fail('not_found', '产物不存在')
    if (input.sessionId) {
      const [latestAction] = await tx
        .select({ id: artifactVersions.id, kind: artifactVersions.kind })
        .from(artifactVersions)
        .where(
          and(
            eq(artifactVersions.artifactId, a.id),
            eq(artifactVersions.sessionId, input.sessionId),
            eq(artifactVersions.userId, userId),
          ),
        )
        .orderBy(desc(artifactVersions.n))
        .limit(1)
      if (latestAction?.kind === 'action') {
        await tx
          .update(artifactVersions)
          .set({ kind: 'auto' })
          .where(eq(artifactVersions.id, latestAction.id))
      }
    }
    const [last] = await tx
      .select({ n: artifactVersions.n })
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, a.id))
      .orderBy(desc(artifactVersions.n))
      .limit(1)
    const [row] = (await tx
      .insert(artifactVersions)
      .values({
        artifactId: a.id,
        n: (last?.n ?? 0) + 1,
        parentVersionId: locked.headVersionId,
        source: 'edit',
        kind: 'manual',
        label: input.label,
        sessionId: null,
        summary: '手动保存版本',
        runId: null,
        userId,
        submitKey: null,
        files: sourceVersion.files,
        digest: sourceVersion.digest,
        thumbnailHash: sourceVersion.thumbnailHash,
        screenThumbs: sourceVersion.screenThumbs,
        stale: false,
        issues: sourceVersion.issues,
      })
      .returning()) as [Version]
    await tx
      .update(artifacts)
      .set({ headVersionId: row.id, updatedAt: ctx.now() })
      .where(eq(artifacts.id, a.id))
    clearBurst(a.id)
    return row
  })
  await refreshCard(ctx, a.id)
  return (await versionSummaryById(ctx, created.id)) ?? fail('not_found', '版本不存在')
}

/** Renames a manual milestone version's custom label. */
export async function renameManualVersion(
  ctx: Ctx,
  a: Artifact,
  versionId: string,
  label: string,
): Promise<ArtifactVersionSummary> {
  const v = await requireVersion(ctx.db, a, versionId)
  if (v.kind !== 'manual') fail('invalid', '只能重命名手动保存的版本')
  await ctx.db.update(artifactVersions).set({ label }).where(eq(artifactVersions.id, v.id))
  return (await versionSummaryById(ctx, v.id)) ?? fail('not_found', '版本不存在')
}

/** Deletes a manual milestone version, re-parenting children and shifting references/head safely. */
export async function deleteManualVersion(ctx: Ctx, a: Artifact, versionId: string): Promise<void> {
  const v = await requireVersion(ctx.db, a, versionId)
  if (v.kind !== 'manual') fail('invalid', '只能删除手动保存的版本')
  const headMoved = await ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(artifacts).where(eq(artifacts.id, a.id)).for('update')
    if (!locked) return fail('not_found', '产物不存在')
    const [parentRow] = v.parentVersionId
      ? await tx
          .select()
          .from(artifactVersions)
          .where(and(eq(artifactVersions.id, v.parentVersionId), eq(artifactVersions.artifactId, a.id)))
      : []
    const [fallback] = parentRow
      ? [parentRow]
      : await tx
          .select()
          .from(artifactVersions)
          .where(and(eq(artifactVersions.artifactId, a.id), ne(artifactVersions.id, v.id)))
          .orderBy(desc(artifactVersions.n))
          .limit(1)
    if (!fallback) return fail('conflict', '不能删除唯一版本')

    await tx
      .update(artifactVersions)
      .set({ parentVersionId: v.parentVersionId })
      .where(and(eq(artifactVersions.artifactId, a.id), eq(artifactVersions.parentVersionId, v.id)))

    await tx
      .update(previews)
      .set({ artifactVersionId: fallback.id })
      .where(eq(previews.artifactVersionId, v.id))
    await tx
      .update(previewShares)
      .set({ artifactVersionId: fallback.id })
      .where(eq(previewShares.artifactVersionId, v.id))
    await tx
      .update(artifactThreads)
      .set({ versionId: fallback.id })
      .where(eq(artifactThreads.versionId, v.id))
    await tx
      .update(artifactAnnotations)
      .set({ versionId: fallback.id })
      .where(eq(artifactAnnotations.versionId, v.id))

    let moved: {
      versionId: string
      n: number
      changes: ReturnType<typeof diffFileLists>
    } | null = null
    if (locked.headVersionId === v.id) {
      await tx
        .update(artifacts)
        .set({ headVersionId: fallback.id, updatedAt: ctx.now() })
        .where(eq(artifacts.id, a.id))
      clearBurst(a.id)
      moved = {
        versionId: fallback.id,
        n: fallback.n,
        changes: diffFileLists(v.files, fallback.files),
      }
    }

    await tx.delete(artifactVersions).where(eq(artifactVersions.id, v.id))
    return moved
  })
  await refreshCard(ctx, a.id)
  if (headMoved) await publishArtifactFiles(ctx, a, headMoved)
}

/**
 * Pre-restore safety check: reports active online collaborators, any live AI run on this artifact,
 * and subsequent updates made by other collaborators after `versionId` up to the current head.
 */
export async function checkRestoreConflicts(
  ctx: Ctx,
  a: Artifact,
  versionId: string,
  callerId: string,
): Promise<ArtifactRestoreCheckRes> {
  const targetRow = await requireVersion(ctx.db, a, versionId)
  const [targetOrNull, currentHead, runnerMap] = await Promise.all([
    versionSummaryById(ctx, targetRow.id),
    a.headVersionId ? versionSummaryById(ctx, a.headVersionId) : Promise.resolve(null),
    runners(ctx.db, a.groupId),
  ])
  const target = targetOrNull ?? fail('not_found', '版本不存在')

  const runOriginUser = alias(users, 'restore_origin_user')
  const headN = currentHead?.n ?? targetRow.n
  const laterRows =
    headN > targetRow.n
      ? await ctx.db
          .select({
            v: artifactVersions,
            userName: users.name,
            userAvatar: users.avatar,
            originUserId: runs.originUserId,
            originUserName: runOriginUser.name,
            originUserAvatar: runOriginUser.avatar,
            botId: bots.id,
            botName: bots.name,
            botAvatar: bots.avatarImage,
          })
          .from(artifactVersions)
          .leftJoin(users, eq(users.id, artifactVersions.userId))
          .leftJoin(runs, eq(runs.id, artifactVersions.runId))
          .leftJoin(bots, eq(bots.id, runs.botId))
          .leftJoin(runOriginUser, eq(runOriginUser.id, runs.originUserId))
          .where(
            and(
              eq(artifactVersions.artifactId, a.id),
              gt(artifactVersions.n, targetRow.n),
              lte(artifactVersions.n, headN),
              eq(artifactVersions.stale, false),
            ),
          )
          .orderBy(desc(artifactVersions.n))
      : []

  const otherChanges: ArtifactSubsequentChangeDto[] = laterRows
    .filter((r) => (r.v.userId ?? r.originUserId) !== callerId)
    .map((r) => ({
      versionId: r.v.id,
      n: r.v.n,
      kind: r.v.kind as ArtifactVersionKind,
      label: r.v.label,
      summary: r.v.summary,
      source: r.v.source as ArtifactVersionSource,
      authorId: r.v.userId ?? r.originUserId ?? r.botId ?? null,
      authorName: r.userName ?? r.originUserName ?? r.botName ?? null,
      authorAvatar: avatarUrl(r.userAvatar ?? r.originUserAvatar ?? r.botAvatar ?? null),
      createdAt: r.v.createdAt.toISOString(),
    }))

  const activeRunner = runnerMap.get(a.id) ?? null
  let activeBot: ArtifactRestoreCheckRes['activeBot'] = null
  if (activeRunner) {
    const [b] = await ctx.db
      .select({ id: bots.id, name: bots.name, avatarImage: bots.avatarImage })
      .from(bots)
      .where(eq(bots.id, activeRunner.botId))
    if (b) activeBot = { botId: b.id, name: b.name, avatar: avatarUrl(b.avatarImage) }
  }

  return {
    target,
    currentHead,
    activeCollaborators: listActiveCollaborators(a.id, callerId, ctx.now()),
    activeBot,
    otherChanges,
    laterVersionCount: laterRows.length,
  }
}

/** Resolves smart Undo/Redo targets for `head`, skipping identical-digest manual milestone checkpoints. */
export async function resolveUndoRedo(
  ctx: Ctx,
  artifactId: string,
  head: Version | undefined,
): Promise<{ undoVersionId: string | null; redoVersionId: string | null }> {
  let undoVersionId: string | null = head?.parentVersionId ?? null
  if (head?.kind === 'manual' && undoVersionId) {
    let cur = head
    for (let hops = 0; hops < 20 && cur.kind === 'manual' && cur.parentVersionId; hops++) {
      const [parent] = await ctx.db
        .select()
        .from(artifactVersions)
        .where(and(eq(artifactVersions.id, cur.parentVersionId), eq(artifactVersions.artifactId, artifactId)))
      if (!parent) break
      if (parent.digest === head.digest) {
        undoVersionId = parent.parentVersionId
        cur = parent
      } else {
        undoVersionId = parent.id
        break
      }
    }
  }

  let redoVersionId: string | null = null
  if (head) {
    let cursorId = head.id
    for (let hops = 0; hops < 20; hops++) {
      const [child] = await ctx.db
        .select({
          id: artifactVersions.id,
          kind: artifactVersions.kind,
          digest: artifactVersions.digest,
        })
        .from(artifactVersions)
        .where(
          and(
            eq(artifactVersions.artifactId, artifactId),
            eq(artifactVersions.parentVersionId, cursorId),
            eq(artifactVersions.stale, false),
          ),
        )
        .orderBy(desc(artifactVersions.n))
        .limit(1)
      if (!child) break
      if (child.kind === 'manual' && child.digest === head.digest) {
        cursorId = child.id
        continue
      }
      redoVersionId = child.id
      break
    }
  }

  return { undoVersionId, redoVersionId }
}

/**
 * 设为当前版本 / 采用此版本 / Undo / Redo:
 * - Default (`backup` falsy): moves the head pointer to an existing version (used by Undo/Redo).
 * - Safe historical restore (`backup: true`): seals/marks the current head as a backup and appends a new
 *   `'auto'` version carrying the target version's files so history stays linear and undoable.
 */
export async function restoreVersion(
  ctx: Ctx,
  a: Artifact,
  versionId: string,
  opts?: { backup?: boolean; userId?: string },
) {
  const v = await requireVersion(ctx.db, a, versionId)
  const out = await ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(artifacts).where(eq(artifacts.id, a.id)).for('update')
    if (locked?.headVersionId === v.id) fail('conflict', '已经是当前版本')
    const [prevHead] = locked?.headVersionId
      ? await tx.select().from(artifactVersions).where(eq(artifactVersions.id, locked.headVersionId))
      : []

    if (opts?.backup) {
      if (prevHead && prevHead.kind !== 'manual') {
        await tx
          .update(artifactVersions)
          .set({ kind: 'auto', ...(prevHead.label ? {} : { label: '还原前自动备份' }) })
          .where(eq(artifactVersions.id, prevHead.id))
      }
      const [last] = await tx
        .select({ n: artifactVersions.n })
        .from(artifactVersions)
        .where(eq(artifactVersions.artifactId, a.id))
        .orderBy(desc(artifactVersions.n))
        .limit(1)
      const targetRef = v.label ? `「${v.label}」` : `v${v.n}`
      const [restored] = (await tx
        .insert(artifactVersions)
        .values({
          artifactId: a.id,
          n: (last?.n ?? 0) + 1,
          parentVersionId: prevHead?.id ?? null,
          source: 'edit',
          kind: 'auto',
          label: null,
          sessionId: null,
          summary: `还原自 ${targetRef}`,
          runId: null,
          userId: opts.userId ?? null,
          submitKey: null,
          files: v.files,
          digest: v.digest,
          thumbnailHash: v.thumbnailHash,
          screenThumbs: v.screenThumbs,
          stale: false,
          issues: v.issues,
        })
        .returning()) as [Version]
      await tx
        .update(artifacts)
        .set({ headVersionId: restored.id, updatedAt: ctx.now() })
        .where(eq(artifacts.id, a.id))
      clearBurst(a.id)
      return {
        versionId: restored.id,
        n: restored.n,
        changes: diffFileLists(prevHead?.files ?? [], restored.files),
      }
    }

    if (v.stale) await tx.update(artifactVersions).set({ stale: false }).where(eq(artifactVersions.id, v.id))
    await tx
      .update(artifacts)
      .set({ headVersionId: v.id, updatedAt: ctx.now() })
      .where(eq(artifacts.id, a.id))
    clearBurst(a.id)
    return { versionId: v.id, n: v.n, changes: diffFileLists(prevHead?.files ?? [], v.files) }
  })
  await refreshCard(ctx, a.id)
  await publishArtifactFiles(ctx, a, { versionId: out.versionId, n: out.n, changes: out.changes })
  await snapshotPending(ctx, eq(artifacts.id, a.id))
}
