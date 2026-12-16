import { randomUUID } from 'node:crypto'
import type { CreateTaskReq, PersonalTaskDto, UpdateTaskReq } from '@gonggong/protocol'
import { and, eq, isNull } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import {
  bots,
  groupBots,
  groupMembers,
  groups,
  messages,
  personalProjects,
  personalTasks,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import type { SessionUser } from '../auth/session.js'
import { assertPick, isEmptyPick, pickCatalog } from '../bots/config.js'
import { messageDto, publishMessage } from '../messages/service.js'
import { stopRuns } from '../runs/stop.js'
import { triggerRuns } from '../runs/trigger.js'
import { requestCd } from '../workspaces/cd.js'
import { publishBotState } from '../workspaces/state.js'
import {
  assertBotMatchesWorkspace,
  assertTaskWorkspaceSwitchSafe,
  effectiveTaskWorkspace,
  loadTaskDto,
  reconcileTaskBotsWorkspace,
  requireTaskOwner,
  requireUsableBot,
  sameWorkspaceConfig,
  syncPersonalTask,
  validateLocalWorkspace,
} from './service.js'
import { deriveStage1Title } from './title.js'

export async function createTask(
  ctx: Ctx,
  me: SessionUser,
  teamId: string,
  input: z.output<typeof CreateTaskReq>,
): Promise<PersonalTaskDto> {
  const bot = await requireUsableBot(ctx, me.id, teamId, input.botId)
  let project: typeof personalProjects.$inferSelect | undefined
  if (input.projectId) {
    if (!isUuid(input.projectId)) return fail('not_found', '项目不存在')
    const [found] = await ctx.db
      .select()
      .from(personalProjects)
      .where(
        and(
          eq(personalProjects.id, input.projectId),
          eq(personalProjects.ownerId, me.id),
          eq(personalProjects.teamId, teamId),
          isNull(personalProjects.archivedAt),
        ),
      )
    if (!found) return fail('not_found', '项目不存在')
    project = found
  }

  if (
    project &&
    input.workspaceConfig !== undefined &&
    !sameWorkspaceConfig(input.workspaceConfig, project.workspaceConfig)
  ) {
    return fail('conflict', '项目工作目录已变更，请刷新后重试')
  }
  const effectiveConfig = project
    ? project.workspaceConfig
    : (input.workspaceConfig ?? { kind: 'none' as const })
  if (effectiveConfig.kind === 'local') {
    await validateLocalWorkspace(ctx, me.id, effectiveConfig)
    assertBotMatchesWorkspace(bot, me.id, effectiveConfig)
  }
  const useLocal = effectiveConfig.kind === 'local' ? effectiveConfig : null

  const hasInitialMessage = Boolean(input.body.trim())
  const runOptions = input.runOptions
  if (hasInitialMessage && runOptions && !isEmptyPick(runOptions)) {
    assertPick(await pickCatalog(ctx, bot), runOptions, bot.model)
  }

  const titleLocked = Boolean(input.title?.trim())
  const name = input.title?.trim() || deriveStage1Title(input.body)
  const groupId = randomUUID()
  const now = ctx.now()

  await ctx.db.transaction(async (tx) => {
    await tx.insert(groups).values({
      id: groupId,
      teamId,
      name,
      kind: 'task',
      visibility: 'private',
      createdBy: me.id,
      protectBase: false,
      params: {},
      createdAt: now,
    })
    await tx.insert(groupMembers).values({
      groupId,
      userId: me.id,
      isAdmin: true,
      notifyLevel: 'all',
      joinedAt: now,
    })
    await tx.insert(groupBots).values({
      groupId,
      botId: bot.id,
      workspaceKind: useLocal ? 'cd' : 'managed',
      cdPath: useLocal ? useLocal.path : null,
      workspaceState: useLocal ? 'pending' : 'ready',
      addedAt: now,
    })
    await tx.insert(personalTasks).values({
      groupId,
      teamId,
      ownerId: me.id,
      projectId: project?.id ?? null,
      primaryBotId: bot.id,
      status: 'idle',
      titleLocked,
      workspaceMode: useLocal ? 'local' : 'none',
      createdAt: now,
      updatedAt: now,
    })
  })

  if (useLocal) {
    await requestCd(ctx, { groupId, botId: bot.id, path: useLocal.path })
  }

  if (hasInitialMessage) {
    const picks = runOptions && !isEmptyPick(runOptions) ? { [bot.id]: runOptions } : undefined
    const msgRow = await ctx.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(messages)
        .values({
          id: randomUUID(),
          groupId,
          kind: 'user',
          authorUserId: me.id,
          body: input.body,
          meta: {
            mentions: [bot.id],
            clientId: input.clientId,
            ...(picks && { runOptions: picks }),
          },
          createdAt: now,
        })
        .returning()
      if (!inserted) return fail('invalid', '操作失败')
      return inserted
    })
    await publishMessage(ctx, messageDto(msgRow, me.name))
    await triggerRuns(ctx, msgRow)
  }

  await syncPersonalTask(ctx, groupId, { alwaysPublish: true })
  return (await loadTaskDto(ctx, me.id, groupId)) ?? fail('not_found', '任务不存在')
}

export async function updateTask(
  ctx: Ctx,
  me: SessionUser,
  taskId: string,
  input: z.output<typeof UpdateTaskReq>,
): Promise<PersonalTaskDto> {
  const { task } = await requireTaskOwner(ctx, taskId, me.id)
  let targetProject: typeof personalProjects.$inferSelect | null = null
  if (input.projectId !== undefined && input.projectId !== null) {
    if (!isUuid(input.projectId)) return fail('not_found', '项目不存在')
    const [project] = await ctx.db
      .select()
      .from(personalProjects)
      .where(
        and(
          eq(personalProjects.id, input.projectId),
          eq(personalProjects.ownerId, me.id),
          eq(personalProjects.teamId, task.teamId),
          isNull(personalProjects.archivedAt),
        ),
      )
    if (!project) return fail('not_found', '项目不存在')
    targetProject = project
  }

  const prevConfig = await effectiveTaskWorkspace(ctx, task)
  const targetConfig = await effectiveTaskWorkspace(ctx, task, {
    project: targetProject,
    ...(input.projectId !== undefined ? { projectIdOverride: input.projectId } : {}),
  })
  const localConfig = targetConfig.kind === 'local' ? targetConfig : null
  const wsChanged = !sameWorkspaceConfig(prevConfig, targetConfig)

  let newBot: Awaited<ReturnType<typeof requireUsableBot>> | null = null
  if (input.primaryBotId !== undefined && input.primaryBotId !== null) {
    newBot = await requireUsableBot(ctx, me.id, task.teamId, input.primaryBotId)
    assertBotMatchesWorkspace(newBot, me.id, targetConfig)
  } else if (localConfig && input.projectId !== undefined) {
    const checkBotId = task.primaryBotId
    if (checkBotId) {
      const [currentBot] = await ctx.db
        .select({ ownerId: bots.ownerId, machineId: bots.machineId })
        .from(bots)
        .where(eq(bots.id, checkBotId))
      if (currentBot) assertBotMatchesWorkspace(currentBot, me.id, localConfig)
    }
  }
  if (wsChanged) {
    await assertTaskWorkspaceSwitchSafe(ctx, [task.groupId], me.id, targetConfig)
  }

  const now = ctx.now()
  let insertedBotRow: typeof groupBots.$inferSelect | null = null
  await ctx.db.transaction(async (tx) => {
    if (input.title !== undefined) {
      await tx.update(groups).set({ name: input.title }).where(eq(groups.id, task.groupId))
    }
    if (newBot) {
      const [gb] = await tx
        .select({ removedAt: groupBots.removedAt })
        .from(groupBots)
        .where(and(eq(groupBots.groupId, task.groupId), eq(groupBots.botId, newBot.id)))
      if (!gb || gb.removedAt !== null) {
        const [savedGb] = await tx
          .insert(groupBots)
          .values({
            groupId: task.groupId,
            botId: newBot.id,
            workspaceKind: localConfig ? 'cd' : 'managed',
            cdPath: localConfig ? localConfig.path : null,
            workspaceState: localConfig ? 'pending' : 'ready',
            addedAt: now,
          })
          .onConflictDoUpdate({
            target: [groupBots.groupId, groupBots.botId],
            set: {
              removedAt: null,
              guest: false,
              workspaceKind: localConfig ? 'cd' : 'managed',
              cdPath: localConfig ? localConfig.path : null,
              workspaceState: localConfig ? 'pending' : 'ready',
              addedAt: now,
            },
          })
          .returning()
        if (savedGb) insertedBotRow = savedGb
      }
    }
    await tx
      .update(personalTasks)
      .set({
        ...(input.title !== undefined && { titleLocked: true }),
        ...(input.projectId !== undefined && {
          projectId: input.projectId,
          workspaceMode: localConfig ? 'local' : 'none',
        }),
        ...(input.primaryBotId !== undefined && { primaryBotId: input.primaryBotId }),
        ...(input.archived !== undefined && { archivedAt: input.archived ? (task.archivedAt ?? now) : null }),
        updatedAt: now,
      })
      .where(eq(personalTasks.groupId, task.groupId))
  })

  if (insertedBotRow) await publishBotState(ctx, insertedBotRow)
  if (insertedBotRow || wsChanged || input.projectId !== undefined) {
    await reconcileTaskBotsWorkspace(ctx, task.groupId, me.id, targetConfig)
  }

  const dto = await loadTaskDto(ctx, me.id, task.groupId)
  if (!dto) return fail('not_found', '任务不存在')
  ctx.bus.publish([me.id], { t: 'personal.taskUpdated', task: dto })
  return dto
}

export async function deleteTask(ctx: Ctx, me: SessionUser, taskId: string): Promise<void> {
  const { task } = await requireTaskOwner(ctx, taskId, me.id)
  const now = ctx.now()
  // Mark both archivedAt timestamps before stopRuns so run.updated sync ignores the deleted task.
  await ctx.db.transaction(async (tx) => {
    await tx.update(groups).set({ archivedAt: now }).where(eq(groups.id, task.groupId))
    await tx
      .update(personalTasks)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(personalTasks.groupId, task.groupId))
  })
  await stopRuns(ctx, { groupId: task.groupId }, me)
  ctx.bus.publish([me.id], { t: 'personal.taskRemoved', taskId: task.groupId })
}
