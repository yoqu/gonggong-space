import { type GroupKind, SearchQuery, type SearchResultDto, type SearchScope } from '@gonggong/protocol'
import { and, desc, eq, ilike, inArray, isNotNull, isNull } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { bots, groupMembers, groupRepos, groups, messages, runs, users } from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { open } from '../../lib/seal.js'
import { likePattern, patchPaths, snippet, summarizeBlocks } from '../../lib/text.js'
import { requireUser } from '../auth/session.js'
import { pick } from '../candidates/match.js'
import type { Mirrors } from '../candidates/mirror.js'
import { groupTitle, translateGroupTitle } from '../groups/title.js'
import { notHiddenBy } from '../messages/recall.js'
import { type MessageMeta, userAuthorName } from '../messages/service.js'
import { runMatches } from '../runs/search-text.js'
import { currentTeam } from '../teams/service.js'

const LIMIT = 20
/** Recent patches scanned for file paths (decrypted in memory; they are sealed at rest). */
const PATCH_SCAN = 100
/** Runs whose changed paths are kept in memory. */
const PATHS_CACHED = 5000
/** A user's newest runs searched before the search text index (see searchRuns). */
const RECENT_RUNS = 1000

export function searchRoutes(ctx: Ctx, mirrors: Mirrors) {
  // A run's patch is fixed once it ended: its sealed patch is read and opened for paths once, not on every search.
  const paths = new Map<string, string[]>()
  const keepPaths = (runId: string, patch: string) => {
    const hit = patchPaths(open(patch))
    if (paths.size >= PATHS_CACHED) paths.delete(paths.keys().next().value as string)
    paths.set(runId, hit)
    return hit
  }

  const scopeFilter = (scope: SearchScope) =>
    scope === 'personal'
      ? eq(groups.kind, 'task')
      : inArray(groups.kind, scope === 'all' ? ['group', 'dm', 'task'] : ['group', 'dm'])

  const myGroups = (userId: string, teamId: string, scope: SearchScope) =>
    ctx.db
      .select({ id: groupMembers.groupId })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(
        and(
          eq(groupMembers.userId, userId),
          eq(groups.teamId, teamId),
          isNull(groups.archivedAt),
          scopeFilter(scope),
        ),
      )

  async function searchMessages(
    userId: string,
    teamId: string,
    q: string,
    scope: SearchScope,
  ): Promise<SearchResultDto[]> {
    const rows = await ctx.db
      .select({
        m: messages,
        author: userAuthorName,
        bot: bots.name,
        group: groupTitle,
        groupKind: groups.kind,
      })
      .from(messages)
      .innerJoin(groups, eq(groups.id, messages.groupId))
      .leftJoin(users, eq(users.id, messages.authorUserId))
      .leftJoin(bots, eq(bots.id, messages.authorBotId))
      .where(
        and(
          inArray(messages.groupId, myGroups(userId, teamId, scope)),
          inArray(messages.kind, ['user', 'bot']),
          ilike(messages.body, likePattern(q)),
          notHiddenBy(ctx, userId),
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(LIMIT)
    return rows.map(({ m, author, bot, group, groupKind }) => ({
      kind: 'msg',
      title: snippet(summarizeBlocks(m.body, (m.meta as MessageMeta).htmlRenders), q),
      sub: `${bot ? t('{bot} 最终回复', { bot }) : (author ?? '')} · ${translateGroupTitle(group)}`,
      groupId: m.groupId,
      groupKind: groupKind as GroupKind,
      messageId: m.id,
      ...(m.threadRootId && { threadRootId: m.threadRootId }),
      runId: m.runId,
      at: m.createdAt.toISOString(),
    }))
  }

  /** Files changed by recent turns (from their patch headers), then base-branch files from the group mirrors. */
  async function searchFiles(
    userId: string,
    teamId: string,
    q: string,
    scope: SearchScope,
  ): Promise<SearchResultDto[]> {
    const out = new Map<string, SearchResultDto>()
    const add = (r: SearchResultDto) => {
      const key = `${r.groupId}\n${r.title}`
      if (!out.has(key)) out.set(key, r)
    }
    const changed = await ctx.db
      .select({
        id: runs.id,
        groupId: runs.groupId,
        groupKind: groups.kind,
        queuedAt: runs.queuedAt,
        bot: bots.name,
        group: groupTitle,
      })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .innerJoin(groups, eq(groups.id, runs.groupId))
      .where(and(inArray(runs.groupId, myGroups(userId, teamId, scope)), isNotNull(runs.patch)))
      .orderBy(desc(runs.queuedAt))
      .limit(PATCH_SCAN)
    const unread = changed.filter((r) => !paths.has(r.id)).map((r) => r.id)
    const read = new Map(
      unread.length
        ? (
            await ctx.db.select({ id: runs.id, patch: runs.patch }).from(runs).where(inArray(runs.id, unread))
          ).map((r) => [r.id, keepPaths(r.id, r.patch ?? '')])
        : [],
    )
    const needle = q.toLowerCase()
    for (const r of changed)
      for (const path of read.get(r.id) ?? paths.get(r.id) ?? [])
        if (path.toLowerCase().includes(needle))
          add({
            kind: 'file',
            title: path,
            sub: t('{bot} 工作区 · {group}', { bot: r.bot, group: translateGroupTitle(r.group) }),
            groupId: r.groupId,
            groupKind: r.groupKind as GroupKind,
            messageId: null,
            runId: r.id,
            at: r.queuedAt.toISOString(),
          })

    const repos = await ctx.db
      .select({
        id: groupRepos.id,
        url: groupRepos.url,
        branch: groupRepos.baseBranch,
        groupId: groupRepos.groupId,
        groupKind: groups.kind,
        group: groupTitle,
      })
      .from(groupRepos)
      .innerJoin(groups, eq(groups.id, groupRepos.groupId))
      .where(inArray(groupRepos.groupId, myGroups(userId, teamId, scope)))
    for (const repo of repos)
      for (const e of pick(
        mirrors.peek(repo).filter((f) => !f.dir && f.path.toLowerCase().includes(needle)),
        q,
        LIMIT,
      ))
        add({
          kind: 'file',
          title: e.path,
          sub: t('{branch} 镜像 · {group}', { branch: repo.branch, group: translateGroupTitle(repo.group) }),
          groupId: repo.groupId,
          groupKind: repo.groupKind as GroupKind,
          messageId: null,
          runId: null,
          at: null,
        })
    return [...out.values()].slice(0, LIMIT)
  }

  /** Runs by their card (bot, step, summary, reply); the process (tool titles and steps; its free text is sealed)
   * only while it is retained (plan D9). */
  async function searchRuns(
    userId: string,
    teamId: string,
    q: string,
    scope: SearchScope,
  ): Promise<SearchResultDto[]> {
    const trigger = alias(messages, 'trigger')
    const mine = inArray(runs.groupId, myGroups(userId, teamId, scope))
    const match = await runMatches(ctx.db, likePattern(q))
    // Named like the table, so the same columns and conditions read it.
    const newest = ctx.db
      .select()
      .from(runs)
      .where(mine)
      .orderBy(desc(runs.queuedAt))
      .limit(RECENT_RUNS)
      .as('runs')
    const page = (from: typeof runs | typeof newest) =>
      ctx.db
        .select({
          r: {
            id: runs.id,
            groupId: runs.groupId,
            step: runs.step,
            filesChanged: runs.filesChanged,
            purgedAt: runs.purgedAt,
            queuedAt: runs.queuedAt,
          },
          bot: bots.name,
          group: groupTitle,
          groupKind: groups.kind,
          task: trigger.body,
        })
        .from(from)
        .innerJoin(bots, eq(bots.id, runs.botId))
        .innerJoin(groups, eq(groups.id, runs.groupId))
        .innerJoin(trigger, eq(trigger.id, runs.triggerMessageId))
        .where(and(mine, match))
        .orderBy(desc(runs.queuedAt))
        .limit(LIMIT)
    // Statistics skip wide values, so the planner may take a term common in long search texts for a rare one and
    // recheck every run it is in. A page the newest runs fill comes from them alone; only rarer terms go to the index.
    let rows = await page(newest)
    if (rows.length < LIMIT) rows = await page(runs)
    return rows.map(({ r, bot, group, groupKind, task }) => ({
      kind: 'run',
      title: `${bot} · ${snippet(task.replaceAll(`@${bot}`, ''), '')}`,
      sub: [
        translateGroupTitle(group),
        r.step || null,
        r.filesChanged ? t('改动 {n} 文件', { n: r.filesChanged }) : null,
        r.purgedAt ? t('运行过程已过期，仅保留卡片摘要') : null,
      ]
        .filter(Boolean)
        .join(' · '),
      groupId: r.groupId,
      groupKind: groupKind as GroupKind,
      messageId: null,
      runId: r.id,
      at: r.queuedAt.toISOString(),
      purged: !!r.purgedAt,
    }))
  }

  const SEARCH = { msg: searchMessages, file: searchFiles, run: searchRuns }

  return async (app: FastifyInstance) => {
    app.get('/api/search', async (req): Promise<SearchResultDto[]> => {
      const user = await requireUser(ctx, req)
      const { q, tab, scope } = SearchQuery.parse(req.query)
      const teamId = await currentTeam(ctx, req, user.id)
      return q.trim() ? SEARCH[tab](user.id, teamId, q.trim(), scope) : []
    })
  }
}
