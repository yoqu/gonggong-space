import { createHash } from 'node:crypto'
import type { GitBranch, GitWorktree, GitWorktreeDto } from '@gonggong/protocol'
import { and, eq, inArray } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, groups, runs } from '../../db/schema.js'
import type { GitTarget } from './service.js'

const LIVE_RUNS = ['running', 'awaiting_approval', 'awaiting_answer']

interface WorkspaceRow {
  groupId: string
  groupName: string
  botId: string
  botName: string
  workspacePath: string | null
}

function normPath(p: string) {
  return p.replace(/[\\/]+$/, '')
}

function opaqueId(path: string) {
  return `wt:${createHash('sha256').update(path).digest('hex').slice(0, 12)}`
}

async function loadMachineState(ctx: Ctx, machineId: string | null) {
  if (!machineId) {
    return {
      byPair: new Map<string, WorkspaceRow>(),
      byPath: new Map<string, WorkspaceRow>(),
      livePairs: new Set<string>(),
      livePaths: new Set<string>(),
    }
  }
  const [wsRows, liveRows] = await Promise.all([
    ctx.db
      .select({
        groupId: groupBots.groupId,
        groupName: groups.name,
        botId: groupBots.botId,
        botName: bots.name,
        workspacePath: groupBots.workspacePath,
      })
      .from(groupBots)
      .innerJoin(bots, eq(bots.id, groupBots.botId))
      .innerJoin(groups, eq(groups.id, groupBots.groupId))
      .where(eq(bots.machineId, machineId)),
    ctx.db
      .select({
        groupId: runs.groupId,
        botId: runs.botId,
        workspacePath: groupBots.workspacePath,
      })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .leftJoin(groupBots, and(eq(groupBots.groupId, runs.groupId), eq(groupBots.botId, runs.botId)))
      .where(and(eq(bots.machineId, machineId), inArray(runs.status, LIVE_RUNS))),
  ])
  const byPair = new Map<string, WorkspaceRow>()
  const byPath = new Map<string, WorkspaceRow>()
  for (const r of wsRows) {
    byPair.set(`${r.groupId}:${r.botId}`, r)
    if (r.workspacePath) byPath.set(normPath(r.workspacePath), r)
  }
  const livePairs = new Set<string>()
  const livePaths = new Set<string>()
  for (const r of liveRows) {
    livePairs.add(`${r.groupId}:${r.botId}`)
    if (r.workspacePath) livePaths.add(normPath(r.workspacePath))
  }
  return { byPair, byPath, livePairs, livePaths }
}

/**
 * Maps raw daemon worktree entries to Web DTOs with group/bot names and live run status.
 * Non-owners never see cross-group names, bot names, or local machine paths outside the current group.
 */
export async function enrichWorktrees(
  ctx: Ctx,
  target: GitTarget,
  viewerUserId: string,
  raw: GitWorktree[],
): Promise<GitWorktreeDto[]> {
  const isOwner = target.bot.ownerId === viewerUserId
  const state = await loadMachineState(ctx, target.bot.machineId)
  return raw.map((w) => {
    const key = w.groupId && w.botId ? `${w.groupId}:${w.botId}` : null
    const matched = (key ? state.byPair.get(key) : undefined) ?? state.byPath.get(normPath(w.path))
    const groupId = matched?.groupId ?? w.groupId
    const botId = matched?.botId ?? w.botId
    const sameGroup = w.current || groupId === target.group.id
    const running =
      (groupId && botId ? state.livePairs.has(`${groupId}:${botId}`) : false) ||
      state.livePaths.has(normPath(w.path))
    const redacted = !isOwner && !sameGroup
    if (redacted) {
      return {
        id: opaqueId(w.path),
        path: null,
        head: w.head,
        branch: w.branch,
        current: false,
        main: w.main,
        prunable: w.prunable,
        locked: w.locked,
        origin: w.origin,
        sameGroup: false,
        groupId: null,
        groupName: null,
        botId: null,
        botName: null,
        running,
        dirtyCount: w.dirtyCount,
        unpushedCount: w.unpushedCount,
        ahead: w.ahead,
        behind: w.behind,
        redacted: true,
      }
    }
    return {
      id: isOwner ? w.path : opaqueId(w.path),
      path: isOwner ? w.path : null,
      head: w.head,
      branch: w.branch,
      current: w.current,
      main: w.main,
      prunable: w.prunable,
      locked: w.locked,
      origin: w.origin,
      sameGroup,
      groupId: groupId ?? null,
      groupName: matched?.groupName ?? (w.current ? target.group.name : null),
      botId: botId ?? null,
      botName: matched?.botName ?? (w.current ? target.bot.name : null),
      running,
      dirtyCount: w.dirtyCount,
      unpushedCount: w.unpushedCount,
      ahead: w.ahead,
      behind: w.behind,
      redacted: false,
    }
  })
}

/**
 * Strips raw daemon `checkedOutAt` paths and attaches privacy-safe `checkedOutBy` holder metadata.
 */
export async function enrichBranchHolders(
  ctx: Ctx,
  target: GitTarget,
  viewerUserId: string,
  branches: GitBranch[],
): Promise<GitBranch[]> {
  if (!branches.some((b) => b.checkedOutAt)) {
    return branches
  }
  const isOwner = target.bot.ownerId === viewerUserId
  const state = await loadMachineState(ctx, target.bot.machineId)
  return branches.map((b) => {
    const { checkedOutAt, ...rest } = b
    if (!checkedOutAt) return rest
    const matched = state.byPath.get(normPath(checkedOutAt))
    const sameGroup = matched?.groupId === target.group.id
    if (isOwner) {
      return {
        ...rest,
        checkedOutBy: {
          sameGroup,
          groupName: matched?.groupName ?? null,
          botName: matched?.botName ?? null,
          path: checkedOutAt,
        },
      }
    }
    if (sameGroup) {
      return {
        ...rest,
        checkedOutBy: {
          sameGroup: true,
          groupName: matched?.groupName ?? null,
          botName: matched?.botName ?? null,
          path: null,
        },
      }
    }
    return {
      ...rest,
      checkedOutBy: {
        sameGroup: false,
        groupName: null,
        botName: null,
        path: null,
      },
    }
  })
}
