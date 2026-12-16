import type {
  CreatePersonalProjectReq,
  PersonalBootstrapDto,
  PersonalProjectDto,
  UpdatePersonalProjectReq,
} from '@gonggong/protocol'
import { and, asc, count, desc, eq, isNotNull, isNull, max } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import { groups, personalProjects, personalTasks } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { requireTeam } from '../teams/service.js'
import {
  assertBotMatchesWorkspace,
  assertTaskWorkspaceSwitchSafe,
  loadTaskDtos,
  projectDto,
  publishTaskUpdated,
  reconcileTaskBotsWorkspace,
  requireUsableBot,
  sameWorkspaceConfig,
  validateLocalWorkspace,
} from './service.js'

async function requireProjectOwner(ctx: Ctx, userId: string, projectId: string) {
  if (!isUuid(projectId)) return fail('not_found', '项目不存在')
  const [project] = await ctx.db
    .select()
    .from(personalProjects)
    .where(and(eq(personalProjects.id, projectId), eq(personalProjects.ownerId, userId)))
  if (!project) return fail('not_found', '项目不存在')
  await requireTeam(ctx, userId, project.teamId)
  return project
}

export async function getBootstrap(
  ctx: Ctx,
  userId: string,
  teamId: string,
  includeArchived: boolean,
): Promise<PersonalBootstrapDto> {
  const [projectRows, taskRows, [archivedRow], [archivedProjectsRow]] = await Promise.all([
    ctx.db
      .select()
      .from(personalProjects)
      .where(
        and(
          eq(personalProjects.ownerId, userId),
          eq(personalProjects.teamId, teamId),
          includeArchived ? undefined : isNull(personalProjects.archivedAt),
        ),
      )
      .orderBy(asc(personalProjects.sortOrder), asc(personalProjects.createdAt)),
    ctx.db
      .select({ task: personalTasks })
      .from(personalTasks)
      .innerJoin(groups, eq(groups.id, personalTasks.groupId))
      .where(
        and(
          eq(personalTasks.ownerId, userId),
          eq(personalTasks.teamId, teamId),
          isNull(groups.archivedAt),
          includeArchived ? undefined : isNull(personalTasks.archivedAt),
        ),
      )
      .orderBy(desc(personalTasks.updatedAt), desc(personalTasks.createdAt)),
    ctx.db
      .select({ n: count() })
      .from(personalTasks)
      .innerJoin(groups, eq(groups.id, personalTasks.groupId))
      .where(
        and(
          eq(personalTasks.ownerId, userId),
          eq(personalTasks.teamId, teamId),
          isNull(groups.archivedAt),
          isNotNull(personalTasks.archivedAt),
        ),
      ),
    ctx.db
      .select({ n: count() })
      .from(personalProjects)
      .where(
        and(
          eq(personalProjects.ownerId, userId),
          eq(personalProjects.teamId, teamId),
          isNotNull(personalProjects.archivedAt),
        ),
      ),
  ])

  const tasks = await loadTaskDtos(
    ctx,
    userId,
    taskRows.map((r) => r.task),
  )
  return {
    projects: projectRows.map(projectDto),
    tasks,
    archivedCount: (archivedRow?.n ?? 0) + (archivedProjectsRow?.n ?? 0),
  }
}

export async function createProject(
  ctx: Ctx,
  userId: string,
  teamId: string,
  input: z.output<typeof CreatePersonalProjectReq>,
): Promise<PersonalProjectDto> {
  await validateLocalWorkspace(ctx, userId, input.workspaceConfig)
  if (input.defaultBotId) {
    const bot = await requireUsableBot(ctx, userId, teamId, input.defaultBotId)
    assertBotMatchesWorkspace(bot, userId, input.workspaceConfig)
  }
  const [last] = await ctx.db
    .select({ sortOrder: max(personalProjects.sortOrder) })
    .from(personalProjects)
    .where(and(eq(personalProjects.ownerId, userId), eq(personalProjects.teamId, teamId)))
  const now = ctx.now()
  const [created] = await ctx.db
    .insert(personalProjects)
    .values({
      teamId,
      ownerId: userId,
      name: input.name,
      defaultBotId: input.defaultBotId ?? null,
      defaultModel: input.defaultModel?.trim() || null,
      workspaceConfig: input.workspaceConfig,
      sortOrder: (last?.sortOrder ?? -1) + 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  if (!created) return fail('invalid', '操作失败')
  const dto = projectDto(created)
  ctx.bus.publish([userId], { t: 'personal.projectUpdated', project: dto })
  return dto
}

export async function updateProject(
  ctx: Ctx,
  userId: string,
  projectId: string,
  input: z.output<typeof UpdatePersonalProjectReq>,
): Promise<PersonalProjectDto> {
  const existing = await requireProjectOwner(ctx, userId, projectId)
  if (input.workspaceConfig) await validateLocalWorkspace(ctx, userId, input.workspaceConfig)
  const nextBotId = input.defaultBotId !== undefined ? input.defaultBotId : existing.defaultBotId
  const nextWorkspace = input.workspaceConfig ?? existing.workspaceConfig
  if (nextBotId) {
    const bot = await requireUsableBot(ctx, userId, existing.teamId, nextBotId)
    assertBotMatchesWorkspace(bot, userId, nextWorkspace)
  }
  const wsChanged =
    input.workspaceConfig !== undefined &&
    !sameWorkspaceConfig(input.workspaceConfig, existing.workspaceConfig)
  const affectedTasks = wsChanged
    ? await ctx.db
        .select({ groupId: personalTasks.groupId })
        .from(personalTasks)
        .innerJoin(groups, eq(groups.id, personalTasks.groupId))
        .where(and(eq(personalTasks.projectId, existing.id), isNull(groups.archivedAt)))
    : []
  if (wsChanged && affectedTasks.length) {
    await assertTaskWorkspaceSwitchSafe(
      ctx,
      affectedTasks.map((r) => r.groupId),
      userId,
      nextWorkspace,
      { isProjectScope: true },
    )
  }
  const now = ctx.now()
  const [updated] = await ctx.db
    .update(personalProjects)
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.defaultBotId !== undefined && { defaultBotId: input.defaultBotId }),
      ...(input.defaultModel !== undefined && { defaultModel: input.defaultModel?.trim() || null }),
      ...(input.workspaceConfig !== undefined && { workspaceConfig: input.workspaceConfig }),
      ...(input.archived !== undefined && {
        archivedAt: input.archived ? (existing.archivedAt ?? now) : null,
      }),
      updatedAt: now,
    })
    .where(eq(personalProjects.id, existing.id))
    .returning()
  if (!updated) return fail('not_found', '项目不存在')
  const dto = projectDto(updated)
  ctx.bus.publish([userId], { t: 'personal.projectUpdated', project: dto })
  if (wsChanged && affectedTasks.length) {
    for (const row of affectedTasks) {
      await reconcileTaskBotsWorkspace(ctx, row.groupId, userId, nextWorkspace)
      await publishTaskUpdated(ctx, userId, row.groupId)
    }
  }
  return dto
}

export async function reorderProjects(
  ctx: Ctx,
  userId: string,
  teamId: string,
  ids: string[],
): Promise<PersonalProjectDto[]> {
  if (new Set(ids).size !== ids.length) return fail('invalid', '项目排序列表不能包含重复项')
  const mine = await ctx.db
    .select()
    .from(personalProjects)
    .where(
      and(
        eq(personalProjects.ownerId, userId),
        eq(personalProjects.teamId, teamId),
        isNull(personalProjects.archivedAt),
      ),
    )
    .orderBy(asc(personalProjects.sortOrder), asc(personalProjects.createdAt))
  const byId = new Map(mine.map((p) => [p.id, p]))
  if (ids.some((id) => !byId.has(id))) return fail('not_found', '项目不存在')
  const rest = mine.map((p) => p.id).filter((id) => !ids.includes(id))
  const orderedIds = [...ids, ...rest]
  const now = ctx.now()
  const updated = await ctx.db.transaction(async (tx) => {
    const out: PersonalProjectDto[] = []
    for (const [sortOrder, id] of orderedIds.entries()) {
      const [row] = await tx
        .update(personalProjects)
        .set({ sortOrder, updatedAt: now })
        .where(eq(personalProjects.id, id))
        .returning()
      if (row) out.push(projectDto(row))
    }
    return out
  })
  for (const project of updated) ctx.bus.publish([userId], { t: 'personal.projectUpdated', project })
  return updated
}

export async function deleteProject(ctx: Ctx, userId: string, projectId: string): Promise<void> {
  const existing = await requireProjectOwner(ctx, userId, projectId)
  const affected = await ctx.db
    .select({ groupId: personalTasks.groupId })
    .from(personalTasks)
    .innerJoin(groups, eq(groups.id, personalTasks.groupId))
    .where(and(eq(personalTasks.projectId, existing.id), isNull(groups.archivedAt)))
  await ctx.db.delete(personalProjects).where(eq(personalProjects.id, existing.id))
  ctx.bus.publish([userId], { t: 'personal.projectRemoved', projectId: existing.id })
  for (const row of affected) {
    await publishTaskUpdated(ctx, userId, row.groupId)
  }
}
