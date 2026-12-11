import type { ArtifactAccess, GONGGONG_TOOLS, WorkType } from '@gonggong/protocol'
import { and, eq, sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import { artifacts, artifactVersions, groups } from '../../db/schema.js'
import { isUuid } from '../../lib/ids.js'
import { readBlob } from '../artifacts/blobs.js'
import {
  type Artifact,
  artifactAccess,
  findArtifact,
  manifestOf,
  requireVersion,
} from '../artifacts/service.js'
import { listWorks } from '../artifacts/works.js'
import { findMember } from '../groups/service.js'
import { groupTitle, translateGroupTitle } from '../groups/title.js'
import { type Run, teamOf } from './layers.js'
import { refuse, type ToolOutput } from './service.js'

type Args<N extends 'artifact_list' | 'artifact_get' | 'artifact_checkout'> = z.infer<
  (typeof GONGGONG_TOOLS)[N]['input']
>

const LIST_MAX = 50
const WORK_URL = /\/works\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i
const BINARY_EXT =
  /\.(?:png|jpe?g|webp|gif|ico|bmp|pdf|zip|gz|tar|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|avif)$/i

const TYPE_LABEL: Record<WorkType, string> = {
  prototype: '产品原型',
  slides: '演示文稿',
  site: '托管站点',
  whiteboard: '白板',
  motion: '动效',
  other: '作品',
}

const time = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`
const sourceOf = (runGroupId: string, groupId: string, title: string) =>
  groupId === runGroupId ? '本群' : title ? `群「${title}」` : '个人作品'

function extractArtifactId(raw: string): string | null {
  const s = raw.trim()
  if (isUuid(s)) return s
  const m = WORK_URL.exec(s)
  return m?.[1] ?? null
}

function normalizePath(raw: string, dir: string) {
  let p = raw.trim().replace(/^\/+|^\.\//, '')
  if (p.startsWith(`${dir}/`)) p = p.slice(dir.length + 1)
  return p
}

const isBinary = (buf: Buffer, path: string) =>
  path.startsWith('_blob/') || BINARY_EXT.test(path) || buf.subarray(0, 8192).includes(0)

async function sourceLabelOf(ctx: Ctx, run: Run, a: Artifact) {
  if (a.groupId === run.groupId) return '本群'
  const [g] = await ctx.db
    .select({ title: groupTitle, kind: groups.kind })
    .from(groups)
    .where(eq(groups.id, a.groupId))
  if (!g || g.kind === 'works') return '个人作品'
  if (g.kind === 'dm' && !(await findMember(ctx, a.groupId, run.originUserId))) return '个人作品'
  return `群「${translateGroupTitle(g.title)}」`
}

async function resolveWork(
  ctx: Ctx,
  run: Run,
  raw: string,
  opts?: { checkoutableOnly?: boolean },
): Promise<{ a: Artifact; access: ArtifactAccess }> {
  const teamId = await teamOf(ctx, run)
  const key = raw.trim()
  const notFound = () =>
    refuse(
      opts?.checkoutableOnly
        ? `找不到可检出的产物「${key}」（本群及发起人有权限查看的作品中均无此产物）`
        : `找不到作品「${key}」或当前发起人无权查看（可用 artifact_list 查看有权限的作品）`,
    )
  const id = extractArtifactId(key)
  if (id) {
    const a = await findArtifact(ctx.db, id)
    if (!a || a.archivedAt) return notFound()
    const acc = await artifactAccess(ctx, a, run.originUserId)
    if (!acc || acc === 'private' || acc.teamId !== teamId) return notFound()
    if (opts?.checkoutableOnly && a.siteDir !== null)
      return refuse(`「${a.title}」是托管站点，不能检出到工作区；直接用 artifact_get 读取它的文件。`)
    return { a, access: acc.access }
  }
  const works = await listWorks(ctx, run.originUserId, teamId)
  const matched = works.filter((w) => w.title === key)
  const hits = opts?.checkoutableOnly ? matched.filter((w) => !w.site) : matched
  if (!hits.length) {
    if (opts?.checkoutableOnly && matched.some((w) => w.site))
      return refuse(`「${key}」是托管站点，不能检出到工作区；直接用 artifact_get 读取它的文件。`)
    return notFound()
  }
  if (hits.length > 1)
    return refuse(
      [
        `有 ${hits.length} 个作品叫「${key}」，请用 id 指定：`,
        ...hits.map((x) => `- ${x.id} · ${sourceOf(run.groupId, x.groupId, x.groupTitle)}`),
      ].join('\n'),
    )
  const [hit] = hits
  if (!hit) return notFound()
  const a = await findArtifact(ctx.db, hit.id)
  if (!a || a.archivedAt) return notFound()
  return { a, access: hit.access }
}

/** artifact_list: works the run's originator may view in this team (or this group alone). */
export async function artifactList(ctx: Ctx, run: Run, a: Args<'artifact_list'>): Promise<ToolOutput> {
  const teamId = await teamOf(ctx, run)
  let rows = await listWorks(ctx, run.originUserId, teamId)
  if (a.scope === 'group') rows = rows.filter((r) => r.groupId === run.groupId)
  const q = a.q?.trim().toLowerCase()
  if (q)
    rows = rows.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.groupTitle.toLowerCase().includes(q) ||
        (r.pluginTitle ?? '').toLowerCase().includes(q),
    )
  if (!rows.length)
    return {
      text: q
        ? `没有找到包含「${a.q?.trim()}」且发起人有权限查看的作品`
        : a.scope === 'group'
          ? '本群还没有发起人有权限查看的作品'
          : '本团队还没有发起人有权限查看的作品',
      groups: [],
    }
  const shown = rows.slice(0, LIST_MAX)
  const lines = shown.map((r) => {
    const kind = r.pluginTitle ?? TYPE_LABEL[r.type] ?? r.type
    const where = sourceOf(run.groupId, r.groupId, r.groupTitle)
    const perm = r.access === 'edit' ? '可编辑' : '只读'
    return `- 「${r.title}」· ${kind} · ${where} · ${perm} · 更新于 ${time(r.updatedAt)} · id ${r.id}`
  })
  return {
    text: [
      `可查看的作品（${rows.length} 个${rows.length > LIST_MAX ? `，显示前 ${LIST_MAX} 个` : ''}）：`,
      ...lines,
      '用 artifact_get 读取详情和文件内容（支持 id、/works/<id> 链接或标题）；需要检出到工作区编辑时用 artifact_checkout。',
    ].join('\n'),
    groups: [],
  }
}

/** artifact_get: read a readable work's overview (screens, file list) or any file's content directly in this turn. */
export async function artifactGet(ctx: Ctx, run: Run, a: Args<'artifact_get'>): Promise<ToolOutput> {
  const { a: hit, access } = await resolveWork(ctx, run, a.artifact)
  const version =
    a.version !== undefined
      ? ((
          await ctx.db
            .select()
            .from(artifactVersions)
            .where(and(eq(artifactVersions.artifactId, hit.id), eq(artifactVersions.n, a.version)))
        )[0] ?? refuse(`作品「${hit.title}」没有 v${a.version}`))
      : hit.headVersionId
        ? await requireVersion(ctx.db, hit, hit.headVersionId)
        : null

  if (a.path !== undefined) {
    if (!version) return refuse(`作品「${hit.title}」还没有版本`)
    const rel = normalizePath(a.path, hit.dir)
    const file = version.files.find((f) => f.path === rel)
    if (!file)
      return refuse(`作品「${hit.title}」（v${version.n}）没有文件「${rel}」，去掉 path 参数可查看文件列表`)
    const buf = await readBlob(hit.groupId, file.hash)
    if (isBinary(buf, file.path))
      return {
        text: `=== ${file.path} ===\n（二进制文件，${buf.length} 字节，无法以文本读取）`,
        groups: [hit.groupId],
      }
    const content = buf.toString('utf8')
    if (a.offset !== undefined || a.limit !== undefined) {
      const lines = content.split('\n')
      const start = Math.min(a.offset ?? 0, lines.length)
      const end = a.limit !== undefined ? Math.min(start + a.limit, lines.length) : lines.length
      const more = end < lines.length ? `\n…还有 ${lines.length - end} 行，可用 offset=${end} 继续读取` : ''
      return {
        text: `=== ${file.path}（v${version.n}，第 ${start + 1}–${end} 行 / 共 ${lines.length} 行）===\n${lines.slice(start, end).join('\n')}${more}`,
        groups: [hit.groupId],
      }
    }
    return {
      text: `=== ${file.path}（v${version.n}，${file.size} 字节）===\n${content}`,
      groups: [hit.groupId],
    }
  }

  const [m, where] = await Promise.all([manifestOf(hit, version ?? undefined), sourceLabelOf(ctx, run, hit)])
  const crossGroup = hit.groupId !== run.groupId
  const perm = !crossGroup && access === 'edit' ? '发起人可编辑' : '发起人仅查看（只读）'
  return {
    text: [
      `作品「${hit.title}」（id ${hit.id}）· ${hit.kind}${hit.siteDir !== null ? '（托管站点）' : ''} · ${where} · ${perm}`,
      `目录：${hit.dir}/ · ${version ? `当前版本 v${version.n}` : '还没有版本'}`,
      ...(m?.screens.length
        ? [`屏幕：${m.screens.map((s) => `${s.id}（${s.title}）→ ${s.file}`).join('、')}`]
        : []),
      ...(version
        ? [
            `文件（${version.files.length} 个）：`,
            ...version.files.map((f) => `- ${f.path} · ${f.size} 字节`),
            '用 artifact_get 传 path 读取任意文件内容。',
          ]
        : []),
    ].join('\n'),
    groups: [hit.groupId],
  }
}

/**
 * artifact_checkout: the daemon checks artifacts out only when a run starts, so this one is queued for the bot's next
 * run (RunStart.artifacts takes it first, see runArtifacts). Cross-group works are queued per group:bot as read-only.
 */
export async function artifactCheckout(
  ctx: Ctx,
  run: Run,
  a: Args<'artifact_checkout'>,
): Promise<ToolOutput> {
  const { a: hit, access } = await resolveWork(ctx, run, a.artifact, { checkoutableOnly: true })
  const crossGroup = hit.groupId !== run.groupId
  const head = hit.headVersionId ? await requireVersion(ctx.db, hit, hit.headVersionId) : null
  const m = await manifestOf(hit, head ?? undefined)
  const viewOnly = crossGroup || access !== 'edit'
  const about = [
    `产物「${hit.title}」（id ${hit.id}），目录 ${hit.dir}/，${head ? `当前版本 v${head.n}` : '还没有版本'}。`,
    ...(m ? [`屏幕：${m.screens.map((s) => `${s.id}（${s.title}）`).join('、')}`] : []),
    ...(crossGroup
      ? ['该产物来自其他群/作品空间，检出后只作参考，请勿修改该目录（直接读取内容也可用 artifact_get）。']
      : viewOnly
        ? ['当前发起人对该产物只有查看权限，检出后只作参考，请勿修改该目录。']
        : []),
  ]
  if (run.artifacts.includes(hit.id))
    return {
      text: [
        ...about,
        viewOnly ? '本轮已经检出，只读取该目录内容作参考。' : '本轮已经检出，直接在该目录里读写。',
      ].join('\n'),
      groups: [hit.groupId],
    }
  const queueKey = crossGroup ? `${run.groupId}:${run.botId}` : run.botId
  await ctx.db
    .update(artifacts)
    .set({
      checkoutBotIds: sql`case when ${artifacts.checkoutBotIds} @> ${JSON.stringify([queueKey])}::jsonb
        then ${artifacts.checkoutBotIds} else ${artifacts.checkoutBotIds} || ${JSON.stringify([queueKey])}::jsonb end`,
    })
    .where(eq(artifacts.id, hit.id))
  return {
    text: [
      ...about,
      '已登记：下一轮开跑前会检出到该目录，本轮之内目录不会出现，也不要自己新建同名目录。需要马上处理就在回复里说明，请群成员再 @ 你一次。',
    ].join('\n'),
    groups: [hit.groupId],
  }
}
