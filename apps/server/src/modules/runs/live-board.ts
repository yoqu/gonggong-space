import {
  LIVE_BOARD_RECENT_MAX,
  LIVE_BOARD_RECENT_MIN,
  LIVE_RUN_STATUSES,
  type LiveBoardDto,
} from '@gonggong/protocol'
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { groupMembers, groups, messages, runs, statusIn } from '../../db/schema.js'
import type { MessageMeta } from '../messages/service.js'
import { botStatesOf } from '../workspaces/state.js'
import { cardColumns, runDtoLoader } from './dto.js'
import { liveContext } from './streams.js'

/** The 工厂 view's starting point over `teamId`'s live groups `userId` is a member of (the runs they may open). */
export async function liveBoard(ctx: Ctx, userId: string, teamId: string): Promise<LiveBoardDto> {
  const mine = await ctx.db
    .select({ id: groups.id })
    .from(groups)
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .where(and(eq(groups.teamId, teamId), isNull(groups.archivedAt)))
  const gids = mine.map((g) => g.id)
  if (!gids.length) return { runs: [], threads: {}, botStates: {}, liveContexts: {} }

  const select = () => ctx.db.select(cardColumns).from(runs)
  // Each served by its own index: runs_group_live, runs_waiting, runs_group_bot_ended.
  const [live, waiting, recent] = await Promise.all([
    select()
      .where(and(inArray(runs.groupId, gids), statusIn(runs.status, LIVE_RUN_STATUSES)))
      .orderBy(runs.queuedAt),
    select()
      .where(and(eq(runs.status, 'offline_wait'), inArray(runs.groupId, gids)))
      .orderBy(runs.queuedAt),
    select()
      .where(
        and(
          inArray(runs.groupId, gids),
          gte(runs.endedAt, new Date(ctx.now().getTime() - LIVE_BOARD_RECENT_MIN * 60_000)),
        ),
      )
      .orderBy(desc(runs.endedAt))
      .limit(LIVE_BOARD_RECENT_MAX),
  ])
  const rows = [...live, ...waiting, ...recent]
  const roots = [...new Set(rows.flatMap((r) => (r.threadRootId ? [r.threadRootId] : [])))]
  const [toDto, rootRows, states] = await Promise.all([
    runDtoLoader(ctx, rows),
    roots.length
      ? ctx.db
          .select({ id: messages.id, groupId: messages.groupId, body: messages.body, meta: messages.meta })
          .from(messages)
          .where(inArray(messages.id, roots))
      : [],
    botStatesOf(ctx, [...new Set(rows.map((r) => r.groupId))]),
  ])
  const liveContexts: LiveBoardDto['liveContexts'] = {}
  for (const r of rows) {
    const c = liveContext(r.id)?.context
    if (c) liveContexts[r.id] = c
  }
  return {
    runs: rows.map(toDto),
    threads: Object.fromEntries(
      rootRows.map((m) => [
        m.id,
        {
          groupId: m.groupId,
          title: (m.meta as MessageMeta).threadTitle ?? m.body.split('\n')[0]?.trim() ?? '',
        },
      ]),
    ),
    botStates: Object.fromEntries(states),
    liveContexts,
  }
}
