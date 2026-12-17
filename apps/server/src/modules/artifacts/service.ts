import { randomBytes } from 'node:crypto'
import {
  ARTIFACT_CONTEXT_ISSUES_MAX,
  type ArtifactAccess,
  type ArtifactCard,
  type ArtifactDto,
  type ArtifactFile,
  type ArtifactLink,
  type ArtifactVersionDetail,
  type ArtifactVersionDto,
  type ArtifactVersionKind,
  type ArtifactVersionSource,
  type ArtifactVersionSummary,
  type ArtifactVisibility,
  artifactDigestText,
  type DaemonArtifactRef,
  GG_ARTIFACT_MANIFEST,
  type GgArtifactManifest,
  type ProtocolKey,
  type RunStatus,
  TERMINAL_RUN_STATUS,
} from '@gonggong/protocol'
import { and, count, desc, eq, inArray, isNull, notInArray, or, type SQL, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/client.js'
import {
  artifactMembers,
  artifacts,
  artifactVersions,
  bots,
  groupMembers,
  groups,
  messages,
  plugins,
  runs,
  users,
} from '../../db/schema.js'
import { t, zh } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { groupTitle, translateGroupTitle } from '../groups/title.js'
import {
  authorName,
  type MessageMeta,
  type MessageRow,
  memberIds,
  messageDto,
  postEvent,
} from '../messages/service.js'
import { sanitizeForShare } from '../personal/sanitize.js'
import { avatarUrl } from '../users/dto.js'
import { type Artifact, findArtifact, readableBy, readableInTeam } from './access.js'
import { artifactActivity, endRunActivity } from './activity.js'
import { artifactBlobs, readBlob } from './blobs.js'
import { diffFileLists, publishArtifactFiles } from './events.js'
import { digestOf, screenIdOf } from './files.js'
import { linksOf } from './html.js'
import { pluginKit } from './kit.js'
import { lintVersion, parseManifest } from './lint.js'
import { clearBurst } from './publish.js'
import { snapshotPending } from './snapshots.js'
import { buildFallbackSummaries, resolveVersionSummary, summarizeRunPrompt } from './summary.js'
import { resolveUndoRedo, restoreVersion } from './versions.js'

export {
  type Artifact,
  artifactAccess,
  artifactGrantees,
  changeableBy,
  findArtifact,
  foregroundArtifact,
  isArtifactManager,
  readableBy,
  readableInTeam,
  requireArtifact,
  viewArtifact,
} from './access.js'
export { restoreVersion }
export type Version = typeof artifactVersions.$inferSelect
type Read = Pick<Db, 'select'>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Runs holding a bot's slot: while one has an artifact checked out, the panel is read-only. */
const ACTIVE = ['running', 'awaiting_approval', 'awaiting_answer']
/** Artifacts a run checks out at most (targets first, see runArtifacts). */
const RUN_ARTIFACTS_MAX = 20

const SLUG = 'abcdefghijklmnopqrstuvwxyz0123456789'
/** `design/<base>-<4 random>`. */
export const newArtifactDir = (base: string) =>
  `design/${base}-${[...randomBytes(4)].map((b) => SLUG[b % SLUG.length]).join('')}`

type Thumb = Pick<Version, 'id' | 'artifactId' | 'thumbnailHash'>
export const thumbnailUrl = (v: Thumb) =>
  v.thumbnailHash ? `/api/artifacts/${v.artifactId}/versions/${v.id}/thumbnail` : null

/** The screens a version's files hold (`screens/<id>.html`), without reading its manifest. */
const screenIdsOf = (v: Pick<Version, 'files'>) => v.files.flatMap((f) => screenIdOf(f.path) ?? [])

/** An ancestor's thumbnail, and the ancestor whose PNG each screen without its own shows. */
type Fallback = { thumb?: Thumb; screens: Map<string, string> }

/**
 * For each version without a thumbnail (or a screen PNG) of its own yet: the nearest ancestor's, shown marked stale.
 * The daemon screenshots a run's version after the turn, a `local` one never (it is uploaded before the turn) and an
 * `edit` one when the bot's machine is online (artifact.snapshot). A screen no ancestor shot gets none.
 */
async function fallbacks(db: Read, vs: Version[]) {
  const out = new Map<string, Fallback>()
  const need = vs.flatMap((v) => {
    const own = new Set(v.screenThumbs.map((x) => x.screenId))
    const screens = screenIdsOf(v).filter((id) => !own.has(id))
    return !v.thumbnailHash || screens.length ? [{ v, screens }] : []
  })
  if (!need.length) return out
  const all = await db
    .select({
      id: artifactVersions.id,
      artifactId: artifactVersions.artifactId,
      parentVersionId: artifactVersions.parentVersionId,
      thumbnailHash: artifactVersions.thumbnailHash,
      screenThumbs: artifactVersions.screenThumbs,
    })
    .from(artifactVersions)
    .where(inArray(artifactVersions.artifactId, [...new Set(need.map(({ v }) => v.artifactId))]))
  const byId = new Map(all.map((r) => [r.id, r]))
  const parent = (v: { parentVersionId: string | null }) =>
    v.parentVersionId ? byId.get(v.parentVersionId) : undefined
  for (const { v, screens } of need) {
    const f: Fallback = { screens: new Map() }
    const want = new Set(screens)
    let thumb = !v.thumbnailHash
    for (let p = parent(v), hops = 0; p && (thumb || want.size) && hops < all.length; p = parent(p), hops++) {
      if (thumb && p.thumbnailHash) {
        f.thumb = p
        thumb = false
      }
      for (const x of p.screenThumbs) if (want.delete(x.screenId)) f.screens.set(x.screenId, p.id)
    }
    if (f.thumb || f.screens.size) out.set(v.id, f)
  }
  return out
}

const runOriginUser = alias(users, 'run_origin_user')

const versionRows = (db: Read, where: SQL | undefined) =>
  db
    .select({
      v: artifactVersions,
      bot: bots.name,
      botAvatar: bots.avatarImage,
      user: users.name,
      userAvatar: users.avatar,
      originUserId: runs.originUserId,
      originUser: runOriginUser.name,
      originUserAvatar: runOriginUser.avatar,
      triggerBody: messages.body,
    })
    .from(artifactVersions)
    .leftJoin(runs, eq(runs.id, artifactVersions.runId))
    .leftJoin(bots, eq(bots.id, runs.botId))
    .leftJoin(users, eq(users.id, artifactVersions.userId))
    .leftJoin(runOriginUser, eq(runOriginUser.id, runs.originUserId))
    .leftJoin(messages, eq(messages.id, runs.triggerMessageId))
    .where(where)

type VersionRow = Awaited<ReturnType<typeof versionRows>>[number]

const screenThumbUrl = (artifactId: string, versionId: string, screenId: string) =>
  `/api/artifacts/${artifactId}/versions/${versionId}/screens/${screenId}/thumbnail`

function summary(
  {
    v,
    bot,
    botAvatar,
    user,
    userAvatar,
    originUserId,
    originUser,
    originUserAvatar,
    triggerBody,
  }: VersionRow,
  fb?: Fallback,
  fallbackSummary?: string | null,
): ArtifactVersionSummary {
  const screens = [
    ...v.screenThumbs.map((x) => ({
      screenId: x.screenId,
      url: screenThumbUrl(v.artifactId, v.id, x.screenId),
    })),
    ...[...(fb?.screens ?? [])].map(([screenId, from]) => ({
      screenId,
      url: screenThumbUrl(v.artifactId, from, screenId),
      stale: true,
    })),
  ]
  return {
    id: v.id,
    artifactId: v.artifactId,
    n: v.n,
    parentVersionId: v.parentVersionId,
    source: v.source as ArtifactVersionSource,
    kind: v.kind as ArtifactVersionKind,
    label: v.label,
    sessionId: v.sessionId,
    summary: resolveVersionSummary({
      summary: v.summary,
      source: v.source,
      triggerBody,
      botName: bot,
      fallback: fallbackSummary,
    }),
    runId: v.runId,
    userId: v.userId,
    digest: v.digest,
    thumbnailUrl: thumbnailUrl(fb?.thumb ?? v),
    ...(fb?.thumb && { thumbnailStale: true }),
    ...(screens.length > 0 && { screenThumbs: screens }),
    stale: v.stale,
    issues: v.issues,
    createdAt: v.createdAt.toISOString(),
    authorName: bot ?? user ?? null,
    authorAvatar: avatarUrl(botAvatar ?? userAvatar ?? null),
    editorId: v.userId ?? originUserId ?? null,
    editorName: user ?? originUser ?? null,
    editorAvatar: avatarUrl(userAvatar ?? originUserAvatar ?? null),
  }
}

export async function versionSummaryById(
  ctx: Ctx,
  versionId: string,
): Promise<ArtifactVersionSummary | null> {
  const [row] = await versionRows(ctx.db, eq(artifactVersions.id, versionId))
  if (!row) return null
  const fb = (await fallbacks(ctx.db, [row.v])).get(row.v.id)
  return summary(row, fb)
}

const versionDto = (row: VersionRow, fb?: Fallback): ArtifactVersionDto => ({
  ...summary(row, fb),
  files: row.v.files,
})

type Runner = NonNullable<ArtifactDto['runner']>

/** The group's artifacts a live run has checked out, each with that run's bot and status (the latest run wins). */
export async function runners(db: Read, groupId: string) {
  const live = await db
    .select({ ids: runs.artifacts, botId: runs.botId, status: runs.status })
    .from(runs)
    .where(and(eq(runs.groupId, groupId), inArray(runs.status, ACTIVE)))
    .orderBy(runs.queuedAt)
  const out = new Map<string, Runner>()
  for (const r of live)
    for (const id of r.ids) out.set(id, { botId: r.botId, status: r.status as Runner['status'] })
  return out
}

/** Runs per bot of the group waiting for their machine (offline_wait): ArtifactDto.queued. */
async function offlineWaits(db: Read, groupId: string) {
  const rows = await db
    .select({ botId: runs.botId, n: count() })
    .from(runs)
    .where(and(eq(runs.groupId, groupId), eq(runs.status, 'offline_wait')))
    .groupBy(runs.botId)
  return new Map(rows.map((r) => [r.botId, r.n]))
}

export async function manifestOf(a: Artifact, v: Version | undefined): Promise<GgArtifactManifest | null> {
  const f = v?.files.find((x) => x.path === GG_ARTIFACT_MANIFEST)
  if (!f) return null
  const parsed = parseManifest(
    (await readBlob(a.groupId, f.hash).catch(() => Buffer.from(''))).toString('utf8'),
  )
  return 'manifest' in parsed ? parsed.manifest : null
}

type Live = { runner: Runner | null; waits: Map<string, number>; fb?: Fallback }

function dto(a: Artifact, head: VersionRow | undefined, live: Live): ArtifactDto {
  const queuedRunCount = (a.botId && live.waits.get(a.botId)) || 0
  return {
    id: a.id,
    groupId: a.groupId,
    title: a.title,
    dir: a.dir,
    pluginId: a.pluginId,
    pluginVersionId: a.pluginVersionId,
    designSystemId: a.designSystemId,
    headVersionId: a.headVersionId,
    head: head ? summary(head, live.fb) : null,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    archivedAt: a.archivedAt?.toISOString() ?? null,
    running: !!live.runner,
    runner: live.runner,
    activity: artifactActivity(a.id),
    queued: queuedRunCount > 0,
    queuedRunCount,
    favorites: a.favorites,
    botId: a.botId,
    visibility: a.visibility as ArtifactVisibility,
    createdBy: a.createdBy,
    site: a.siteDir !== null,
    kind: a.kind,
    editorVersion: a.editorVersion,
  }
}

/** The group's artifacts, without the private ones `viewer` may not open. */
export async function listArtifacts(
  ctx: Ctx,
  groupId: string,
  viewer: { userId: string; isAdmin: boolean },
): Promise<ArtifactDto[]> {
  const all = await ctx.db
    .select({ a: artifacts, owner: bots.ownerId, grant: artifactMembers.role })
    .from(artifacts)
    .leftJoin(bots, eq(bots.id, artifacts.botId))
    .leftJoin(
      artifactMembers,
      and(eq(artifactMembers.artifactId, artifacts.id), eq(artifactMembers.userId, viewer.userId)),
    )
    .where(and(eq(artifacts.groupId, groupId), isNull(artifacts.archivedAt)))
    .orderBy(desc(artifacts.updatedAt))
  const list = all.flatMap((r) => {
    const owned = !!r.a.createdBy
    const manager = owned ? r.a.createdBy === viewer.userId : viewer.isAdmin || r.owner === viewer.userId
    const access: ArtifactAccess | null = owned
      ? r.a.createdBy === viewer.userId
        ? 'edit'
        : ((r.grant as ArtifactAccess | null) ?? (r.a.visibility !== 'private' ? 'view' : null))
      : r.a.visibility !== 'private' || manager
        ? 'edit'
        : ((r.grant as ArtifactAccess | null) ?? null)
    return access ? [{ a: r.a, access, canManage: manager }] : []
  })
  const heads = list.flatMap(({ a }) => (a.headVersionId ? [a.headVersionId] : []))
  const [rows, running, waits] = await Promise.all([
    heads.length ? versionRows(ctx.db, inArray(artifactVersions.id, heads)) : [],
    runners(ctx.db, groupId),
    offlineWaits(ctx.db, groupId),
  ])
  const byId = new Map(rows.map((r) => [r.v.id, r]))
  const fb = await fallbacks(
    ctx.db,
    rows.map((r) => r.v),
  )
  return list.map(({ a, access, canManage }) => {
    const head = a.headVersionId ? byId.get(a.headVersionId) : undefined
    return {
      ...dto(a, head, { runner: running.get(a.id) ?? null, waits, fb: head && fb.get(head.v.id) }),
      access,
      canManage,
    }
  })
}

export async function artifactDetail(ctx: Ctx, a: Artifact, viewerId?: string): Promise<ArtifactDto> {
  const [head] = a.headVersionId ? await versionRows(ctx.db, eq(artifactVersions.id, a.headVersionId)) : []
  const [{ undoVersionId, redoVersionId }, [creator], [home], [member], fb, runnerMap, waits] =
    await Promise.all([
      resolveUndoRedo(ctx, a.id, head?.v),
      a.createdBy ? ctx.db.select({ name: users.name }).from(users).where(eq(users.id, a.createdBy)) : [],
      ctx.db.select({ title: groupTitle, kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId)),
      viewerId
        ? ctx.db
            .select({ userId: groupMembers.userId })
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, a.groupId), eq(groupMembers.userId, viewerId)))
        : [],
      head ? fallbacks(ctx.db, [head.v]) : Promise.resolve(new Map<string, Fallback>()),
      runners(ctx.db, a.groupId),
      offlineWaits(ctx.db, a.groupId),
    ])
  const live = { runner: runnerMap.get(a.id) ?? null, waits, fb: head ? fb.get(head.v.id) : undefined }
  const groupKind = home?.kind as ArtifactDto['groupKind']
  const hideGroupTitle =
    groupKind === 'works' || ((groupKind === 'dm' || groupKind === 'task') && (!viewerId || !member))
  const base = dto(a, head, live)
  const externalTask = groupKind === 'task' && (!viewerId || !member)
  return {
    ...base,
    ...(externalTask && {
      title: sanitizeForShare(base.title),
      ...(base.activity && {
        activity: base.activity.map((x) => ({ ...x, title: sanitizeForShare(x.title) })),
      }),
    }),
    creatorName: creator?.name ?? null,
    groupTitle: hideGroupTitle ? '' : home ? translateGroupTitle(home.title) : '',
    ...(groupKind && { groupKind }),
    manifest: await manifestOf(a, head?.v),
    undoVersionId,
    redoVersionId,
  }
}

export async function listVersions(ctx: Ctx, a: Artifact) {
  const rows = await versionRows(ctx.db, eq(artifactVersions.artifactId, a.id)).orderBy(
    desc(artifactVersions.n),
  )
  const fb = await fallbacks(
    ctx.db,
    rows.map((r) => r.v),
  )
  const needsFallback = rows.some(
    (r) => !r.v.summary && !(r.v.source === 'run' && summarizeRunPrompt(r.triggerBody, r.bot)),
  )
  const headRow = rows.find((r) => r.v.id === a.headVersionId)?.v ?? rows[0]?.v
  const diffs = needsFallback ? buildFallbackSummaries(rows, await manifestOf(a, headRow)) : null
  return rows.map((r) => summary(r, fb.get(r.v.id), diffs?.get(r.v.id)))
}

export async function requireVersion(db: Read, a: Artifact, versionId: string | null | undefined) {
  const id = versionId ?? a.headVersionId ?? fail('not_found', '产物还没有版本')
  const [v] = isUuid(id)
    ? await db
        .select()
        .from(artifactVersions)
        .where(and(eq(artifactVersions.id, id), eq(artifactVersions.artifactId, a.id)))
    : []
  return v ?? fail('not_found', '版本不存在')
}

export async function versionDetail(
  ctx: Ctx,
  a: Artifact,
  versionId: string,
): Promise<ArtifactVersionDetail> {
  const v = await requireVersion(ctx.db, a, versionId)
  const [row] = await versionRows(ctx.db, eq(artifactVersions.id, v.id))
  const manifest = await manifestOf(a, v)
  const fb = (await fallbacks(ctx.db, [v])).get(v.id)
  const [parent] = v.parentVersionId
    ? await ctx.db
        .select({ files: artifactVersions.files })
        .from(artifactVersions)
        .where(eq(artifactVersions.id, v.parentVersionId))
    : []
  const before = new Map(parent?.files.map((f) => [f.path, f.hash]))
  const changedScreens = parent
    ? (manifest?.screens ?? [])
        .filter((s) => v.files.find((f) => f.path === s.file)?.hash !== before.get(s.file))
        .map((s) => s.id)
    : []
  return {
    ...versionDto(row as VersionRow, fb),
    manifest,
    links: await screenLinks(a, v, manifest),
    changedScreens,
  }
}

/**
 * Three-way merge by file of `theirs` (made on `base`) into `ours` (the head): null when a path changed differently
 * on both sides.
 */
function mergeFiles(base: ArtifactFile[], ours: ArtifactFile[], theirs: ArtifactFile[]) {
  const map = (files: ArtifactFile[]) => new Map(files.map((f) => [f.path, f]))
  const [b, o, t] = [map(base), map(ours), map(theirs)]
  const out: ArtifactFile[] = []
  for (const path of new Set([...o.keys(), ...t.keys(), ...b.keys()])) {
    const [bf, of, tf] = [b.get(path), o.get(path), t.get(path)]
    const pick = of?.hash === tf?.hash || tf?.hash === bf?.hash ? of : of?.hash === bf?.hash ? tf : null
    if (pick === null) return null
    if (pick) out.push(pick)
  }
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
}

/** The `data-gg-link`s of every screen the manifest lists. */
async function screenLinks(a: Artifact, v: Version, manifest: GgArtifactManifest | null) {
  const out: ArtifactLink[] = []
  for (const s of manifest?.screens ?? []) {
    const f = v.files.find((x) => x.path === s.file)
    if (!f) continue
    const html = (await readBlob(a.groupId, f.hash)).toString('utf8')
    for (const l of linksOf(html)) out.push({ from: s.id, ...l })
  }
  return out
}

/** `files` (made on `base`) merged into the head `ours`, or null when they overlap. */
async function mergeInto(tx: Tx, base: string, ours: string, files: ArtifactFile[]) {
  const rows = await tx
    .select({ id: artifactVersions.id, files: artifactVersions.files })
    .from(artifactVersions)
    .where(inArray(artifactVersions.id, [base, ours]))
  const of = (id: string) => rows.find((r) => r.id === id)?.files ?? []
  return mergeFiles(of(base), of(ours), files)
}

export type SubmitInput = {
  parent: string | null
  submitKey: string | null
  files: ArtifactFile[]
  source: ArtifactVersionSource
  kind?: ArtifactVersionKind
  label?: string | null
  sessionId?: string | null
  summary?: string | null
  runId: string | null
  userId: string | null
  /** Refuse (409) instead of keeping a stale candidate when it does not merge into the head: members' edits. */
  onlyHead?: boolean
  /** Kept as a stale candidate whatever its parent: a run's upload of an artifact its message did not point at. */
  candidateOnly?: boolean
}

/** Every file's content was uploaded to the artifact store with its declared size. */
async function checkUploaded(a: Artifact, files: ArtifactFile[]) {
  const sizes = await Promise.all(files.map((f) => artifactBlobs.size(a.groupId, f.hash)))
  files.forEach((f, i) => {
    if (sizes[i] === null) fail('invalid', '文件内容未上传：{path}', { path: f.path })
    if (sizes[i] !== f.size) fail('invalid', '文件大小与内容不符：{path}', { path: f.path })
  })
}

/**
 * A new version (§3.2): under the artifact's row lock, a retried `submitKey` gets the version it made; one based on
 * the head becomes the head. One based on an older version is merged into the head when the files they changed do not
 * overlap: an edit becomes the merged head itself; a run's upload is kept as a stale candidate (its machine's folder
 * matches it) with the merged version on top as the head. Anything else is kept as a stale candidate.
 */
export async function submitVersion(ctx: Ctx, a: Artifact, input: SubmitInput) {
  const files = [...input.files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
  await checkUploaded(a, files)
  const kit = await pluginKit(ctx.db, a.pluginVersionId)
  // A hosted site is someone's build, not a design to hold to the rules.
  const lint = async (list: ArtifactFile[]) =>
    a.siteDir === null ? lintVersion(list, (f) => readBlob(a.groupId, f.hash), kit) : []
  const issues = await lint(files)
  const out = await ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(artifacts).where(eq(artifacts.id, a.id)).for('update')
    if (!locked) return fail('not_found', '产物不存在')
    if (input.submitKey) {
      const [done] = await tx
        .select()
        .from(artifactVersions)
        .where(and(eq(artifactVersions.artifactId, a.id), eq(artifactVersions.submitKey, input.submitKey)))
      if (done) return { version: done, head: !done.stale, retried: true }
    }
    const parent = input.parent
    if (parent) {
      const [p] = isUuid(parent)
        ? await tx
            .select({ id: artifactVersions.id })
            .from(artifactVersions)
            .where(and(eq(artifactVersions.id, parent), eq(artifactVersions.artifactId, a.id)))
        : []
      if (!p) fail('invalid', '父版本不属于该产物')
    }
    const [prevHead] = locked.headVersionId
      ? await tx
          .select({ files: artifactVersions.files })
          .from(artifactVersions)
          .where(eq(artifactVersions.id, locked.headVersionId))
      : []
    const head = !input.candidateOnly && parent === locked.headVersionId
    const merged =
      !input.candidateOnly && !head && parent && locked.headVersionId
        ? await mergeInto(tx, parent, locked.headVersionId, files)
        : null
    if (!head && !merged && input.onlyHead) fail('conflict', '产物已有新版本，请刷新后重做')
    const [last] = await tx
      .select({ n: artifactVersions.n })
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, a.id))
      .orderBy(desc(artifactVersions.n))
      .limit(1)
    let n = last?.n ?? 0
    const insert = async (v: {
      parent: string | null
      files: ArtifactFile[]
      head: boolean
      issues: typeof issues
    }) => {
      const [row] = await tx
        .insert(artifactVersions)
        .values({
          artifactId: a.id,
          n: ++n,
          parentVersionId: v.parent,
          source: input.source,
          kind: input.kind ?? 'auto',
          label: input.label ?? null,
          sessionId: input.sessionId ?? null,
          summary: input.summary ?? null,
          runId: input.runId,
          userId: input.userId,
          submitKey: v.head && merged ? null : input.submitKey,
          files: v.files,
          digest: digestOf(v.files),
          stale: !v.head,
          issues: v.issues,
        })
        .returning()
      return row as Version
    }
    const own = merged && input.onlyHead ? null : await insert({ parent, files, head, issues })
    const top = merged
      ? await insert({ parent: locked.headVersionId, files: merged, head: true, issues: await lint(merged) })
      : own
    await tx
      .update(artifacts)
      .set({ updatedAt: ctx.now(), ...((head || merged) && { headVersionId: (top as Version).id }) })
      .where(eq(artifacts.id, a.id))
    if (head || merged) clearBurst(a.id)
    const version = (own ?? top) as Version
    const headVersion = (head || merged ? top : null) as Version | null
    const changes = headVersion ? diffFileLists(prevHead?.files ?? [], headVersion.files) : {}
    return { version, headVersion, head: !version.stale, retried: false, changes }
  })
  if (!out.retried) await refreshCard(ctx, a.id)
  if (!out.retried && out.headVersion) {
    await publishArtifactFiles(ctx, a, {
      versionId: out.headVersion.id,
      n: out.headVersion.n,
      changes: out.changes,
      author: input.source === 'run' ? 'agent' : undefined,
    })
  }
  if (!out.retried && out.head && input.source === 'edit') await snapshotPending(ctx, eq(artifacts.id, a.id))
  return { version: out.version, head: out.head, stale: out.version.stale }
}

export async function cardOf(db: Read, a: Artifact): Promise<ArtifactCard> {
  const [latest] = await db
    .select()
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, a.id))
    .orderBy(desc(artifactVersions.n))
    .limit(1)
  const head = !a.headVersionId
    ? undefined
    : latest?.id === a.headVersionId
      ? latest
      : (await db.select().from(artifactVersions).where(eq(artifactVersions.id, a.headVersionId)))[0]
  const stale = head ? (await fallbacks(db, [head])).get(head.id)?.thumb : undefined
  return {
    type: 'artifact',
    artifactId: a.id,
    title: a.title,
    versionN: head?.n ?? null,
    status: !head ? 'generating' : latest && latest.n > head.n && latest.stale ? 'stale-candidate' : 'ready',
    thumbnailUrl: head ? thumbnailUrl(stale ?? head) : null,
    ...(stale && { thumbnailStale: true }),
    issueCount: head?.issues.length ?? 0,
    visibility: a.visibility as ArtifactVisibility,
    createdBy: a.createdBy,
  }
}

/** The artifact's card follows its versions and title in place. */
export async function refreshCard(ctx: Ctx, artifactId: string) {
  const a = await findArtifact(ctx.db, artifactId)
  if (!a?.messageId) return
  const [row] = await ctx.db.select().from(messages).where(eq(messages.id, a.messageId))
  if (!row) return
  const meta = row.meta as MessageMeta
  const card = await cardOf(ctx.db, a)
  const i18n = meta.i18n?.params?.title !== undefined && {
    ...meta.i18n,
    params: { ...meta.i18n.params, title: a.title },
  }
  const [updated] = await ctx.db
    .update(messages)
    .set({
      meta: { ...meta, card, ...(i18n && { i18n }) },
      ...(i18n && { body: zh(i18n.key as ProtocolKey, i18n.params) }),
    })
    .where(eq(messages.id, row.id))
    .returning()
  const dto = messageDto(updated as MessageRow, await authorName(ctx, updated as MessageRow))
  ctx.bus.publish(await memberIds(ctx, dto.groupId), { t: 'message.edited', message: dto })
}

/** Last status each run's artifacts were refreshed for (this process): only changes push their cards again. */
const seenStatus = new Map<string, string>()

/**
 * A run's status changed: the cards of the artifacts it has checked out and of its bot's artifacts follow, so open
 * canvases reload `running` / `queued` (R04).
 */
export async function refreshRunArtifacts(
  ctx: Ctx,
  rows: { id: string; groupId: string; botId: string; status: string }[],
) {
  for (const run of rows) {
    if (seenStatus.get(run.id) === run.status) continue
    const ended = TERMINAL_RUN_STATUS.includes(run.status as RunStatus)
    if (ended) seenStatus.delete(run.id)
    else seenStatus.set(run.id, run.status)
    if (ended) await endRunActivity(ctx, run.id)
    const checkedOut = sql`${artifacts.id}::text in (select jsonb_array_elements_text(${runs.artifacts}) from ${runs} where ${runs.id} = ${run.id})`
    const list = await ctx.db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.groupId, run.groupId),
          isNull(artifacts.archivedAt),
          or(eq(artifacts.botId, run.botId), checkedOut),
        ),
      )
    for (const a of list) await refreshCard(ctx, a.id)
    if (ended)
      await snapshotPending(
        ctx,
        and(eq(artifacts.groupId, run.groupId), eq(artifacts.botId, run.botId)) as SQL,
      )
  }
}

/**
 * Artifacts a message points at: its `artifactRefs`, or the artifact card it quotes. They are its run's targets: an
 * upload of any other artifact by that run is kept as a candidate only (submitVersion `candidateOnly`).
 */
export async function referenced(tx: Read, meta: MessageMeta) {
  const ids = new Set((meta.artifactRefs ?? []).filter(isUuid))
  if (meta.quote?.kind === 'message' && isUuid(meta.quote.id)) {
    const [q] = await tx.select({ meta: messages.meta }).from(messages).where(eq(messages.id, meta.quote.id))
    const card = (q?.meta as MessageMeta | undefined)?.card
    if (card?.type === 'artifact') ids.add(card.artifactId)
  }
  return [...ids]
}

/** The artifacts a run's trigger message points at (none: the run may change any it checked out). */
export async function runTargets(ctx: Ctx, run: { triggerMessageId: string | null }) {
  if (!run.triggerMessageId) return []
  const [m] = await ctx.db
    .select({ meta: messages.meta })
    .from(messages)
    .where(eq(messages.id, run.triggerMessageId))
  return m ? referenced(ctx.db, m.meta as MessageMeta) : []
}

/** Artifacts a run can check out: not deleted, and not a hosted site (those live in their own directory). */
export const checkoutable = and(isNull(artifacts.archivedAt), isNull(artifacts.siteDir))

/**
 * RunStart.artifacts (§3.2): the ones the trigger points at or the bot asked for (artifact_checkout) always, then the bot's own (made for it or changed by
 * its runs), most recently updated first, up to RUN_ARTIFACTS_MAX; `exclude` is every artifact directory of the group.
 */
export async function runArtifacts(
  tx: Tx,
  groupId: string,
  botId: string,
  meta: MessageMeta,
  userId: string,
) {
  const [group] = await tx.select({ teamId: groups.teamId }).from(groups).where(eq(groups.id, groupId))
  const teamId = group?.teamId
  const crossKey = `${groupId}:${botId}`
  const wantedOwn = sql`${artifacts.checkoutBotIds} @> ${JSON.stringify([botId])}::jsonb`
  const wantedCross = sql`${artifacts.checkoutBotIds} @> ${JSON.stringify([crossKey])}::jsonb`
  const [askedOwn, askedCross] = await Promise.all([
    tx
      .update(artifacts)
      .set({ checkoutBotIds: sql`${artifacts.checkoutBotIds} - ${botId}::text` })
      .where(and(eq(artifacts.groupId, groupId), wantedOwn))
      .returning({ id: artifacts.id }),
    tx
      .update(artifacts)
      .set({ checkoutBotIds: sql`${artifacts.checkoutBotIds} - ${crossKey}::text` })
      .where(wantedCross)
      .returning({ id: artifacts.id }),
  ])
  const strong = await referenced(tx, meta)
  const foreground = meta.artifactForeground && !strong.length ? meta.artifactForeground : null
  const targets = [
    ...new Set([
      ...strong,
      ...askedOwn.map((r) => r.id),
      ...askedCross.map((r) => r.id),
      ...(foreground ? [foreground] : []),
    ]),
  ]
  const cols = { a: artifacts, head: artifactVersions }
  const base = () =>
    tx
      .select(cols)
      .from(artifacts)
      .leftJoin(artifactVersions, eq(artifactVersions.id, artifacts.headVersionId))
  const targetAccess = teamId
    ? or(and(eq(artifacts.groupId, groupId), readableBy(userId)), readableInTeam(userId, teamId))
    : and(eq(artifacts.groupId, groupId), readableBy(userId))
  const pastRunArtifacts = sql`${artifacts.id}::text in (
    select jsonb_array_elements_text(${runs.artifacts}) from ${runs} where ${runs.groupId} = ${groupId}
  )`
  const [first, all] = await Promise.all([
    targets.length
      ? base().where(and(inArray(artifacts.id, targets), checkoutable, targetAccess))
      : Promise.resolve([]),
    tx
      .select({ dir: artifacts.dir })
      .from(artifacts)
      .where(or(eq(artifacts.groupId, groupId), pastRunArtifacts)),
  ])
  const touched = sql`exists (select 1 from ${artifactVersions} v join ${runs} r on r.id = v.run_id
    where v.artifact_id = ${artifacts.id} and r.bot_id = ${botId})`
  const rest =
    first.length < RUN_ARTIFACTS_MAX
      ? await base()
          .where(
            and(
              eq(artifacts.groupId, groupId),
              checkoutable,
              readableBy(userId),
              first.length
                ? notInArray(
                    artifacts.id,
                    first.map((r) => r.a.id),
                  )
                : undefined,
              or(eq(artifacts.botId, botId), touched),
            ),
          )
          .orderBy(desc(artifacts.updatedAt))
          .limit(RUN_ARTIFACTS_MAX - first.length)
      : []
  const seenDirs = new Set<string>()
  const picked = [...first, ...rest]
    // Same-group artifacts take precedence on the rare chance of a directory collision.
    .sort(
      (x, y) =>
        Number(y.a.id === foreground) - Number(x.a.id === foreground) ||
        Number(y.a.groupId === groupId) - Number(x.a.groupId === groupId),
    )
    .filter(({ a }) => {
      if (seenDirs.has(a.dir)) return false
      seenDirs.add(a.dir)
      return true
    })
    .slice(0, RUN_ARTIFACTS_MAX)
  const pluginIds = [...new Set(picked.flatMap(({ a }) => (a.pluginId ? [a.pluginId] : [])))]
  const names = new Map(
    pluginIds.length
      ? (
          await tx
            .select({ id: plugins.id, name: plugins.name })
            .from(plugins)
            .where(inArray(plugins.id, pluginIds))
        ).map((p) => [p.id, p.name])
      : [],
  )
  const refs: DaemonArtifactRef[] = picked.map(({ a, head }) => ({
    id: a.id,
    dir: a.dir as DaemonArtifactRef['dir'],
    headVersionId: a.headVersionId,
    digest: head?.digest ?? null,
    plugin: (a.pluginId && names.get(a.pluginId)) || null,
    kind: a.kind,
  }))
  const pickedIds = picked.map(({ a }) => a.id)
  const editGrants = new Set(
    pickedIds.length
      ? (
          await tx
            .select({ artifactId: artifactMembers.artifactId })
            .from(artifactMembers)
            .where(
              and(
                inArray(artifactMembers.artifactId, pickedIds),
                eq(artifactMembers.userId, userId),
                eq(artifactMembers.role, 'edit'),
              ),
            )
        ).map((r) => r.artifactId)
      : [],
  )
  const readOnlyIds = picked
    .filter(
      ({ a }) => a.groupId !== groupId || (a.createdBy && a.createdBy !== userId && !editGrants.has(a.id)),
    )
    .map(({ a }) => a.id)
  const named = (ids: string[]) =>
    picked
      .filter(({ a }) => ids.includes(a.id))
      .map(({ a }) => {
        const label = a.groupId !== groupId && a.createdBy !== userId ? sanitizeForShare(a.title) : a.title
        return `「${label}」（${a.dir}/）`
      })
      .join('、')
  const focus = strong.length ? strong : foreground ? [foreground] : null
  const editableStrong = strong.filter((id) => !readOnlyIds.includes(id))
  const note = [
    named(editableStrong)
      ? `本轮只改产物${named(editableStrong)}；其余检出的产物只作参考，改了也不会成为当前版本（只存为候选）。`
      : foreground
        ? `用户正在工作台看着产物${named([foreground])}；消息没指明改哪个产物时，说的就是它。`
        : null,
    readOnlyIds.length
      ? `以下产物来自其他群或当前发起人只有查看权限，只作参考，请勿修改（改动不会保存）：${named(readOnlyIds)}`
      : null,
    issuesNote(
      (focus ? picked.filter(({ a }) => focus.includes(a.id)) : picked).filter(
        ({ a }) => !readOnlyIds.includes(a.id),
      ),
    ),
  ].filter(Boolean)
  const exclude = [...new Set([...all.map((r) => r.dir), ...picked.map(({ a }) => a.dir)])]
  return {
    refs,
    exclude: exclude as DaemonArtifactRef['dir'][],
    note: note.join('\n\n') || null,
  }
}

/** The design-rule findings of the checked-out heads, for the agent to fix first (agent-facing: not translated). */
function issuesNote(picked: { a: Artifact; head: Version | null }[]) {
  const lines: string[] = []
  for (const { a, head } of picked)
    for (const i of head?.issues ?? [])
      if (lines.length < ARTIFACT_CONTEXT_ISSUES_MAX)
        lines.push(`- ${a.dir}/${i.file ?? ''}（v${head?.n}）[${i.code}] ${i.message}`)
  return lines.length ? `以下产物的当前版本有规范问题，动手前先修复：\n${lines.join('\n')}` : null
}

/** PATCH /api/artifacts/:id — the card follows. */
export async function renameArtifact(ctx: Ctx, a: Artifact, title: string) {
  await ctx.db.update(artifacts).set({ title, updatedAt: ctx.now() }).where(eq(artifacts.id, a.id))
  await refreshCard(ctx, a.id)
  return (await findArtifact(ctx.db, a.id)) as Artifact
}

/**
 * POST /api/artifacts/:id/duplicate — a new artifact in the group whose v1 lists the head's files (same blobs, same
 * group store), in a new folder, with its own card.
 */
export async function duplicateArtifact(ctx: Ctx, a: Artifact, userId: string) {
  const head = await requireVersion(ctx.db, a, null)
  const [g] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, a.groupId))
  const visibility: ArtifactVisibility =
    g?.kind === 'dm' || g?.kind === 'task' || a.visibility === 'private' ? 'private' : 'group'
  const copy = await ctx.db.transaction(async (tx) => {
    const [made] = await tx
      .insert(artifacts)
      .values({
        groupId: a.groupId,
        pluginId: a.pluginId,
        pluginVersionId: a.pluginVersionId,
        kind: a.kind,
        editorVersion: a.editorVersion,
        designSystemId: a.designSystemId,
        title: t('{title}（副本）', { title: a.title }).slice(0, 80),
        dir: newArtifactDir(`${a.dir.slice('design/'.length, 'design/'.length + 50)}-copy`),
        botId: a.botId,
        visibility,
        createdBy: userId,
        favorites: a.favorites,
      })
      .returning()
    const [v1] = await tx
      .insert(artifactVersions)
      .values({
        artifactId: (made as Artifact).id,
        n: 1,
        parentVersionId: null,
        source: 'edit',
        runId: null,
        userId,
        submitKey: null,
        files: head.files,
        digest: head.digest,
        thumbnailHash: head.thumbnailHash,
        screenThumbs: head.screenThumbs,
        stale: false,
        issues: head.issues,
      })
      .returning()
    const [withHead] = await tx
      .update(artifacts)
      .set({ headVersionId: (v1 as Version).id })
      .where(eq(artifacts.id, (made as Artifact).id))
      .returning()
    return withHead as Artifact
  })
  const posted = await postEvent(
    ctx,
    copy.groupId,
    '产物「{title}」',
    { title: copy.title },
    { card: await cardOf(ctx.db, copy) },
  )
  const [withCard] = await ctx.db
    .update(artifacts)
    .set({ messageId: posted.id })
    .where(eq(artifacts.id, copy.id))
    .returning()
  return withCard as Artifact
}
