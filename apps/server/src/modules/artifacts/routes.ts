import { Readable } from 'node:stream'
import {
  type AnnotationDto,
  ARTIFACT_FILE_MAX_BYTES,
  ArtifactAgentSendReq,
  type ArtifactAgentSendRes,
  type ArtifactAssetRes,
  type ArtifactChatDto,
  ArtifactCommandReq,
  type ArtifactDesignSystem,
  ArtifactDesignSystemReq,
  type ArtifactDto,
  ArtifactEditReq,
  ArtifactFavoritesReq,
  type ArtifactHistoryDiffRes,
  type ArtifactHistoryListRes,
  ArtifactLinkMetaReq,
  type ArtifactLinkMetaRes,
  type ArtifactManifestRes,
  ArtifactManualVersionReq,
  ArtifactMoveReq,
  ArtifactPatchReq,
  type ArtifactPluginCommandDto,
  ArtifactPostReq,
  ArtifactPresenceReq,
  ArtifactPublishReq,
  type ArtifactPublishRes,
  ArtifactRenameVersionReq,
  type ArtifactRestoreCheckRes,
  ArtifactRestoreFilesReq,
  type ArtifactRestoreFilesRes,
  ArtifactRestoreVersionReq,
  ArtifactScreenId,
  ArtifactSealSessionReq,
  type ArtifactSealSessionRes,
  type ArtifactShareDto,
  ArtifactShareReq,
  ArtifactSubmitReq,
  type ArtifactSubmitRes,
  type ArtifactThreadDto,
  ArtifactThreadMessageReq,
  type ArtifactUploadRes,
  type ArtifactVersionDetail,
  type ArtifactVersionSummary,
  CreateAnnotationReq,
  CreateArtifactThreadReq,
  EditArtifactThreadMessageReq,
  type MessageDto,
  ReactArtifactThreadMessageReq,
  SendAnnotationsReq,
  SendArtifactThreadsReq,
  SYNC_BLOB_CONTENT_TYPE,
  SyncHash,
  SyncMissingReq,
  type SyncMissingRes,
  UpdateAnnotationReq,
  UpdateArtifactThreadReq,
} from '@gonggong/protocol'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Ctx } from '../../context.js'
import { requireMachine } from '../../daemon/auth.js'
import { artifacts, artifactVersions, bots, groups, messages, runs } from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { QuotaExceeded } from '../../lib/blob-store.js'
import { sha256 } from '../../lib/crypto.js'
import { fail } from '../../lib/errors.js'
import { requireUser } from '../auth/session.js'
import { findMember, readerGroupDto, requireMember } from '../groups/service.js'
import { sanitizeForShare } from '../personal/sanitize.js'
import { previewOrigin } from '../previews/routes.js'
import { publishRun } from '../runs/dto.js'
import { machineRun } from '../runs/machine-run.js'
import { createAnnotation, deleteAnnotation, listAnnotations, updateAnnotation } from './annotations.js'
import { artifactBlobs, artifactQuota, readBlob } from './blobs.js'
import { artifactChatRoot } from './chat.js'
import { sendAgentMessage, sendCommand, sendThreads } from './commands.js'
import { applyEdits, UPLOAD_READ_MAX, uploadFile } from './edits.js'
import { exportZip } from './export.js'
import { artifactHistory } from './history.js'
import { pluginCommands, pluginDesignSystems } from './kit.js'
import { artifactLinkMeta } from './link-meta.js'
import { moveArtifact } from './move.js'
import { setArtifactDesignSystem } from './new-work.js'
import { touchArtifactPresence } from './presence.js'
import {
  ASSET_UPLOAD_MAX_BYTES,
  diffVersionFile,
  listHistoryVersions,
  PublishConflictError,
  publishFiles,
  readStagedBlob,
  restoreVersionFiles,
  sniffMediaMime,
  uploadArtifactAsset,
  versionFilesByNumber,
} from './publish.js'
import {
  type Artifact,
  artifactAccess,
  artifactDetail,
  duplicateArtifact,
  findArtifact,
  listArtifacts,
  listVersions,
  manifestOf,
  refreshCard,
  renameArtifact,
  requireArtifact,
  requireVersion,
  restoreVersion,
  runTargets,
  submitVersion,
  versionDetail,
  viewArtifact,
} from './service.js'
import { openArtifactPreview, setShare, shareState } from './share.js'
import { snapshotPending } from './snapshots.js'
import { summarizeRunPrompt } from './summary.js'
import {
  createThread,
  deleteThread,
  deleteThreadMessage,
  editThreadMessage,
  listThreads,
  reactThreadMessage,
  replyThread,
  updateThread,
} from './threads.js'
import {
  checkRestoreConflicts,
  createManualVersion,
  deleteManualVersion,
  renameManualVersion,
  sealEditingSession,
} from './versions.js'
import { registerWorkRoutes } from './work-routes.js'
import { postWork } from './works.js'

const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024

type RunArtifactReq = FastifyRequest<{
  Params: { runId: string; id: string; hash?: string; vid?: string; screenId?: string }
}>

/** The run is of a bot on this machine and its run.start sent the artifact; cross-group reads still check live access. */
async function requireRunArtifact(ctx: Ctx, req: RunArtifactReq, opts?: { write?: boolean }) {
  const run = await machineRun(ctx, req)
  const a = await findArtifact(ctx.db, req.params.id)
  if (!a || !run.artifacts.includes(a.id)) return fail('forbidden', '本轮没有下发这个产物')
  if (a.groupId !== run.groupId) {
    if (opts?.write) return fail('forbidden', '跨群检出的产物仅作参考，不能修改')
    const member = await findMember(ctx, run.groupId, run.originUserId)
    const acc = member ? await artifactAccess(ctx, a, run.originUserId) : null
    if (!member || !acc || acc === 'private' || acc.teamId !== member.group.teamId)
      return fail('forbidden', '本轮没有下发这个产物')
  }
  return { run, a }
}

/** The artifact's bot runs on this machine, or a run of a bot on it was sent the artifact. */
async function requireMachineArtifact(
  ctx: Ctx,
  req: FastifyRequest<{ Params: { id: string } }>,
  opts?: { write?: boolean },
) {
  const machine = await requireMachine(ctx, req)
  const a = (await findArtifact(ctx.db, req.params.id)) ?? fail('not_found', '产物不存在')
  const [own] = a.botId
    ? await ctx.db
        .select({ id: bots.id })
        .from(bots)
        .where(and(eq(bots.id, a.botId), eq(bots.machineId, machine.id)))
    : []
  if (own) return a
  const [sent] = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .innerJoin(bots, eq(bots.id, runs.botId))
    .where(
      and(
        eq(bots.machineId, machine.id),
        opts?.write ? eq(runs.groupId, a.groupId) : undefined,
        sql`${runs.artifacts} @> ${JSON.stringify([a.id])}::jsonb`,
      ),
    )
    .limit(1)
  return sent ? a : fail('forbidden', '本轮没有下发这个产物')
}

const hashParam = (hash: string | undefined) => {
  const r = SyncHash.safeParse(hash)
  return r.success ? r.data : fail('invalid', '哈希无效')
}

/** Content some version of the artifact lists (or shows as its thumbnail). */
async function referenced(ctx: Ctx, a: Artifact, hash: string) {
  const [hit] = await ctx.db
    .select({ id: artifactVersions.id })
    .from(artifactVersions)
    .where(
      and(
        eq(artifactVersions.artifactId, a.id),
        sql`(${artifactVersions.files} @> ${JSON.stringify([{ hash }])}::jsonb or ${artifactVersions.thumbnailHash} = ${hash})`,
      ),
    )
    .limit(1)
  return !!hit
}

async function readAll(body: Readable, max: number, tooLarge: () => never) {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of body) {
    n += (c as Buffer).length
    if (n > max) tooLarge()
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

const quotaFull = (reply: FastifyReply) =>
  reply.status(413).send({
    error: 'invalid',
    message: t('群的产物存储已超过 {gb} GB 上限', { gb: artifactQuota.bytes / 1024 ** 3 }),
  })

/** A daemon's screenshot into the group's artifact store; its hash. */
async function storePng(a: Artifact, body: Readable) {
  const png = await readAll(body, THUMBNAIL_MAX_BYTES, () =>
    fail('invalid', '缩略图不能超过 {mb} MB', { mb: THUMBNAIL_MAX_BYTES / 1024 / 1024 }),
  )
  const hash = sha256(png)
  if ((await artifactBlobs.touch(a.groupId, hash)) === null)
    await artifactBlobs.write(a.groupId, hash, Readable.from([png]), false)
  return hash
}

const PNG_HEADERS = {
  'content-type': 'image/png',
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, no-cache',
}

const PreviewReq = z.object({ versionId: z.string().nullable().optional() })

/** Hosted artifacts (docs/archive/2026-11/产物托管与编辑-开发计划.md S1): daemon checkout / upload, members' reads. */
export function artifactRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    // Raw (optionally gzip) bytes streamed to disk; the store enforces the size limit.
    // Uploads are read by the routes (they refuse SVG themselves). Text uploads too: none of these routes takes
    // text/plain otherwise (this plugin's scope only).
    app.removeContentTypeParser('text/plain')
    app.addContentTypeParser(
      [
        SYNC_BLOB_CONTENT_TYPE,
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
        'image/svg+xml',
        'video/mp4',
        'video/webm',
        'video/quicktime',
        'application/pdf',
        'text/plain',
        'text/markdown',
      ],
      (_req, payload, done) => done(null, payload),
    )

    const pending = new Set<Promise<unknown>>()
    const onMachine = (machineId: string) => {
      const p = snapshotPending(ctx, eq(bots.machineId, machineId))
        .catch((err) => app.log.error(err))
        .finally(() => pending.delete(p))
      pending.add(p)
    }
    ctx.hub.on('online', onMachine)
    app.addHook('onClose', async () => {
      ctx.hub.off('online', onMachine)
      await Promise.all(pending)
    })

    // ── daemon (machine token) ──
    app.get<{ Params: { id: string; vid: string } }>(
      '/api/daemon/artifacts/:id/versions/:vid',
      async (req): Promise<ArtifactManifestRes> => {
        const a = await requireMachineArtifact(ctx, req)
        const v = await requireVersion(ctx.db, a, req.params.vid)
        return { versionId: v.id, files: v.files }
      },
    )

    app.put('/api/daemon/runs/:runId/artifacts/:id/blobs/:hash', async (req: RunArtifactReq, reply) => {
      const body = req.body as Readable
      try {
        const { a } = await requireRunArtifact(ctx, req, { write: true })
        const hash = hashParam(req.params.hash)
        if ((await artifactBlobs.touch(a.groupId, hash)) === null)
          await artifactBlobs.write(a.groupId, hash, body, req.headers['content-encoding'] === 'gzip')
      } catch (e) {
        if (!(e instanceof QuotaExceeded)) throw e
        return quotaFull(reply)
      } finally {
        body.resume()
      }
      return reply.status(204).send()
    })

    const sendBlob = async (a: Artifact, hash: string | undefined, reply: FastifyReply) => {
      const h = hashParam(hash)
      if (!(await referenced(ctx, a, h))) return fail('not_found', '文件内容不存在')
      return reply.header('content-type', SYNC_BLOB_CONTENT_TYPE).send(await artifactBlobs.open(a.groupId, h))
    }
    app.get('/api/daemon/runs/:runId/artifacts/:id/blobs/:hash', async (req: RunArtifactReq, reply) =>
      sendBlob((await requireRunArtifact(ctx, req)).a, req.params.hash, reply),
    )
    // artifact.snapshot: the machine fetches a version it did not make, outside any run.
    app.get<{ Params: { id: string; hash: string } }>(
      '/api/daemon/artifacts/:id/blobs/:hash',
      async (req, reply) => sendBlob(await requireMachineArtifact(ctx, req), req.params.hash, reply),
    )

    app.post(
      '/api/daemon/runs/:runId/artifacts/:id/blobs/missing',
      async (req: RunArtifactReq): Promise<SyncMissingRes> => {
        const { a } = await requireRunArtifact(ctx, req, { write: true })
        const { hashes } = SyncMissingReq.parse(req.body)
        const sizes = await Promise.all(hashes.map((h) => artifactBlobs.touch(a.groupId, h)))
        return { missing: hashes.filter((_, i) => sizes[i] === null) }
      },
    )

    app.post(
      '/api/daemon/runs/:runId/artifacts/:id/versions',
      async (req: RunArtifactReq): Promise<ArtifactSubmitRes> => {
        const { run, a } = await requireRunArtifact(ctx, req, { write: true })
        const access = await artifactAccess(ctx, a, run.originUserId)
        if (!access || access === 'private' || access.access !== 'edit')
          return fail('forbidden', '发起人只有该产物的查看权限，不能修改')
        const body = ArtifactSubmitReq.parse(req.body)
        const targets = body.source === 'run' ? await runTargets(ctx, run) : []
        let runSummary: string | null = null
        if (body.source === 'run') {
          const [trigger] = await ctx.db
            .select({ body: messages.body, botName: bots.name })
            .from(messages)
            .leftJoin(bots, eq(bots.id, run.botId))
            .where(eq(messages.id, run.triggerMessageId))
          runSummary = summarizeRunPrompt(trigger?.body, trigger?.botName)
        }
        const out = await submitVersion(ctx, a, {
          candidateOnly: targets.length > 0 && !targets.includes(a.id),
          parent: body.parentVersionId,
          submitKey: body.submitKey,
          files: body.files,
          source: body.source,
          summary: runSummary,
          runId: run.id,
          userId: null,
        })
        // The run card shows the versions it made (RunDto.artifacts); they may arrive after it ended.
        if (out.version.source === 'run') await publishRun(ctx, run)
        return { versionId: out.version.id, n: out.version.n, head: out.head, stale: out.stale }
      },
    )

    type ShotReq = FastifyRequest<{
      Params: { runId?: string; id: string; vid: string; screenId?: string }
    }>
    /** Stores a screenshot PUT by `auth`'s machine (a run's or the artifact's bot's). */
    const shot =
      (
        auth: (req: ShotReq) => Promise<Artifact>,
        save: (a: Artifact, req: ShotReq, png: Readable) => Promise<void>,
      ) =>
      async (req: ShotReq, reply: FastifyReply) => {
        const body = req.body as Readable
        try {
          await save(await auth(req), req, body)
        } catch (e) {
          if (!(e instanceof QuotaExceeded)) throw e
          return quotaFull(reply)
        } finally {
          body.resume()
        }
        return reply.status(204).send()
      }
    // One PNG per screen of the version's manifest (the canvas's 复制为 PNG); a retake replaces the screen's.
    const saveScreen = async (a: Artifact, req: ShotReq, body: Readable) => {
      const v = await requireVersion(ctx.db, a, req.params.vid)
      const screenId = ArtifactScreenId.safeParse(req.params.screenId)
      const manifest = await manifestOf(a, v)
      if (!screenId.success || !manifest?.screens.some((s) => s.id === screenId.data))
        return fail('not_found', '屏幕不存在')
      const hash = await storePng(a, body)
      const thumbs = [
        ...v.screenThumbs.filter((x) => x.screenId !== screenId.data),
        { screenId: screenId.data, hash },
      ]
      await ctx.db.update(artifactVersions).set({ screenThumbs: thumbs }).where(eq(artifactVersions.id, v.id))
    }
    const saveThumbnail = async (a: Artifact, req: ShotReq, body: Readable) => {
      const v = await requireVersion(ctx.db, a, req.params.vid)
      const hash = await storePng(a, body)
      await ctx.db.update(artifactVersions).set({ thumbnailHash: hash }).where(eq(artifactVersions.id, v.id))
      if (v.id === a.headVersionId) await refreshCard(ctx, a.id)
    }
    const byRun = async (req: ShotReq) =>
      (await requireRunArtifact(ctx, req as RunArtifactReq, { write: true })).a
    const byMachine = (req: ShotReq) => requireMachineArtifact(ctx, req, { write: true })
    const runBase = '/api/daemon/runs/:runId/artifacts/:id/versions/:vid'
    const machineBase = '/api/daemon/artifacts/:id/versions/:vid'
    app.put(`${runBase}/screens/:screenId/thumbnail`, shot(byRun, saveScreen))
    app.put(`${runBase}/thumbnail`, shot(byRun, saveThumbnail))
    app.put(`${machineBase}/screens/:screenId/thumbnail`, shot(byMachine, saveScreen))
    app.put(`${machineBase}/thumbnail`, shot(byMachine, saveThumbnail))

    // ── members ──
    app.get<{ Params: { id: string } }>('/api/groups/:id/artifacts', async (req): Promise<ArtifactDto[]> => {
      const me = await requireUser(ctx, req)
      const { member } = await requireMember(ctx, req.params.id, me.id)
      return listArtifacts(ctx, req.params.id, { userId: me.id, isAdmin: member.isAdmin })
    })

    registerWorkRoutes(app, ctx)

    app.get<{ Params: { id: string } }>('/api/artifacts/:id', async (req): Promise<ArtifactDto> => {
      const me = await requireUser(ctx, req)
      const { a, access, teamId, manager } = await viewArtifact(ctx, req.params.id, me.id)
      return { ...(await artifactDetail(ctx, a, me.id)), access, canManage: manager, teamId }
    })

    app.get<{ Params: { id: string } }>(
      '/api/artifacts/:id/versions',
      async (req): Promise<ArtifactVersionSummary[]> => {
        const me = await requireUser(ctx, req)
        return listVersions(ctx, (await viewArtifact(ctx, req.params.id, me.id)).a)
      },
    )

    app.get<{ Params: { id: string } }>(
      '/api/artifacts/:id/versions/history',
      async (req): Promise<ArtifactHistoryListRes> => {
        const me = await requireUser(ctx, req)
        const { a, access } = await viewArtifact(ctx, req.params.id, me.id)
        return listHistoryVersions(ctx, a, access === 'edit')
      },
    )

    app.get<{ Params: { id: string; n: string } }>(
      '/api/artifacts/:id/versions/by-number/:n/files',
      async (req) => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        return versionFilesByNumber(ctx, a, Number(req.params.n))
      },
    )

    app.get<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid',
      async (req): Promise<ArtifactVersionDetail> => {
        const me = await requireUser(ctx, req)
        return versionDetail(ctx, (await viewArtifact(ctx, req.params.id, me.id)).a, req.params.vid)
      },
    )

    app.get<{ Params: { id: string; vid: string }; Querystring: { path?: string } }>(
      '/api/artifacts/:id/versions/:vid/diff',
      async (req): Promise<ArtifactHistoryDiffRes> => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        return diffVersionFile(ctx, a, req.params.vid, req.query.path ?? '')
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/versions/manual',
      async (req): Promise<ArtifactVersionSummary> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = ArtifactManualVersionReq.parse(req.body)
        return createManualVersion(ctx, a, me.id, body)
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/versions/seal',
      async (req): Promise<ArtifactSealSessionRes> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = ArtifactSealSessionReq.parse(req.body)
        return sealEditingSession(ctx, a, me.id, body.sessionId)
      },
    )

    app.patch<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid',
      async (req): Promise<ArtifactVersionSummary> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = ArtifactRenameVersionReq.parse(req.body)
        return renameManualVersion(ctx, a, req.params.vid, body.label)
      },
    )

    app.delete<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        await deleteManualVersion(ctx, a, req.params.vid)
        return reply.status(204).send()
      },
    )

    app.get<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid/restore-check',
      async (req): Promise<ArtifactRestoreCheckRes> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return checkRestoreConflicts(ctx, a, req.params.vid, me.id)
      },
    )

    app.put<{ Params: { id: string } }>('/api/artifacts/:id/presence', async (req) => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      const body = ArtifactPresenceReq.parse(req.body)
      touchArtifactPresence(a.id, me, body.sessionId, body.active ?? true, ctx.now())
      return { ok: true }
    })

    app.post<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid/restore',
      async (req): Promise<ArtifactDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = req.body ? ArtifactRestoreVersionReq.parse(req.body) : {}
        await restoreVersion(ctx, a, req.params.vid, { backup: body.backup, userId: me.id })
        return artifactDetail(ctx, (await findArtifact(ctx.db, a.id)) as Artifact, me.id)
      },
    )

    app.post<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid/restore-files',
      async (req): Promise<ArtifactRestoreFilesRes> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = ArtifactRestoreFilesReq.parse(req.body ?? {})
        return restoreVersionFiles(ctx, a, me, req.params.vid, body.paths, body.clientId)
      },
    )

    app.get<{ Params: { id: string; vid: string } }>(
      '/api/artifacts/:id/versions/:vid/thumbnail',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        const v = await requireVersion(ctx.db, a, req.params.vid)
        if (!v.thumbnailHash) return fail('not_found', '还没有截图')
        return reply.headers(PNG_HEADERS).send(await artifactBlobs.open(a.groupId, v.thumbnailHash))
      },
    )

    app.get<{ Params: { id: string; vid: string; screenId: string } }>(
      '/api/artifacts/:id/versions/:vid/screens/:screenId/thumbnail',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        const v = await requireVersion(ctx.db, a, req.params.vid)
        const shot =
          v.screenThumbs.find((x) => x.screenId === req.params.screenId) ?? fail('not_found', '还没有截图')
        return reply.headers(PNG_HEADERS).send(await artifactBlobs.open(a.groupId, shot.hash))
      },
    )

    // Source for the code view and broker reads: always plain text, never rendered on the main site.
    app.get<{ Params: { id: string; '*': string }; Querystring: { version?: string } }>(
      '/api/artifacts/:id/files/*',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        const v = await requireVersion(ctx.db, a, req.query.version)
        const file = v.files.find((f) => f.path === req.params['*']) ?? fail('not_found', '文件不存在')
        return reply
          .headers({
            'content-type': 'text/plain; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
            'cache-control': 'private, no-cache',
          })
          .send(await artifactBlobs.open(a.groupId, file.hash))
      },
    )

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/chat', async (req): Promise<ArtifactChatDto> => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      const member = await findMember(ctx, a.groupId, me.id)
      if (!member) {
        const [home] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
        if (home?.kind === 'task') return fail('forbidden', '仅所有者可见')
      }
      const root = await artifactChatRoot(ctx, a)
      return member
        ? { rootId: root.id }
        : { rootId: root.id, group: await readerGroupDto(ctx, me.id, a.groupId) }
    })

    app.get<{ Params: { id: string } }>('/api/artifacts/:id/history', async (req) => {
      const me = await requireUser(ctx, req)
      return artifactHistory(ctx, await requireArtifact(ctx, req.params.id, me.id))
    })

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/preview', async (req) => {
      const me = await requireUser(ctx, req)
      const { a } = await viewArtifact(ctx, req.params.id, me.id)
      const { versionId = null } = PreviewReq.parse(req.body ?? {})
      const p = await openArtifactPreview(ctx, a, versionId)
      return { previewId: p.id, origin: previewOrigin(ctx, p, req), url: `/api/previews/${p.id}/open` }
    })

    app.get<{ Params: { id: string }; Querystring: { version?: string } }>(
      '/api/artifacts/:id/export.zip',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const member = await findMember(ctx, a.groupId, me.id)
        const [home] = member
          ? []
          : await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
        const target = !member && home?.kind === 'task' ? { ...a, title: sanitizeForShare(a.title) } : a
        const out = await exportZip(ctx, target, await requireVersion(ctx.db, a, req.query.version || null))
        return reply
          .headers({
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="${out.name}"`,
            'cache-control': 'private, no-cache',
          })
          .send(out.body)
      },
    )

    app.get<{ Params: { id: string } }>(
      '/api/artifacts/:id/share',
      async (req): Promise<ArtifactShareDto> => {
        const me = await requireUser(ctx, req)
        return shareState(ctx, (await viewArtifact(ctx, req.params.id, me.id)).a, req)
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/share',
      async (req): Promise<ArtifactShareDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return setShare(ctx, me, a, ArtifactShareReq.parse(req.body), req)
      },
    )

    // One editor save may carry several files up to ARTIFACT_FILE_MAX_BYTES each, base64-encoded.
    const PUBLISH_BODY_LIMIT = 4 * ARTIFACT_FILE_MAX_BYTES
    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/publish',
      { bodyLimit: PUBLISH_BODY_LIMIT },
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const body = ArtifactPublishReq.parse(req.body)
        try {
          const out: ArtifactPublishRes = await publishFiles(ctx, me, a, body)
          return out
        } catch (e) {
          if (e instanceof PublishConflictError)
            return reply
              .status(409)
              .send({ error: 'conflict', message: t('文件已被其他人修改'), paths: e.paths })
          if (e instanceof QuotaExceeded) return quotaFull(reply)
          throw e
        }
      },
    )

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/assets', async (req, reply) => {
      const body = req.body as Readable | undefined
      try {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        if (!body || typeof body.pipe !== 'function')
          return fail('invalid', '只能上传图片（PNG、JPG、WebP、GIF）或视频（MP4、WebM、MOV）')
        const bytes = await readAll(body, ASSET_UPLOAD_MAX_BYTES, () =>
          fail('invalid', '文件不能超过 {mb} MB', { mb: ASSET_UPLOAD_MAX_BYTES / 1024 / 1024 }),
        )
        const out: ArtifactAssetRes = await uploadArtifactAsset(a, req.headers['content-type'], bytes)
        return out
      } catch (e) {
        if (!(e instanceof QuotaExceeded)) throw e
        return quotaFull(reply)
      } finally {
        body?.resume?.()
      }
    })

    // Image assets embedded in page docs (staged before save or promoted into `_blob/<32hex>` on save).
    app.get<{ Params: { id: string; assetId: string }; Querystring: { version?: string } }>(
      '/api/artifacts/:id/assets/:assetId',
      async (req, reply) => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        const id32 = req.params.assetId
        if (!/^[0-9a-f]{32}$/.test(id32)) return fail('not_found', '文件不存在')
        const v =
          a.headVersionId || req.query.version ? await requireVersion(ctx.db, a, req.query.version) : null
        const fromVersion = v?.files.find((f) => f.path === `_blob/${id32}` || f.hash.startsWith(id32))
        const staged = !fromVersion && !req.query.version ? await readStagedBlob(a.groupId, a.id, id32) : null
        const hash = fromVersion?.hash ?? staged?.hash
        if (!hash) return fail('not_found', '文件不存在')
        const buf = await readBlob(a.groupId, hash)
        const contentType = sniffMediaMime(buf)
        if (!contentType.startsWith('image/')) return fail('not_found', '文件不存在')
        return reply
          .headers({
            'content-type': contentType,
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, max-age=31536000, immutable',
          })
          .send(buf)
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/agent-send',
      async (req): Promise<ArtifactAgentSendRes> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return sendAgentMessage(ctx, me, a, ArtifactAgentSendReq.parse(req.body))
      },
    )

    // ── editing (S2) ──
    app.post<{ Params: { id: string } }>('/api/artifacts/:id/edits', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      const rawHeader = req.headers['x-edit-session']
      const headerSession = typeof rawHeader === 'string' && rawHeader.trim() ? rawHeader.trim() : undefined
      const body = ArtifactEditReq.parse({
        ...(req.body as Record<string, unknown>),
        ...(headerSession && !(req.body as Record<string, unknown>)?.sessionId
          ? { sessionId: headerSession }
          : {}),
      })
      try {
        await applyEdits(ctx, a, me.id, body)
      } catch (e) {
        if (!(e instanceof QuotaExceeded)) throw e
        return quotaFull(reply)
      }
      return artifactDetail(ctx, (await findArtifact(ctx.db, a.id)) as Artifact, me.id)
    })

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/link-meta',
      async (req): Promise<ArtifactLinkMetaRes> => {
        const me = await requireUser(ctx, req)
        await requireArtifact(ctx, req.params.id, me.id)
        return artifactLinkMeta(ArtifactLinkMetaReq.parse(req.body).url)
      },
    )

    app.get<{ Params: { id: string } }>(
      '/api/artifacts/:id/design-systems',
      async (req): Promise<ArtifactDesignSystem[]> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return pluginDesignSystems(ctx.db, a.pluginVersionId)
      },
    )
    app.put<{ Params: { id: string } }>(
      '/api/artifacts/:id/design-system',
      async (req): Promise<ArtifactDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const { designSystemId } = ArtifactDesignSystemReq.parse(req.body)
        return artifactDetail(ctx, await setArtifactDesignSystem(ctx, a, designSystemId), me.id)
      },
    )

    app.get<{ Params: { id: string } }>(
      '/api/artifacts/:id/commands',
      async (req): Promise<ArtifactPluginCommandDto[]> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return (await pluginCommands(ctx.db, a.pluginVersionId)).map(({ prompt: _, ...c }) => c)
      },
    )

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/uploads', async (req, reply) => {
      const body = req.body as Readable | undefined
      try {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        if (!body || typeof body.pipe !== 'function')
          return fail('invalid', '只能上传图片（PNG、JPG、WebP、GIF）、PDF 或文本文件')
        const bytes = await readAll(body, UPLOAD_READ_MAX, () =>
          fail('invalid', '文件不能超过 {mb} MB', { mb: UPLOAD_READ_MAX / 1024 / 1024 }),
        )
        const out: ArtifactUploadRes = await uploadFile(a, req.headers['content-type'], bytes)
        return out
      } catch (e) {
        if (!(e instanceof QuotaExceeded)) throw e
        return quotaFull(reply)
      } finally {
        body?.resume?.()
      }
    })

    app.patch<{ Params: { id: string } }>('/api/artifacts/:id', async (req): Promise<ArtifactDto> => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      return artifactDetail(ctx, await renameArtifact(ctx, a, ArtifactPatchReq.parse(req.body).title), me.id)
    })

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/duplicate',
      async (req): Promise<ArtifactDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return artifactDetail(ctx, await duplicateArtifact(ctx, a, me.id), me.id)
      },
    )

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/move', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const view = await viewArtifact(ctx, req.params.id, me.id)
      const { groupId } = ArtifactMoveReq.parse(req.body)
      try {
        const moved = await moveArtifact(ctx, view.a, me.id, groupId)
        return {
          ...(await artifactDetail(ctx, moved, me.id)),
          access: view.access,
          canManage: view.manager,
          teamId: view.teamId,
        }
      } catch (e) {
        if (!(e instanceof QuotaExceeded)) throw e
        return quotaFull(reply)
      }
    })

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/post', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const { a } = await viewArtifact(ctx, req.params.id, me.id)
      const { groupId } = ArtifactPostReq.parse(req.body)
      await postWork(ctx, me, a, groupId)
      return reply.code(204).send()
    })

    app.put<{ Params: { id: string } }>('/api/artifacts/:id/favorites', async (req): Promise<ArtifactDto> => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      const { screenIds } = ArtifactFavoritesReq.parse(req.body)
      const [updated] = await ctx.db
        .update(artifacts)
        .set({ favorites: [...new Set(screenIds)] })
        .where(eq(artifacts.id, a.id))
        .returning()
      return artifactDetail(ctx, updated as Artifact, me.id)
    })

    app.post<{ Params: { id: string } }>('/api/artifacts/:id/commands', async (req): Promise<MessageDto> => {
      const me = await requireUser(ctx, req)
      const a = await requireArtifact(ctx, req.params.id, me.id)
      return sendCommand(ctx, me, a, ArtifactCommandReq.parse(req.body))
    })

    // ── annotations ──
    app.get<{ Params: { id: string }; Querystring: { version?: string } }>(
      '/api/artifacts/:id/annotations',
      async (req): Promise<AnnotationDto[]> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return listAnnotations(ctx, a, req.query.version || undefined)
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/annotations',
      async (req): Promise<AnnotationDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return createAnnotation(ctx, me, a, CreateAnnotationReq.parse(req.body))
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/annotations/send',
      async (req): Promise<MessageDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        const { annotationIds, ...r } = SendAnnotationsReq.parse(req.body)
        return sendThreads(ctx, me, a, { ...r, threadIds: annotationIds })
      },
    )

    app.patch<{ Params: { id: string } }>('/api/annotations/:id', async (req): Promise<AnnotationDto> => {
      const me = await requireUser(ctx, req)
      return updateAnnotation(ctx, me, req.params.id, UpdateAnnotationReq.parse(req.body))
    })

    app.delete<{ Params: { id: string } }>('/api/annotations/:id', async (req, reply) => {
      const me = await requireUser(ctx, req)
      await deleteAnnotation(ctx, me.id, req.params.id)
      return reply.status(204).send()
    })

    // ── comment threads (every kind; people outside the group read them) ──
    app.get<{ Params: { id: string }; Querystring: { version?: string } }>(
      '/api/artifacts/:id/threads',
      async (req): Promise<ArtifactThreadDto[]> => {
        const me = await requireUser(ctx, req)
        const { a } = await viewArtifact(ctx, req.params.id, me.id)
        return listThreads(ctx, a, req.query.version || undefined)
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/threads',
      async (req): Promise<ArtifactThreadDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return createThread(ctx, me, a, CreateArtifactThreadReq.parse(req.body))
      },
    )

    app.post<{ Params: { id: string } }>(
      '/api/artifacts/:id/threads/send',
      async (req): Promise<MessageDto> => {
        const me = await requireUser(ctx, req)
        const a = await requireArtifact(ctx, req.params.id, me.id)
        return sendThreads(ctx, me, a, SendArtifactThreadsReq.parse(req.body))
      },
    )

    app.patch<{ Params: { id: string } }>(
      '/api/artifact-threads/:id',
      async (req): Promise<ArtifactThreadDto> => {
        const me = await requireUser(ctx, req)
        return updateThread(ctx, me, req.params.id, UpdateArtifactThreadReq.parse(req.body))
      },
    )

    app.delete<{ Params: { id: string } }>('/api/artifact-threads/:id', async (req, reply) => {
      const me = await requireUser(ctx, req)
      await deleteThread(ctx, me.id, req.params.id)
      return reply.status(204).send()
    })

    app.post<{ Params: { id: string } }>(
      '/api/artifact-threads/:id/messages',
      async (req): Promise<ArtifactThreadDto> => {
        const me = await requireUser(ctx, req)
        return replyThread(ctx, me, req.params.id, ArtifactThreadMessageReq.parse(req.body))
      },
    )

    type MessageParams = { Params: { id: string; messageId: string } }
    app.patch<MessageParams>('/api/artifact-threads/:id/messages/:messageId', async (req) => {
      const me = await requireUser(ctx, req)
      const r = EditArtifactThreadMessageReq.parse(req.body)
      return editThreadMessage(ctx, me.id, req.params.id, req.params.messageId, r)
    })

    app.delete<MessageParams>('/api/artifact-threads/:id/messages/:messageId', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const th = await deleteThreadMessage(ctx, me.id, req.params.id, req.params.messageId)
      return th ?? reply.status(204).send()
    })

    app.post<MessageParams>(
      '/api/artifact-threads/:id/messages/:messageId/reactions',
      async (req): Promise<ArtifactThreadDto> => {
        const me = await requireUser(ctx, req)
        const r = ReactArtifactThreadMessageReq.parse(req.body)
        return reactThreadMessage(ctx, me.id, req.params.id, req.params.messageId, r)
      },
    )
  }
}
