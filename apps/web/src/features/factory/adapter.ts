import {
  type BotDto,
  type ContextUsage,
  type GroupDto,
  LIVE_RUN_STATUSES,
  type LiveBoardDto,
  liveRunOf,
  type RunDto,
  type RunStatus,
} from '@gonggong/protocol'
import type { FigurineKey } from './engine/glbLoader'
import {
  type Attention,
  type FactoryFigure,
  type FactoryIdleBot,
  type FactoryModel,
  type FactoryStation,
  type FactoryWorkshop,
  type FigureStatus,
  figureAttention,
} from './model'

export type FactoryInput = Pick<LiveBoardDto, 'runs' | 'threads' | 'botStates' | 'liveContexts'> & {
  groups: GroupDto[]
  bots: BotDto[]
}

export const LOUNGE_SEATS = 12

const ATTENTION_RANK: Record<Attention, number> = { error: 3, approval: 2, question: 1 }
const rank = (a: Attention | null) => (a ? ATTENTION_RANK[a] : 0)

/** A full run, or a group's `liveRuns` entry: only id, bot, status and needsMe. */
type RunLike = Pick<RunDto, 'id' | 'botId' | 'status'> &
  Partial<Omit<RunDto, 'id' | 'botId' | 'status'>> & { needsMe?: boolean }

function needsMe(run: RunLike, me: string, ownerId: string) {
  if (run.needsMe !== undefined) return run.needsMe
  const { approvals = [], questions = [], originUserId = '' } = run
  return liveRunOf({ ...run, approvals, questions, originUserId }, me, ownerId).needsMe
}

function statusOf(run: RunLike): FigureStatus | null {
  if (!LIVE_RUN_STATUSES.includes(run.status) && run.status !== 'offline_wait') return null
  if (run.errorKind === 'auth') return 'auth'
  const byStatus: Partial<Record<RunStatus, FigureStatus>> = {
    awaiting_approval: 'approval',
    awaiting_answer: 'question',
    queued: 'queued',
    offline_wait: 'offline_wait',
  }
  return byStatus[run.status] ?? ((run.delegation?.subagentsRunning ?? 0) > 0 ? 'subagents' : 'working')
}

export const figurineOf = (bot: Pick<BotDto, 'followAgent' | 'agentKind' | 'avatar'>): FigurineKey =>
  bot.followAgent ? bot.agentKind : bot.avatar

const contextPercent = (c: ContextUsage | null | undefined) =>
  c && c.size > 0 ? Math.round((c.used / c.size) * 100) : null

const sleeping = (b: BotDto) => b.presence !== 'online' && b.presence !== 'running'

/** Real workspace data → campus model; `me` is the viewer, whose bots wear the gold ring and sit first. */
export function buildFactory(input: FactoryInput, me: string): FactoryModel {
  const bots = new Map(input.bots.map((b) => [b.id, b]))
  const ctxOf = (groupId: string, botId: string, runId: string) =>
    contextPercent(
      input.botStates[groupId]?.find((s) => s.botId === botId)?.context ?? input.liveContexts[runId],
    )
  const runsByGroup = new Map<string, RunLike[]>()
  const known = new Set<string>()
  for (const r of input.runs) {
    known.add(r.id)
    runsByGroup.set(r.groupId, [...(runsByGroup.get(r.groupId) ?? []), r])
  }
  for (const g of input.groups)
    for (const r of g.liveRuns)
      if (!known.has(r.id)) runsByGroup.set(g.id, [...(runsByGroup.get(g.id) ?? []), r])

  const working = new Set<string>()
  const workshops: FactoryWorkshop[] = []
  const folded: FactoryModel['folded'] = []
  const groups = input.groups
    .filter((g) => g.kind !== 'works')
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const g of groups) {
    const stations = new Map<string, FactoryStation>()
    for (const run of runsByGroup.get(g.id) ?? []) {
      const bot = bots.get(run.botId)
      const status = statusOf(run)
      if (!bot || !status) continue
      const thread = run.threadRootId ?? null
      const key = thread ? `${g.id}:t:${thread}` : `${g.id}:r:${run.id}`
      const station = stations.get(key) ?? {
        id: key,
        groupId: g.id,
        threadRootId: thread,
        title: thread ? (input.threads[thread]?.title ?? null) : null,
        figures: [],
      }
      stations.set(key, station)
      const figure: FactoryFigure = {
        id: `${key}:${bot.id}`,
        botId: bot.id,
        name: bot.name,
        figurine: figurineOf(bot),
        ownerId: bot.ownerId,
        mine: bot.ownerId === me,
        status,
        runId: run.id,
        groupId: g.id,
        threadRootId: thread,
        subagents: run.delegation?.subagentsRunning ?? 0,
        ctxPercent: ctxOf(g.id, bot.id, run.id),
        step: run.step ?? '',
        ...(run.stepI18n && { stepI18n: run.stepI18n }),
        planDone: run.plan?.filter((p) => p.status === 'completed').length ?? 0,
        planTotal: run.plan?.length ?? 0,
        needsMe: needsMe(run, me, bot.ownerId),
        lastActivityAt: run.lastActivityAt ?? null,
      }
      const same = station.figures.findIndex((f) => f.botId === bot.id)
      if (same < 0) station.figures.push(figure)
      else if (rank(figureAttention(status)) > rank(figureAttention(station.figures[same]?.status ?? status)))
        station.figures[same] = figure
      working.add(bot.id)
    }
    const list = [...stations.values()]
    if (list.length === 0 && !g.pinned) {
      if (g.kind === 'group') folded.push({ id: g.id, name: g.name })
      continue
    }
    if (list.length === 0 && g.kind === 'dm') continue
    let attention: Attention | null = null
    for (const f of list.flatMap((s) => s.figures)) {
      const a = figureAttention(f.status)
      if (rank(a) > rank(attention)) attention = a
    }
    workshops.push({
      id: g.id,
      name: g.name,
      kind: g.kind === 'dm' ? 'dm' : 'group',
      force: g.mode === 'force',
      stations: list,
      attention,
    })
  }

  const idle = input.bots
    .filter((b) => !working.has(b.id))
    .sort(
      (a, b) =>
        Number(b.ownerId === me) - Number(a.ownerId === me) ||
        Number(sleeping(a)) - Number(sleeping(b)) ||
        a.name.localeCompare(b.name),
    )
  const lounge: FactoryIdleBot[] = idle.slice(0, LOUNGE_SEATS).map((b) => ({
    botId: b.id,
    name: b.name,
    figurine: figurineOf(b),
    ownerId: b.ownerId,
    mine: b.ownerId === me,
  }))
  const owners = [me, ...new Set(input.bots.map((b) => b.ownerId).filter((id) => id !== me))]
  return { workshops, folded, lounge, idleOverflow: Math.max(0, idle.length - LOUNGE_SEATS), owners }
}

/** A run.updated event applied to the loaded runs: ended runs leave, live ones are added or replaced. */
export function mergeRun(runs: RunDto[], run: RunDto): RunDto[] {
  const live = statusOf(run) !== null
  const i = runs.findIndex((r) => r.id === run.id)
  if (i < 0) return live ? [...runs, run] : runs
  return live ? runs.map((r, j) => (j === i ? run : r)) : runs.filter((_, j) => j !== i)
}

/** Where a click on a station or its bot goes: the group, opened at the thread and the run. */
export function stationHref(groupId: string, threadRootId: string | null, runId: string | null) {
  const q = new URLSearchParams()
  if (threadRootId) q.set('thread', threadRootId)
  if (runId) q.set('run', runId)
  const s = q.toString()
  return `/g/${groupId}${s ? `?${s}` : ''}`
}
