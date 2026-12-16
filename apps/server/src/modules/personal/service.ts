import type {
  GroupDto,
  PersonalProjectDto,
  PersonalTaskDto,
  PersonalWorkspaceConfig,
  PersonalWorkspaceMode,
  TaskStatus,
} from '@gonggong/protocol'
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  bots,
  groupBots,
  groups,
  machines,
  messages,
  personalProjects,
  personalTasks,
  runs,
  threadSessions,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { isSharedWith } from '../bots/shares.js'
import { groupDtos, publishGroup } from '../groups/service.js'
import type { MessageMeta } from '../messages/service.js'
import { isProtectedInstancePath } from '../repos/service.js'
import { LIVE, UNFINISHED, WAITING } from '../runs/dto.js'
import { schedule } from '../runs/scheduler.js'
import { requireTeam } from '../teams/service.js'
import { ABSOLUTE, requestCd } from '../workspaces/cd.js'
import { cancelPendingWorkspace } from '../workspaces/provision.js'
import { publishBotState, RESET_SESSION, updateBotState } from '../workspaces/state.js'
import { deriveStage2Title } from './title.js'

export type PersonalProjectRow = typeof personalProjects.$inferSelect
export type PersonalTaskRow = typeof personalTasks.$inferSelect

const syncChains = new WeakMap<Ctx, Map<string, Promise<void>>>()

function chainsOf(ctx: Ctx) {
  let map = syncChains.get(ctx)
  if (!map) {
    map = new Map()
    syncChains.set(ctx, map)
  }
  return map
}

/** Serializes personal task sync operations per groupId so concurrent run/message updates never race. */
export function withTaskSyncLock(ctx: Ctx, groupId: string, fn: () => Promise<void>): Promise<void> {
  const map = chainsOf(ctx)
  const prev = map.get(groupId) ?? Promise.resolve()
  const next = prev.then(fn).finally(() => {
    if (map.get(groupId) === next) map.delete(groupId)
  })
  map.set(groupId, next)
  return next
}

/** Drains all in-flight personal task sync jobs on shutdown. */
export async function drainTaskSync(ctx: Ctx): Promise<void> {
  const map = chainsOf(ctx)
  while (map.size > 0) {
    await Promise.allSettled([...map.values()])
  }
}

export const projectDto = (p: PersonalProjectRow): PersonalProjectDto => ({
  id: p.id,
  teamId: p.teamId,
  ownerId: p.ownerId,
  name: p.name,
  defaultBotId: p.defaultBotId,
  defaultModel: p.defaultModel,
  workspaceConfig: p.workspaceConfig,
  sortOrder: p.sortOrder,
  archivedAt: p.archivedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
})

export const taskDto = (t: PersonalTaskRow, group: GroupDto): PersonalTaskDto => ({
  id: t.groupId,
  group,
  projectId: t.projectId,
  primaryBotId: t.primaryBotId,
  status: t.status as TaskStatus,
  titleLocked: t.titleLocked,
  workspaceMode: t.workspaceMode as PersonalWorkspaceMode,
  unreadCompleted: t.status === 'completed' && group.unread > 0,
  archivedAt: t.archivedAt?.toISOString() ?? null,
  lastSharedAt: t.lastSharedAt?.toISOString() ?? null,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
})

export async function loadTaskDtos(
  ctx: Ctx,
  userId: string,
  rows: PersonalTaskRow[],
): Promise<PersonalTaskDto[]> {
  if (!rows.length) return []
  const groupIds = rows.map((r) => r.groupId)
  const groupsList = await groupDtos(ctx, userId, inArray(groups.id, groupIds))
  const byId = new Map(groupsList.map((g) => [g.id, g]))
  return rows.flatMap((r) => {
    const group = byId.get(r.groupId)
    return group ? [taskDto(r, group)] : []
  })
}

export async function loadTaskDto(
  ctx: Ctx,
  userId: string,
  groupId: string,
): Promise<PersonalTaskDto | null> {
  const [row] = await ctx.db
    .select({ task: personalTasks })
    .from(personalTasks)
    .innerJoin(groups, eq(groups.id, personalTasks.groupId))
    .where(and(eq(personalTasks.groupId, groupId), isNull(groups.archivedAt)))
  if (!row) return null
  const [dto] = await loadTaskDtos(ctx, userId, [row.task])
  return dto ?? null
}

export async function publishTaskUpdated(ctx: Ctx, userId: string, groupId: string) {
  const dto = await loadTaskDto(ctx, userId, groupId)
  if (dto) ctx.bus.publish([userId], { t: 'personal.taskUpdated', task: dto })
  return dto
}

/** Verifies `botId` is live in `teamId` and either owned by or shared with `userId`. */
export async function requireUsableBot(ctx: Ctx, userId: string, teamId: string, botId: string) {
  if (!isUuid(botId)) return fail('not_found', 'Bot 不存在')
  const [bot] = await ctx.db
    .select()
    .from(bots)
    .where(and(eq(bots.id, botId), eq(bots.teamId, teamId), isNull(bots.deletedAt)))
  if (!bot) return fail('not_found', 'Bot 不存在')
  if (bot.ownerId !== userId && !(await isSharedWith(ctx, bot.id, userId))) {
    return fail('forbidden', '只能使用你自己的或共享给你的 Bot')
  }
  return bot
}

/** Validates a local workspace config belongs to a live machine owned by `userId` with a safe absolute path. */
export async function validateLocalWorkspace(ctx: Ctx, userId: string, config: PersonalWorkspaceConfig) {
  if (config.kind !== 'local') return
  if (!isUuid(config.machineId)) return fail('not_found', '电脑不存在')
  const [m] = await ctx.db
    .select({ id: machines.id })
    .from(machines)
    .where(and(eq(machines.id, config.machineId), eq(machines.ownerId, userId), isNull(machines.revokedAt)))
  if (!m) return fail('not_found', '电脑不存在')
  if (!ABSOLUTE.test(config.path)) return fail('invalid', '需要本机绝对路径')
  if (await isProtectedInstancePath(ctx.db, config.machineId, config.path)) {
    return fail('conflict', '不能将共工托管目录或独立工作区目录绑定为本机工作区')
  }
}

/** Enforces that a bot belongs to `userId` and lives on the same machine as `config` when bound to a local directory. */
export function assertBotMatchesWorkspace(
  bot: { ownerId: string; machineId: string | null },
  userId: string,
  config: PersonalWorkspaceConfig,
) {
  if (config.kind !== 'local') return
  if (bot.ownerId !== userId) return fail('forbidden', '只有 Bot 主人可以操作其工作区')
  if (bot.machineId !== config.machineId) return fail('conflict', '所选 Bot 不在该工作目录所在的电脑上')
}

/** Compares two PersonalWorkspaceConfig values by structural equality. */
export function sameWorkspaceConfig(a: PersonalWorkspaceConfig, b: PersonalWorkspaceConfig): boolean {
  if (a.kind === 'none' && b.kind === 'none') return true
  if (a.kind === 'local' && b.kind === 'local') return a.machineId === b.machineId && a.path === b.path
  return false
}

/** Resolves the effective local workspace config of a personal task from its project (or task-level cd binding). */
export async function effectiveTaskWorkspace(
  ctx: Ctx,
  task: Pick<PersonalTaskRow, 'groupId' | 'projectId' | 'workspaceMode'>,
  opts?: { project?: PersonalProjectRow | null; projectIdOverride?: string | null },
): Promise<PersonalWorkspaceConfig> {
  if (opts?.project) return opts.project.workspaceConfig
  if (opts && 'projectIdOverride' in opts) {
    if (!opts.projectIdOverride) return { kind: 'none' }
    const [proj] = await ctx.db
      .select({ workspaceConfig: personalProjects.workspaceConfig })
      .from(personalProjects)
      .where(eq(personalProjects.id, opts.projectIdOverride))
    return proj?.workspaceConfig ?? { kind: 'none' }
  }
  if (task.projectId) {
    const [proj] = await ctx.db
      .select({ workspaceConfig: personalProjects.workspaceConfig })
      .from(personalProjects)
      .where(eq(personalProjects.id, task.projectId))
    return proj?.workspaceConfig ?? { kind: 'none' }
  }
  if (task.workspaceMode === 'local') {
    const [cdRow] = await ctx.db
      .select({ cdPath: groupBots.cdPath, machineId: bots.machineId })
      .from(groupBots)
      .innerJoin(bots, eq(bots.id, groupBots.botId))
      .where(
        and(
          eq(groupBots.groupId, task.groupId),
          isNull(groupBots.removedAt),
          eq(groupBots.workspaceKind, 'cd'),
        ),
      )
      .limit(1)
    if (cdRow?.cdPath && cdRow.machineId) {
      return { kind: 'local', machineId: cdRow.machineId, path: cdRow.cdPath }
    }
  }
  return { kind: 'none' }
}

/** Blocks workspace rebinding while any affected task has active runs or queued cross-machine runs. */
export async function assertTaskWorkspaceSwitchSafe(
  ctx: Ctx,
  groupIds: string[],
  userId: string,
  nextConfig: PersonalWorkspaceConfig,
  opts?: { isProjectScope?: boolean },
) {
  if (!groupIds.length) return
  const [live] = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(inArray(runs.groupId, groupIds), or(inArray(runs.status, LIVE), eq(runs.finalizing, true))))
    .limit(1)
  if (live) {
    return fail(
      'conflict',
      opts?.isProjectScope
        ? '该项目下有正在执行的对话，完成后再修改工作目录'
        : '当前对话有正在执行的任务，完成后再切换工作目录',
    )
  }
  if (nextConfig.kind === 'local') {
    const waiting = await ctx.db
      .select({ ownerId: bots.ownerId, machineId: bots.machineId })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .where(and(inArray(runs.groupId, groupIds), inArray(runs.status, WAITING)))
    if (waiting.some((r) => r.ownerId !== userId || r.machineId !== nextConfig.machineId)) {
      return fail(
        'conflict',
        opts?.isProjectScope
          ? '该项目下有待执行的对话使用其他电脑的 Bot，请先停止后再修改工作目录'
          : '当前对话有待执行的任务使用其他电脑的 Bot，请先停止后再切换工作目录',
      )
    }
  }
}

export async function resetTaskBotThreadSessions(ctx: Ctx, groupId: string, botId: string) {
  await ctx.db
    .update(threadSessions)
    .set({ sessionId: null, newSessionReason: 'config_changed', updatedAt: ctx.now() })
    .where(
      and(
        eq(threadSessions.botId, botId),
        inArray(
          threadSessions.rootMessageId,
          ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.groupId, groupId)),
        ),
      ),
    )
}

/** Reconciles every active group_bots row of a personal task to match `targetConfig` without leaving stale cd bindings. */
export async function reconcileTaskBotsWorkspace(
  ctx: Ctx,
  groupId: string,
  userId: string,
  targetConfig: PersonalWorkspaceConfig,
) {
  const now = ctx.now()
  await ctx.db
    .update(personalTasks)
    .set({ workspaceMode: targetConfig.kind === 'local' ? 'local' : 'none', updatedAt: now })
    .where(eq(personalTasks.groupId, groupId))

  const rows = await ctx.db
    .select({
      gb: groupBots,
      ownerId: bots.ownerId,
      machineId: bots.machineId,
    })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(and(eq(groupBots.groupId, groupId), isNull(groupBots.removedAt)))

  let removedAny = false
  for (const { gb, ownerId, machineId } of rows) {
    if (targetConfig.kind === 'none') {
      cancelPendingWorkspace(ctx, groupId, gb.botId)
      if (gb.workspaceKind !== 'managed' || gb.cdPath !== null || gb.workspaceState !== 'ready') {
        await updateBotState(ctx, groupId, gb.botId, {
          workspaceKind: 'managed',
          cdPath: null,
          workspacePath: null,
          gitStatus: null,
          workspaceError: null,
          workspaceReason: null,
          workspaceState: 'ready',
          ...RESET_SESSION,
          newSessionReason: 'config_changed',
        })
        await resetTaskBotThreadSessions(ctx, groupId, gb.botId)
        await schedule(ctx, gb.botId)
      }
      continue
    }

    if (ownerId !== userId || machineId !== targetConfig.machineId) {
      cancelPendingWorkspace(ctx, groupId, gb.botId)
      await ctx.db
        .update(groupBots)
        .set({
          removedAt: now,
          workspaceKind: 'managed',
          cdPath: null,
          workspacePath: null,
          gitStatus: null,
          workspaceError: null,
          workspaceReason: null,
          workspaceState: 'ready',
          ...RESET_SESSION,
          newSessionReason: 'config_changed',
        })
        .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, gb.botId)))
      await resetTaskBotThreadSessions(ctx, groupId, gb.botId)
      removedAny = true
      continue
    }

    if (gb.workspaceKind !== 'cd' || gb.cdPath !== targetConfig.path) {
      await updateBotState(ctx, groupId, gb.botId, {
        workspaceKind: 'cd',
        cdPath: targetConfig.path,
        workspacePath: null,
        gitStatus: null,
        workspaceError: null,
        workspaceReason: null,
        workspaceState: 'pending',
        ...RESET_SESSION,
        newSessionReason: 'config_changed',
      })
      await resetTaskBotThreadSessions(ctx, groupId, gb.botId)
      await requestCd(ctx, { groupId, botId: gb.botId, path: targetConfig.path })
    } else if (gb.workspaceState === 'failed' || gb.workspaceState === 'pending') {
      if (gb.workspaceState === 'failed') {
        await updateBotState(ctx, groupId, gb.botId, {
          workspaceState: 'pending',
          workspaceError: null,
          workspaceReason: null,
        })
      } else {
        await publishBotState(ctx, gb)
      }
      await requestCd(ctx, { groupId, botId: gb.botId, path: targetConfig.path })
    }
  }
  if (removedAny) await publishGroup(ctx, groupId)
}

/** Loads a live personal task owned by `userId` in a live team. */
export async function requireTaskOwner(ctx: Ctx, taskId: string, userId: string) {
  if (!isUuid(taskId)) return fail('not_found', '任务不存在')
  const [row] = await ctx.db
    .select({ task: personalTasks, group: groups })
    .from(personalTasks)
    .innerJoin(groups, eq(groups.id, personalTasks.groupId))
    .where(and(eq(personalTasks.groupId, taskId), isNull(groups.archivedAt)))
  if (!row || row.task.ownerId !== userId) return fail('not_found', '任务不存在')
  await requireTeam(ctx, userId, row.task.teamId)
  return row
}

/** Derives a personal task's aggregated TaskStatus from its active and most recent runs. */
export async function computeTaskStatus(ctx: Ctx, groupId: string): Promise<TaskStatus> {
  const unfinished = await ctx.db
    .select({ status: runs.status })
    .from(runs)
    .where(and(eq(runs.groupId, groupId), inArray(runs.status, UNFINISHED)))
  if (unfinished.some((r) => r.status === 'awaiting_approval' || r.status === 'awaiting_answer')) {
    return 'awaiting'
  }
  if (unfinished.length > 0) return 'running'
  const [latest] = await ctx.db
    .select({ status: runs.status, stoppedBy: runs.stoppedBy })
    .from(runs)
    .where(eq(runs.groupId, groupId))
    .orderBy(desc(runs.endedAt), desc(runs.queuedAt))
    .limit(1)
  if (!latest) return 'idle'
  if (latest.status === 'completed') return 'completed'
  // User-initiated /stop returns the task to idle rather than marking it failed.
  if (latest.status === 'interrupted' && latest.stoppedBy !== null) return 'idle'
  return 'failed'
}

/**
 * Recomputes a personal task's status (and stage-2 auto-title when completing with its first bot reply),
 * persists changes, and pushes `personal.taskUpdated` to the owner.
 */
export function syncPersonalTask(
  ctx: Ctx,
  groupId: string,
  opts: { alwaysPublish?: boolean; completedRunId?: string } = {},
): Promise<void> {
  return withTaskSyncLock(ctx, groupId, async () => {
    const [row] = await ctx.db
      .select({ task: personalTasks, group: groups })
      .from(personalTasks)
      .innerJoin(groups, eq(groups.id, personalTasks.groupId))
      .where(and(eq(personalTasks.groupId, groupId), isNull(groups.archivedAt)))
    if (!row) return

    const nextStatus = await computeTaskStatus(ctx, groupId)
    let titleChanged = false
    if (opts.completedRunId && nextStatus === 'completed' && !row.task.titleLocked) {
      const botMsgs = await ctx.db
        .select({ id: messages.id, body: messages.body, runId: messages.runId, meta: messages.meta })
        .from(messages)
        .where(and(eq(messages.groupId, groupId), eq(messages.kind, 'bot'), isNull(messages.recalledAt)))
        .orderBy(asc(messages.seq))
        .limit(2)
      const firstReply = botMsgs[0]
      if (botMsgs.length === 1 && firstReply?.runId === opts.completedRunId) {
        const nextTitle = deriveStage2Title(firstReply.body, (firstReply.meta as MessageMeta).htmlRenders)
        if (nextTitle && nextTitle !== row.group.name) {
          const [lockedCheck] = await ctx.db
            .select({ titleLocked: personalTasks.titleLocked })
            .from(personalTasks)
            .where(eq(personalTasks.groupId, groupId))
          if (lockedCheck && !lockedCheck.titleLocked) {
            await ctx.db.update(groups).set({ name: nextTitle }).where(eq(groups.id, groupId))
            titleChanged = true
          }
        }
      }
    }

    const statusChanged = nextStatus !== row.task.status
    if (!statusChanged && !titleChanged && !opts.alwaysPublish) return

    await ctx.db
      .update(personalTasks)
      .set({ status: nextStatus, updatedAt: ctx.now() })
      .where(eq(personalTasks.groupId, groupId))

    await publishTaskUpdated(ctx, row.task.ownerId, groupId)
  })
}
