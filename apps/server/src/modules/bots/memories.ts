import {
  type BotMemoriesDto,
  type BotMemoryDetailDto,
  type BotMemoryDto,
  type BotMemoryVersionDto,
  CreateBotMemoryReq,
  KNOWLEDGE_MAX_ENTRIES,
  type KnowledgeAuthor,
  RollbackBotMemoryReq,
  UpdateBotMemoryReq,
} from '@gonggong/protocol'
import { and, count, desc, eq, gt, ilike, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/client.js'
import { botMemories, botMemoryVersions, bots, users } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { likePattern } from '../../lib/text.js'
import { requireUser } from '../auth/session.js'
import { estimateTokens } from '../runs/context-budget.js'
import { requireTeam } from '../teams/service.js'
import { publishBot } from './dto.js'
import { assertCanManage, canManage, loadBot } from './routes.js'

type Tx = Pick<Db, 'select'>
type MemoryRow = typeof botMemories.$inferSelect
type Content = Pick<MemoryRow, 'title' | 'body' | 'tags'>
type Entry = Pick<
  MemoryRow,
  | 'id'
  | 'title'
  | 'body'
  | 'tags'
  | 'pinned'
  | 'version'
  | 'createdAt'
  | 'updatedAt'
  | 'archivedAt'
  | 'updatedByBotId'
>

const EXCERPT_MAX = 200
const PINNED_TOKENS = 4000
const INDEX_TOKENS = 2000
const live = isNull(botMemories.archivedAt)

const matching = (q: string) => {
  const p = likePattern(q)
  return or(
    ilike(botMemories.title, p),
    ilike(botMemories.body, p),
    sql`${botMemories.tags}::text ilike ${p}`,
  )
}

function loadMemories(ctx: Ctx, where?: SQL) {
  return ctx.db
    .select({ e: botMemories, user: users.name, bot: bots.name })
    .from(botMemories)
    .leftJoin(users, eq(users.id, botMemories.updatedByUserId))
    .leftJoin(bots, eq(bots.id, botMemories.updatedByBotId))
    .where(and(live, where))
    .orderBy(desc(botMemories.pinned), desc(botMemories.updatedAt))
}
type Loaded = Awaited<ReturnType<typeof loadMemories>>[number]

const author = (
  userId: string | null,
  botId: string | null,
  user: string | null,
  bot: string | null,
): KnowledgeAuthor | null =>
  userId
    ? { kind: 'user', id: userId, name: user ?? '' }
    : botId
      ? { kind: 'bot', id: botId, name: bot ?? '' }
      : null

const excerpt = (body: string) => body.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_MAX)

const baseDto = ({ e, user, bot }: Loaded) => ({
  id: e.id,
  title: e.title,
  tags: e.tags,
  pinned: e.pinned,
  version: e.version,
  updatedBy: author(e.updatedByUserId, e.updatedByBotId, user, bot),
  updatedAt: e.updatedAt.toISOString(),
})

const memoryDto = (l: Loaded): BotMemoryDto => ({ ...baseDto(l), excerpt: excerpt(l.e.body) })
const memoryDetailDto = (l: Loaded): BotMemoryDetailDto => ({ ...baseDto(l), body: l.e.body })

async function requireMemory(ctx: Ctx, botId: string, memoryId: string) {
  const [row] = isUuid(memoryId)
    ? await loadMemories(ctx, and(eq(botMemories.id, memoryId), eq(botMemories.botId, botId)))
    : []
  return row ?? fail('not_found', '记忆条目不存在')
}

const sameContent = (a: Content, b: Content) =>
  a.title === b.title && a.body === b.body && JSON.stringify(a.tags) === JSON.stringify(b.tags)

async function writeMemory(
  ctx: Ctx,
  e: MemoryRow,
  baseVersion: number,
  next: Content,
  pinned: boolean,
  action: 'update' | 'rollback',
  userId: string,
) {
  const conflict = () => fail('conflict', '条目已被他人修改，请刷新后再改')
  const changed = !sameContent(next, e)
  if (!changed) {
    if (pinned === e.pinned) return e
    const [row] = await ctx.db
      .update(botMemories)
      .set({ pinned })
      .where(and(eq(botMemories.id, e.id), live))
      .returning()
    return row ?? fail('not_found', '记忆条目不存在')
  }
  if (baseVersion !== e.version) conflict()
  const now = ctx.now()
  const version = e.version + 1
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(botMemories)
      .set({
        ...next,
        pinned,
        version,
        updatedByUserId: userId,
        updatedByBotId: null,
        updatedAt: now,
      })
      .where(and(eq(botMemories.id, e.id), eq(botMemories.version, baseVersion), live))
      .returning()
    if (!row) return conflict()
    await tx.insert(botMemoryVersions).values({
      entryId: row.id,
      version,
      ...next,
      action,
      byUserId: userId,
      byBotId: null,
      createdAt: now,
    })
    return row
  })
}

// ── Prompt context injection (agent-facing: not translated) ─────────────────
const tagsOf = (e: Entry) => (e.tags.length ? ` · 标签：${e.tags.join('、')}` : '')
const indexLine = (e: Entry) => `${e.title}（id ${e.id}${e.pinned ? ' · 置顶' : ''}${tagsOf(e)}）`

function pinnedBlocks(pinned: Entry[]) {
  const blocks: string[] = []
  let room = PINNED_TOKENS
  let i = 0
  for (; i < pinned.length && room > 0; i++) {
    const e = pinned[i] as Entry
    const head = `## ${e.title}（id ${e.id} · v${e.version} · 置顶${tagsOf(e)}）`
    const cost = estimateTokens(`${head}\n${e.body}`)
    if (cost <= room) {
      blocks.push(`${head}\n${e.body}`)
      room -= cost
      continue
    }
    const note = '…（已截断）'
    let left = room - estimateTokens(`${head}\n${note}`)
    let body = ''
    for (const c of e.body) {
      left -= estimateTokens(c)
      if (left < 0) break
      body += c
    }
    blocks.push(`${head}\n${body}${note}`)
    room = 0
  }
  return { blocks, rest: pinned.slice(i) }
}

function indexLines(entries: Entry[]) {
  const lines: string[] = []
  let room = INDEX_TOKENS
  for (const e of entries) {
    const line = `- ${indexLine(e)}`
    room -= estimateTokens(line)
    if (room < 0) {
      lines.push(`- …另有 ${entries.length - lines.length} 条记忆`)
      break
    }
    lines.push(line)
  }
  return lines
}

function fullBlock(liveEntries: Entry[]) {
  const { blocks, rest } = pinnedBlocks(liveEntries.filter((e) => e.pinned))
  const others = indexLines([...rest, ...liveEntries.filter((e) => !e.pinned)])
  const sections = [
    ...(blocks.length ? [blocks.join('\n\n')] : []),
    ...(others.length ? [['其他记忆条目：', ...others].join('\n')] : []),
  ]
  return `Bot 长期记忆（随 Bot 跨群生效，共 ${liveEntries.length} 条）：\n${sections.join('\n\n')}`
}

function changesBlock(rows: Entry[], since: Date, botId: string) {
  const changed = rows.filter((e) => !e.archivedAt && e.updatedAt > since && e.updatedByBotId !== botId)
  const deleted = rows.filter((e) => e.archivedAt && e.createdAt <= since)
  if (!changed.length && !deleted.length) return null
  const { blocks, rest } = pinnedBlocks(changed.filter((e) => e.pinned))
  const titled = [...rest, ...changed.filter((e) => !e.pinned)]
  const lines = [
    ...titled.map((e) => `- ${e.createdAt > since ? '新增' : '更新'}：${indexLine(e)}`),
    ...deleted.map((e) => `- 已删除：${e.title}`),
  ]
  const sections = [
    ...(blocks.length ? [blocks.join('\n\n')] : []),
    ...(lines.length ? [lines.join('\n')] : []),
  ]
  return `Bot 长期记忆自你上次读取后有变化：\n${sections.join('\n\n')}`
}

/**
 * Bot-level memory context for a run.start: `full` (null when empty) opens a session; `changes` tells a resumed
 * session that got it at `since` what changed since then (null when nothing did).
 */
export async function botMemoryContext(tx: Tx, botId: string, since: Date | null) {
  const rows: Entry[] = await tx
    .select({
      id: botMemories.id,
      title: botMemories.title,
      body: botMemories.body,
      tags: botMemories.tags,
      pinned: botMemories.pinned,
      version: botMemories.version,
      createdAt: botMemories.createdAt,
      updatedAt: botMemories.updatedAt,
      archivedAt: botMemories.archivedAt,
      updatedByBotId: botMemories.updatedByBotId,
    })
    .from(botMemories)
    .where(
      and(
        eq(botMemories.botId, botId),
        since
          ? or(isNull(botMemories.archivedAt), gt(botMemories.archivedAt, since))
          : isNull(botMemories.archivedAt),
      ),
    )
    .orderBy(desc(botMemories.pinned), desc(botMemories.updatedAt))
  const liveEntries = rows.filter((e) => !e.archivedAt)
  return {
    full: liveEntries.length ? fullBlock(liveEntries) : null,
    changes: since ? changesBlock(rows, since, botId) : null,
  }
}

type BotParams = { Params: { id: string } }
type MemoryParams = { Params: { id: string; memoryId: string } }

/** Bot-level memories: team members read; bot owner and sysadmin manage. */
export function botMemoryRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.get<BotParams & { Querystring: { q?: string } }>(
      '/api/bots/:id/memories',
      async (req): Promise<BotMemoriesDto> => {
        const me = await requireUser(ctx, req)
        const bot = await loadBot(ctx, req.params.id)
        await requireTeam(ctx, me.id, bot.teamId)
        const q = req.query.q?.trim()
        const rows = await loadMemories(ctx, and(eq(botMemories.botId, bot.id), q ? matching(q) : undefined))
        return { entries: rows.map(memoryDto), canManage: canManage(me, bot) }
      },
    )

    app.post<BotParams>('/api/bots/:id/memories', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(me, bot)
      const body = CreateBotMemoryReq.parse(req.body)
      const [n] = await ctx.db
        .select({ n: count() })
        .from(botMemories)
        .where(and(live, eq(botMemories.botId, bot.id)))
      if ((n?.n ?? 0) >= KNOWLEDGE_MAX_ENTRIES)
        fail('invalid', '每个 Bot 最多 {n} 条记忆条目', { n: KNOWLEDGE_MAX_ENTRIES })
      const now = ctx.now()
      const content = { title: body.title, body: body.body, tags: body.tags }
      const e = await ctx.db.transaction(async (tx) => {
        const [row] = (await tx
          .insert(botMemories)
          .values({
            botId: bot.id,
            ...content,
            pinned: body.pinned ?? false,
            updatedByUserId: me.id,
            updatedByBotId: null,
            createdAt: now,
            updatedAt: now,
          })
          .returning()) as [MemoryRow]
        await tx.insert(botMemoryVersions).values({
          entryId: row.id,
          version: 1,
          ...content,
          action: 'create',
          byUserId: me.id,
          byBotId: null,
          createdAt: now,
        })
        return row
      })
      await publishBot(ctx, bot.id)
      return reply.status(201).send(memoryDetailDto(await requireMemory(ctx, bot.id, e.id)))
    })

    app.get<MemoryParams>('/api/bots/:id/memories/:memoryId', async (req): Promise<BotMemoryDetailDto> => {
      const me = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      await requireTeam(ctx, me.id, bot.teamId)
      return memoryDetailDto(await requireMemory(ctx, bot.id, req.params.memoryId))
    })

    app.patch<MemoryParams>('/api/bots/:id/memories/:memoryId', async (req): Promise<BotMemoryDetailDto> => {
      const me = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(me, bot)
      const { e } = await requireMemory(ctx, bot.id, req.params.memoryId)
      const body = UpdateBotMemoryReq.parse(req.body)
      const next = {
        title: body.title ?? e.title,
        body: body.body ?? e.body,
        tags: body.tags ?? e.tags,
      }
      await writeMemory(ctx, e, body.baseVersion, next, body.pinned ?? e.pinned, 'update', me.id)
      return memoryDetailDto(await requireMemory(ctx, bot.id, e.id))
    })

    app.delete<MemoryParams>('/api/bots/:id/memories/:memoryId', async (req, reply) => {
      const me = await requireUser(ctx, req)
      const bot = await loadBot(ctx, req.params.id)
      assertCanManage(me, bot)
      const { e } = await requireMemory(ctx, bot.id, req.params.memoryId)
      await ctx.db
        .update(botMemories)
        .set({ archivedAt: ctx.now(), updatedByUserId: me.id, updatedByBotId: null })
        .where(and(eq(botMemories.id, e.id), live))
      await publishBot(ctx, bot.id)
      return reply.status(204).send()
    })

    app.get<MemoryParams>(
      '/api/bots/:id/memories/:memoryId/versions',
      async (req): Promise<BotMemoryVersionDto[]> => {
        const me = await requireUser(ctx, req)
        const bot = await loadBot(ctx, req.params.id)
        await requireTeam(ctx, me.id, bot.teamId)
        const { e } = await requireMemory(ctx, bot.id, req.params.memoryId)
        const rows = await ctx.db
          .select({ v: botMemoryVersions, user: users.name, bot: bots.name })
          .from(botMemoryVersions)
          .leftJoin(users, eq(users.id, botMemoryVersions.byUserId))
          .leftJoin(bots, eq(bots.id, botMemoryVersions.byBotId))
          .where(eq(botMemoryVersions.entryId, e.id))
          .orderBy(desc(botMemoryVersions.version))
        return rows.map(({ v, user, bot: botName }) => ({
          version: v.version,
          title: v.title,
          body: v.body,
          tags: v.tags,
          action: v.action as BotMemoryVersionDto['action'],
          by: author(v.byUserId, v.byBotId, user, botName),
          at: v.createdAt.toISOString(),
          current: v.version === e.version,
        }))
      },
    )

    app.post<MemoryParams>(
      '/api/bots/:id/memories/:memoryId/rollback',
      async (req): Promise<BotMemoryDetailDto> => {
        const me = await requireUser(ctx, req)
        const bot = await loadBot(ctx, req.params.id)
        assertCanManage(me, bot)
        const { e } = await requireMemory(ctx, bot.id, req.params.memoryId)
        const { version } = RollbackBotMemoryReq.parse(req.body)
        const [target] = await ctx.db
          .select()
          .from(botMemoryVersions)
          .where(and(eq(botMemoryVersions.entryId, e.id), eq(botMemoryVersions.version, version)))
        if (!target) return fail('not_found', '历史版本不存在')
        await writeMemory(
          ctx,
          e,
          e.version,
          { title: target.title, body: target.body, tags: target.tags },
          e.pinned,
          'rollback',
          me.id,
        )
        return memoryDetailDto(await requireMemory(ctx, bot.id, e.id))
      },
    )
  }
}
