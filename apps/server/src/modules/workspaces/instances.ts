import { randomUUID } from 'node:crypto'
import {
  type BotWorkspacesDto,
  type DaemonToServer,
  GitStatus,
  publicRepoUrl,
  repoKey,
  type WorkspaceInstanceDto,
  type WorkspaceInstanceRecord,
  type WorkspaceSubmoduleFailure,
} from '@gonggong/protocol'
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  bots,
  groupBots,
  groups,
  messages,
  runs,
  threadSessions,
  workspaceInstances,
} from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { fail, HttpError } from '../../lib/errors.js'
import { idParam } from '../../lib/ids.js'
import { activeBots } from '../groups/service.js'
import { memberIds, postEvent } from '../messages/service.js'
import { isProtectedInstanceOrManagedPath, isProtectedInstancePath } from '../repos/service.js'
import { UNFINISHED } from '../runs/dto.js'
import { schedule } from '../runs/scheduler.js'
import { ABSOLUTE } from './cd.js'
import { canUseWorktree, currentRepo, extraRepos, onlineMachine } from './provision.js'
import { publishBotState, RESET_SESSION, sanitizeWorkspaceText, translateKnown } from './state.js'

const RPC_TIMEOUT_MS = 15_000
const CANCEL_WAIT_MS = 4_000

type InstanceRow = typeof workspaceInstances.$inferSelect
type GroupRow = typeof groups.$inferSelect
type BotRow = typeof bots.$inferSelect

const cancelWaiters = new Map<string, () => void>()

const norm = (p: string) => p.replace(/(.)[\\/]+$/, '$1')

function pathsOverlap(a: string, b: string) {
  const pa = norm(a)
  const pb = norm(b)
  return (
    pa === pb ||
    pa.startsWith(`${pb}/`) ||
    pa.startsWith(`${pb}\\`) ||
    pb.startsWith(`${pa}/`) ||
    pb.startsWith(`${pa}\\`)
  )
}

function repoPathsOverlap(repoPaths: Record<string, string>, ...candidates: (string | null | undefined)[]) {
  const locals = Object.values(repoPaths).filter(Boolean)
  if (!locals.length) return false
  return candidates.some((c) => !!c && locals.some((l) => pathsOverlap(c, l)))
}

export function instanceDto(
  row: InstanceRow,
  opts: { isOwner: boolean; activeWorkspaceId: string | null },
): WorkspaceInstanceDto {
  const failures = (row.failures as WorkspaceSubmoduleFailure[] | null) ?? []
  const active = opts.activeWorkspaceId === row.id
  return {
    id: row.id,
    machineId: row.machineId,
    groupId: row.groupId,
    botId: row.botId,
    repoKey: row.repoKey,
    sourceKind: row.sourceKind as WorkspaceInstanceDto['sourceKind'],
    sourcePath: opts.isOwner ? row.sourcePath : null,
    path: opts.isOwner ? row.path : null,
    baseRef: row.baseRef,
    targetCommit: row.targetCommit,
    branch: row.branch,
    newBranch: row.newBranch,
    backing: (row.backing as WorkspaceInstanceDto['backing']) ?? null,
    state: row.state as WorkspaceInstanceDto['state'],
    attempt: row.attempt,
    revision: row.revision,
    allowNetwork: row.allowNetwork,
    autoSwitch: row.autoSwitch,
    verifiedTop: row.verifiedTop,
    totalTop: row.totalTop,
    failures: opts.isOwner ? failures : [],
    failureCount: failures.length,
    git: row.gitStatus ? GitStatus.parse(row.gitStatus) : null,
    error: opts.isOwner ? row.error : sanitizeWorkspaceText(row.error),
    errorCode: row.errorCode,
    active,
    removable: !active && row.state !== 'preparing' && row.state !== 'verifying' && row.state !== 'removed',
    redacted: !opts.isOwner,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function publishInstance(ctx: Ctx, row: InstanceRow, activeWorkspaceId: string | null) {
  const [[bot], ids] = await Promise.all([
    ctx.db.select({ ownerId: bots.ownerId }).from(bots).where(eq(bots.id, row.botId)),
    memberIds(ctx, row.groupId),
  ])
  const ownerId = bot?.ownerId
  if (ownerId && ids.includes(ownerId)) {
    ctx.bus.publish([ownerId], {
      t: 'group.workspaceInstance',
      groupId: row.groupId,
      botId: row.botId,
      instance: instanceDto(row, { isOwner: true, activeWorkspaceId }),
    })
  }
  const others = ownerId ? ids.filter((id) => id !== ownerId) : ids
  if (others.length) {
    ctx.bus.publish(others, {
      t: 'group.workspaceInstance',
      groupId: row.groupId,
      botId: row.botId,
      instance: instanceDto(row, { isOwner: false, activeWorkspaceId }),
    })
  }
}

export async function requireGroupBot(
  ctx: Ctx,
  group: GroupRow,
  rawBotId: string,
  userId: string,
  ownerOnly: boolean,
) {
  const botId = idParam(rawBotId, 'Bot 不存在')
  const memberBots = await activeBots(ctx, group.id)
  if (!memberBots.some((b) => b.id === botId)) return fail('not_found', '该 Bot 不在群内')
  const [row] = await ctx.db
    .select({ bot: bots, gb: groupBots })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, botId), isNull(groupBots.removedAt)))
  if (!row || row.bot.deletedAt) return fail('not_found', '该 Bot 不在群内')
  if (ownerOnly && row.bot.ownerId !== userId) return fail('forbidden', '只有 Bot 主人可以操作其工作区')
  return row
}

function requireIsolatedMachine(ctx: Ctx, bot: Pick<BotRow, 'machineId' | 'name'>) {
  const machineId = onlineMachine(ctx, bot.machineId)
  if (!machineId) return fail('conflict', '{bot} 离线，无法操作独立工作区', { bot: bot.name })
  if (!ctx.hub.features(machineId).includes('isolatedWorkspace')) {
    return fail('conflict', '{bot} 所在电脑的共工客户端版本过旧，升级后才能使用独立工作区', {
      bot: bot.name,
    })
  }
  return machineId
}

export async function listBotWorkspaces(
  ctx: Ctx,
  group: GroupRow,
  rawBotId: string,
  viewerUserId: string,
): Promise<BotWorkspacesDto> {
  const { bot, gb } = await requireGroupBot(ctx, group, rawBotId, viewerUserId, false)
  const isOwner = bot.ownerId === viewerUserId
  const machineId = onlineMachine(ctx, bot.machineId)
  const features = machineId ? ctx.hub.features(machineId) : []
  const [extras, rows] = await Promise.all([
    extraRepos(ctx, group.id),
    ctx.db
      .select()
      .from(workspaceInstances)
      .where(
        and(
          eq(workspaceInstances.groupId, group.id),
          eq(workspaceInstances.botId, bot.id),
          ne(workspaceInstances.state, 'removed'),
        ),
      )
      .orderBy(desc(workspaceInstances.updatedAt)),
  ])
  return {
    activeKind: gb.activeWorkspaceId ? 'isolated' : gb.workspaceKind === 'cd' ? 'cd' : 'managed',
    activeWorkspaceId: gb.activeWorkspaceId,
    bindingVersion: gb.bindingVersion,
    defaultManagedPath:
      isOwner && gb.workspaceKind === 'managed' && !gb.activeWorkspaceId ? gb.workspacePath : null,
    savedCdPath: isOwner ? gb.cdPath : null,
    hasSavedCd: Boolean(gb.cdPath),
    extraDirsSuspended: Boolean(gb.activeWorkspaceId && gb.extraDirs.length),
    sharedExtraRepos: extras.map((r) => ({
      id: r.id,
      url: publicRepoUrl(r.url),
      branch: r.branch,
      localPath: isOwner ? (gb.repoPaths[r.id] ?? null) : null,
    })),
    instances: rows.map((r) => instanceDto(r, { isOwner, activeWorkspaceId: gb.activeWorkspaceId })),
    capabilities: {
      worktreeSubmoduleGuard: features.includes('worktreeSubmoduleGuard'),
      isolatedWorkspace: features.includes('isolatedWorkspace'),
    },
  }
}

export async function createWorkspaceInstance(
  ctx: Ctx,
  o: {
    userId: string
    group: GroupRow
    rawBotId: string
    body: {
      sourceKind: 'group_repo' | 'local_path'
      localPath?: string | null
      baseRef: string
      branch: string
      newBranch: boolean
      allowNetwork?: boolean
      autoSwitch?: boolean
      force?: boolean
      requestId: string
    }
  },
): Promise<WorkspaceInstanceDto> {
  const { bot, gb } = await requireGroupBot(ctx, o.group, o.rawBotId, o.userId, true)
  if (o.group.mode !== 'partition') return fail('conflict', '强制同步群只能使用托管工作区')
  const machineId = requireIsolatedMachine(ctx, bot)
  const [dupReq] = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.machineId, machineId),
        eq(workspaceInstances.groupId, o.group.id),
        eq(workspaceInstances.botId, bot.id),
        eq(workspaceInstances.requestId, o.body.requestId),
      ),
    )
  if (dupReq) {
    return instanceDto(dupReq, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
  }

  let repo = null as Awaited<ReturnType<typeof currentRepo>>
  let sourceRepoKey: string | null = null
  let sourcePath: string | null = null
  if (o.body.sourceKind === 'group_repo') {
    repo = await currentRepo(ctx, o.group.id, bot.id)
    if (!repo) return fail('conflict', '该群未绑定仓库')
    sourceRepoKey = repoKey(repo.url) ?? null
  } else {
    const lp = o.body.localPath?.trim()
    if (!lp || !ABSOLUTE.test(lp)) return fail('invalid', '需要本机绝对路径')
    if (await isProtectedInstanceOrManagedPath(ctx.db, machineId, lp)) {
      return fail('conflict', '不能从共工托管工作区或独立工作区目录再派生独立工作区')
    }
    if (repoPathsOverlap(gb.repoPaths, lp)) {
      return fail('conflict', '所选本机目录与群内附加仓库本地路径存在重叠')
    }
    sourcePath = norm(lp)
  }

  const existing = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.groupId, o.group.id),
        eq(workspaceInstances.botId, bot.id),
        ne(workspaceInstances.state, 'removed'),
      ),
    )
  if (existing.some((r) => r.state === 'preparing' || r.state === 'verifying')) {
    return fail('conflict', '当前已有独立工作区正在准备中，请等待完成或先取消')
  }
  const sameBranch = existing.find((r) => {
    if (r.branch !== o.body.branch) return false
    if (o.body.sourceKind === 'local_path')
      return r.sourceKind === 'local_path' && r.sourcePath === sourcePath
    return r.sourceKind === 'group_repo' && r.repoKey === sourceRepoKey
  })
  if (sameBranch && !o.body.force) {
    return fail('conflict', '已存在同分支的独立工作区，请更换分支或选择强制重建')
  }

  const allowNetwork = o.body.allowNetwork ?? true
  const autoSwitch = o.body.autoSwitch ?? false
  const [created] = await ctx.db
    .insert(workspaceInstances)
    .values({
      machineId,
      groupId: o.group.id,
      botId: bot.id,
      repoKey: sourceRepoKey,
      sourceKind: o.body.sourceKind,
      sourcePath,
      baseRef: o.body.baseRef,
      branch: o.body.branch,
      newBranch: o.body.newBranch,
      state: 'preparing',
      requestId: o.body.requestId,
      attempt: 1,
      revision: 0,
      allowNetwork,
      autoSwitch,
      autoSwitchBindingVersion: autoSwitch ? gb.bindingVersion : null,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    })
    .returning()
  if (!created) return fail('conflict', '创建独立工作区记录失败')

  const allowWorktree =
    o.body.sourceKind === 'group_repo' ? await canUseWorktree(ctx, o.group.id, bot.id, { machineId }) : true
  ctx.hub.send(machineId, {
    t: 'workspace.instance.create',
    requestId: o.body.requestId,
    workspaceId: created.id,
    groupId: o.group.id,
    botId: bot.id,
    sourceKind: o.body.sourceKind,
    repo,
    localPath: sourcePath,
    baseRef: o.body.baseRef,
    branch: o.body.branch,
    newBranch: o.body.newBranch,
    allowWorktree,
    allowNetwork,
    force: Boolean(o.body.force),
    attempt: 1,
    names: { group: o.group.name, bot: bot.name },
  })
  await audit(ctx, {
    category: 'run',
    actorUserId: o.userId,
    groupId: o.group.id,
    action: 'workspace.instance.create',
    detail: {
      botId: bot.id,
      workspaceId: created.id,
      branch: created.branch,
      sourceKind: created.sourceKind,
    },
  })
  await publishInstance(ctx, created, gb.activeWorkspaceId)
  return instanceDto(created, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
}

export async function retryWorkspaceInstance(
  ctx: Ctx,
  o: {
    userId: string
    group: GroupRow
    rawBotId: string
    workspaceId: string
    body: { allowNetwork?: boolean; autoSwitch?: boolean }
  },
): Promise<WorkspaceInstanceDto> {
  const { bot, gb } = await requireGroupBot(ctx, o.group, o.rawBotId, o.userId, true)
  const machineId = requireIsolatedMachine(ctx, bot)
  const wsId = idParam(o.workspaceId, '独立工作区不存在')
  const rows = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.groupId, o.group.id),
        eq(workspaceInstances.botId, bot.id),
        ne(workspaceInstances.state, 'removed'),
      ),
    )
  const row = rows.find((r) => r.id === wsId)
  if (!row) return fail('not_found', '独立工作区不存在')
  if (row.state !== 'attention') return fail('conflict', '仅需处理状态的独立工作区支持重试')
  if (rows.some((r) => r.id !== row.id && (r.state === 'preparing' || r.state === 'verifying'))) {
    return fail('conflict', '当前已有独立工作区正在准备中')
  }
  const allowNetwork = o.body.allowNetwork ?? row.allowNetwork
  const autoSwitch = o.body.autoSwitch ?? row.autoSwitch
  const nextAttempt = row.attempt + 1
  const [updated] = await ctx.db
    .update(workspaceInstances)
    .set({
      state: 'preparing',
      attempt: nextAttempt,
      revision: 0,
      allowNetwork,
      autoSwitch,
      autoSwitchBindingVersion: autoSwitch ? gb.bindingVersion : null,
      error: null,
      errorCode: null,
      updatedAt: ctx.now(),
    })
    .where(and(eq(workspaceInstances.id, row.id), eq(workspaceInstances.attempt, row.attempt)))
    .returning()
  if (!updated) return fail('conflict', '工作区状态已变化，请重试')

  const repo = row.sourceKind === 'group_repo' ? await currentRepo(ctx, o.group.id, bot.id) : null
  ctx.hub.send(machineId, {
    t: 'workspace.instance.retry',
    requestId: randomUUID(),
    workspaceId: updated.id,
    groupId: o.group.id,
    botId: bot.id,
    repo,
    attempt: nextAttempt,
    allowNetwork,
  })
  await publishInstance(ctx, updated, gb.activeWorkspaceId)
  return instanceDto(updated, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
}

export async function cancelWorkspaceInstance(
  ctx: Ctx,
  o: { userId: string; group: GroupRow; rawBotId: string; workspaceId: string },
): Promise<WorkspaceInstanceDto> {
  const { bot, gb } = await requireGroupBot(ctx, o.group, o.rawBotId, o.userId, true)
  const machineId = requireIsolatedMachine(ctx, bot)
  const wsId = idParam(o.workspaceId, '独立工作区不存在')
  const [row] = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.id, wsId),
        eq(workspaceInstances.groupId, o.group.id),
        eq(workspaceInstances.botId, bot.id),
      ),
    )
  if (!row) return fail('not_found', '独立工作区不存在')
  if (row.state !== 'preparing' && row.state !== 'verifying') {
    return fail('conflict', '当前工作区未在准备中，无法取消')
  }
  const waiterKey = `${row.id}:${row.attempt}`
  const settled = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cancelWaiters.delete(waiterKey)
      resolve()
    }, CANCEL_WAIT_MS)
    cancelWaiters.set(waiterKey, () => {
      clearTimeout(timer)
      cancelWaiters.delete(waiterKey)
      resolve()
    })
  })
  ctx.hub.send(machineId, {
    t: 'workspace.instance.cancel',
    requestId: randomUUID(),
    workspaceId: row.id,
    groupId: o.group.id,
    botId: bot.id,
  })
  await settled
  const [latest] = await ctx.db.select().from(workspaceInstances).where(eq(workspaceInstances.id, row.id))
  return instanceDto(latest ?? row, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
}

export async function switchWorkspace(
  ctx: Ctx,
  o: {
    userId: string
    group: GroupRow
    rawBotId: string
    body: {
      targetKind: 'isolated' | 'managed' | 'cd'
      workspaceId?: string | null
      cdPath?: string | null
      expectedBindingVersion: number
      confirmSharedExtraRepos?: boolean
      requestId?: string
    }
  },
): Promise<BotWorkspacesDto> {
  const { bot, gb } = await requireGroupBot(ctx, o.group, o.rawBotId, o.userId, true)
  if (o.group.mode !== 'partition') return fail('conflict', '强制同步群只能使用托管工作区')
  const machineId = onlineMachine(ctx, bot.machineId)
  if (!machineId) return fail('conflict', '{bot} 离线，无法切换工作区', { bot: bot.name })

  await performWorkspaceSwitch(ctx, {
    actorUserId: o.userId,
    group: o.group,
    bot,
    gb,
    machineId,
    targetKind: o.body.targetKind,
    workspaceId: o.body.workspaceId ?? null,
    cdPath: o.body.cdPath ?? null,
    expectedBindingVersion: o.body.expectedBindingVersion,
    confirmSharedExtraRepos: Boolean(o.body.confirmSharedExtraRepos),
  })
  return listBotWorkspaces(ctx, o.group, bot.id, o.userId)
}

async function performWorkspaceSwitch(
  ctx: Ctx,
  o: {
    actorUserId: string
    group: GroupRow
    bot: BotRow
    gb: typeof groupBots.$inferSelect
    machineId: string
    targetKind: 'isolated' | 'managed' | 'cd'
    workspaceId: string | null
    cdPath: string | null
    expectedBindingVersion: number
    confirmSharedExtraRepos: boolean
    isAutoSwitch?: boolean
  },
) {
  if (o.gb.bindingVersion !== o.expectedBindingVersion) {
    return fail('conflict', '工作区绑定已发生变化，请刷新后再试')
  }
  const [blocking] = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.botId, o.bot.id), or(inArray(runs.status, UNFINISHED), eq(runs.finalizing, true))))
    .limit(1)
  if (blocking) {
    return fail('conflict', '{bot} 当前正在运行或收尾，等运行结束后再切换工作区', { bot: o.bot.name })
  }

  let leaseId: string | null = null
  let bindGit: ReturnType<typeof GitStatus.parse> | null = null
  let targetInstance: InstanceRow | null = null
  let resolvedCdPath: string | null = null

  if (o.targetKind === 'isolated') {
    if (!ctx.hub.features(o.machineId).includes('isolatedWorkspace')) {
      return fail('conflict', '{bot} 所在电脑的共工客户端版本过旧，升级后才能使用独立工作区', {
        bot: o.bot.name,
      })
    }
    const wsId = o.workspaceId
      ? idParam(o.workspaceId, '独立工作区不存在')
      : fail('invalid', '缺少目标工作区 ID')
    const [inst] = await ctx.db
      .select()
      .from(workspaceInstances)
      .where(
        and(
          eq(workspaceInstances.id, wsId),
          eq(workspaceInstances.groupId, o.group.id),
          eq(workspaceInstances.botId, o.bot.id),
        ),
      )
    if (!inst || inst.state === 'removed') return fail('not_found', '独立工作区不存在')
    if (inst.state !== 'ready') return fail('conflict', '仅已就绪且完成子模块校验的工作区可切换')
    if (repoPathsOverlap(o.gb.repoPaths, inst.path, inst.sourcePath)) {
      return fail('conflict', '共享附加仓库本地路径与目标独立工作区冲突，请先调整后再切换')
    }
    const extras = await extraRepos(ctx, o.group.id)
    if (extras.length > 0 && !o.confirmSharedExtraRepos) {
      return fail('conflict', '当前群包含共享附加仓库，请确认后继续切换到独立工作区')
    }
    const requestedLeaseId = randomUUID()
    const chk = await ctx.hub.request(
      o.machineId,
      {
        t: 'workspace.instance.bindCheck',
        requestId: randomUUID(),
        workspaceId: inst.id,
        groupId: o.group.id,
        botId: o.bot.id,
        leaseId: requestedLeaseId,
        ttlMs: RPC_TIMEOUT_MS,
      },
      'workspace.instance.bindCheck.result',
      RPC_TIMEOUT_MS,
    )
    if (!chk) return fail('conflict', '{bot} 未响应工作区切换校验，请稍后重试', { bot: o.bot.name })
    if (!chk.ok) {
      if (chk.error) throw new HttpError('conflict', translateKnown(chk.error))
      return fail('conflict', '工作区未就绪或校验未通过，无法切换')
    }
    leaseId = chk.leaseId
    bindGit = chk.instance?.git ? GitStatus.parse(chk.instance.git) : null
    targetInstance = inst
  } else if (o.targetKind === 'cd') {
    const candidate = (o.cdPath?.trim() || o.gb.cdPath) ?? null
    if (!candidate || !ABSOLUTE.test(candidate)) return fail('invalid', '需要本机绝对路径')
    if (await isProtectedInstancePath(ctx.db, o.machineId, candidate)) {
      return fail('conflict', '不能将共工托管目录或独立工作区目录绑定为本机工作区')
    }
    if (repoPathsOverlap(o.gb.repoPaths, candidate)) {
      return fail('conflict', '所选本机目录与群内附加仓库本地路径重叠')
    }
    resolvedCdPath = norm(candidate)
  }

  let updatedGb: typeof groupBots.$inferSelect | undefined
  try {
    updatedGb = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${o.bot.id}))`)
      const [gbNow] = await tx
        .select()
        .from(groupBots)
        .where(and(eq(groupBots.groupId, o.group.id), eq(groupBots.botId, o.bot.id)))
      if (!gbNow || gbNow.bindingVersion !== o.expectedBindingVersion) {
        return fail('conflict', '工作区绑定已发生变化，请刷新后再试')
      }
      const [busyRun] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(and(eq(runs.botId, o.bot.id), or(inArray(runs.status, UNFINISHED), eq(runs.finalizing, true))))
        .limit(1)
      if (busyRun) {
        return fail('conflict', '{bot} 当前正在运行或收尾，等运行结束后再切换工作区', {
          bot: o.bot.name,
        })
      }
      if (targetInstance) {
        const [freshInst] = await tx
          .select({ state: workspaceInstances.state })
          .from(workspaceInstances)
          .where(eq(workspaceInstances.id, targetInstance.id))
        if (freshInst?.state !== 'ready') return fail('conflict', '工作区状态已变更，无法切换')
      }
      const nextVersion = gbNow.bindingVersion + 1
      const patch =
        targetInstance !== null
          ? {
              activeWorkspaceId: targetInstance.id,
              bindingVersion: nextVersion,
              workspaceState: 'ready',
              workspacePath: targetInstance.path,
              workspaceError: null,
              workspaceReason: null,
              gitStatus: (bindGit ?? targetInstance.gitStatus) as typeof groupBots.$inferInsert.gitStatus,
              ...RESET_SESSION,
              newSessionReason: 'config_changed',
            }
          : o.targetKind === 'managed'
            ? {
                activeWorkspaceId: null,
                workspaceKind: 'managed',
                bindingVersion: nextVersion,
                ...RESET_SESSION,
                newSessionReason: 'config_changed',
              }
            : {
                activeWorkspaceId: null,
                workspaceKind: 'cd',
                cdPath: resolvedCdPath,
                workspacePath: resolvedCdPath,
                workspaceState: 'ready',
                workspaceError: null,
                workspaceReason: null,
                bindingVersion: nextVersion,
                ...RESET_SESSION,
                newSessionReason: 'config_changed',
              }
      const [row] = await tx
        .update(groupBots)
        .set(patch)
        .where(and(eq(groupBots.groupId, o.group.id), eq(groupBots.botId, o.bot.id)))
        .returning()
      if (!row) return fail('not_found', '该 Bot 不在群内')

      await tx
        .update(threadSessions)
        .set({ sessionId: null, newSessionReason: 'config_changed', updatedAt: ctx.now() })
        .where(
          and(
            eq(threadSessions.botId, o.bot.id),
            inArray(
              threadSessions.rootMessageId,
              tx.select({ id: messages.id }).from(messages).where(eq(messages.groupId, o.group.id)),
            ),
          ),
        )
      return row
    })
  } finally {
    if (leaseId && targetInstance) {
      ctx.hub.send(o.machineId, {
        t: 'workspace.instance.bindRelease',
        leaseId,
      })
    }
  }

  await audit(ctx, {
    category: 'run',
    actorUserId: o.actorUserId,
    groupId: o.group.id,
    action: 'workspace.switch',
    detail: {
      botId: o.bot.id,
      targetKind: o.targetKind,
      workspaceId: targetInstance?.id ?? null,
      bindingVersion: updatedGb.bindingVersion,
      autoSwitch: Boolean(o.isAutoSwitch),
    },
  })
  await publishBotState(ctx, updatedGb)
  if (o.targetKind === 'managed') {
    const { ensureWorkspace } = await import('./provision.js')
    await ensureWorkspace(ctx, o.group.id, o.bot)
  } else if (o.targetKind === 'cd' && resolvedCdPath && o.cdPath) {
    const { requestCd } = await import('./provision.js')
    await requestCd(ctx, { groupId: o.group.id, botId: o.bot.id, path: resolvedCdPath })
  } else if (targetInstance) {
    await publishInstance(ctx, targetInstance, targetInstance.id)
    await postEvent(ctx, o.group.id, '{bot} · 已切换工作区（{label}），下次将开启新会话', {
      bot: o.bot.name,
      label: targetInstance.branch,
    })
  }
  await schedule(ctx, o.bot.id)
}

export async function removeWorkspaceInstance(
  ctx: Ctx,
  o: { userId: string; group: GroupRow; rawBotId: string; workspaceId: string; restore: boolean },
): Promise<WorkspaceInstanceDto> {
  const { bot, gb } = await requireGroupBot(ctx, o.group, o.rawBotId, o.userId, true)
  const machineId = requireIsolatedMachine(ctx, bot)
  const wsId = idParam(o.workspaceId, '独立工作区不存在')
  const [row] = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.id, wsId),
        eq(workspaceInstances.groupId, o.group.id),
        eq(workspaceInstances.botId, bot.id),
      ),
    )
  if (!row) return fail('not_found', '独立工作区不存在')
  if (gb.activeWorkspaceId === row.id) return fail('conflict', '当前正在使用的独立工作区不能从列表移除')
  if (row.state === 'preparing' || row.state === 'verifying') {
    return fail('conflict', '正在准备中的工作区不能移除，请先取消')
  }
  if (!o.restore && row.state === 'removed') {
    return instanceDto(row, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
  }
  if (o.restore && row.state !== 'removed') {
    return instanceDto(row, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
  }

  const res = await ctx.hub.request(
    machineId,
    {
      t: 'workspace.instance.remove',
      requestId: randomUUID(),
      workspaceId: row.id,
      groupId: o.group.id,
      botId: bot.id,
      restore: o.restore,
    },
    'workspace.instance.remove.result',
    RPC_TIMEOUT_MS,
  )
  if (!res) return fail('conflict', '{name} 未响应，请稍后重试', { name: bot.name })
  if (res.error || !res.instance) {
    if (res.error) throw new HttpError('conflict', translateKnown(res.error))
    return fail('conflict', o.restore ? '恢复工作区失败' : '移除工作区失败')
  }

  const [updated] = await ctx.db
    .update(workspaceInstances)
    .set({
      state: res.instance.state,
      revision: Math.max(row.revision, res.instance.revision),
      error: res.instance.error,
      errorCode: res.instance.errorCode,
      updatedAt: ctx.now(),
    })
    .where(eq(workspaceInstances.id, row.id))
    .returning()
  const finalRow = updated ?? row
  await publishInstance(ctx, finalRow, gb.activeWorkspaceId)
  return instanceDto(finalRow, { isOwner: true, activeWorkspaceId: gb.activeWorkspaceId })
}

async function applyInstanceRecord(
  ctx: Ctx,
  machineId: string,
  msg: { groupId: string; botId: string; instance: WorkspaceInstanceRecord },
  allowAutoSwitch: boolean,
) {
  const rec = msg.instance
  const [row] = await ctx.db
    .select()
    .from(workspaceInstances)
    .where(
      and(
        eq(workspaceInstances.id, rec.workspaceId),
        eq(workspaceInstances.machineId, machineId),
        eq(workspaceInstances.groupId, msg.groupId),
        eq(workspaceInstances.botId, msg.botId),
      ),
    )
  if (!row || row.state === 'removed') return
  const newer = rec.attempt > row.attempt || (rec.attempt === row.attempt && rec.revision > row.revision)
  if (!newer) return

  const [updated] = await ctx.db
    .update(workspaceInstances)
    .set({
      repoKey: rec.repoKey ?? row.repoKey,
      sourcePath: rec.sourcePath ?? row.sourcePath,
      path: rec.path ?? row.path,
      targetCommit: rec.targetCommit,
      backing: rec.backing,
      state: rec.state,
      attempt: rec.attempt,
      revision: rec.revision,
      verifiedTop: rec.verifiedTop,
      totalTop: rec.totalTop,
      failures: rec.failures,
      gitStatus: rec.git as InstanceRow['gitStatus'],
      error: rec.error,
      errorCode: rec.errorCode,
      allowNetwork: rec.allowNetwork,
      updatedAt: ctx.now(),
    })
    .where(
      and(
        eq(workspaceInstances.id, row.id),
        or(
          sql`${workspaceInstances.attempt} < ${rec.attempt}`,
          and(
            eq(workspaceInstances.attempt, rec.attempt),
            sql`${workspaceInstances.revision} < ${rec.revision}`,
          ),
        ),
      ),
    )
    .returning()
  if (!updated) return

  if (updated.state !== 'preparing' && updated.state !== 'verifying') {
    cancelWaiters.get(`${updated.id}:${updated.attempt}`)?.()
  }

  const [gb] = await ctx.db
    .select()
    .from(groupBots)
    .where(and(eq(groupBots.groupId, msg.groupId), eq(groupBots.botId, msg.botId)))

  if (gb?.activeWorkspaceId === updated.id && rec.git) {
    await ctx.db
      .update(groupBots)
      .set({ gitStatus: rec.git as typeof groupBots.$inferInsert.gitStatus })
      .where(and(eq(groupBots.groupId, msg.groupId), eq(groupBots.botId, msg.botId)))
  }

  await publishInstance(ctx, updated, gb?.activeWorkspaceId ?? null)

  if (allowAutoSwitch && updated.state === 'ready' && updated.autoSwitch) {
    const [claimed] = await ctx.db
      .update(workspaceInstances)
      .set({ autoSwitch: false, updatedAt: ctx.now() })
      .where(and(eq(workspaceInstances.id, updated.id), eq(workspaceInstances.autoSwitch, true)))
      .returning()
    if (!claimed || !gb) return
    const [[group], [bot]] = await Promise.all([
      ctx.db.select().from(groups).where(eq(groups.id, updated.groupId)),
      ctx.db.select().from(bots).where(eq(bots.id, updated.botId)),
    ])
    if (!group || !bot || group.mode !== 'partition' || bot.deletedAt) return
    const expected = updated.autoSwitchBindingVersion ?? gb.bindingVersion
    await performWorkspaceSwitch(ctx, {
      actorUserId: bot.ownerId,
      group,
      bot,
      gb,
      machineId,
      targetKind: 'isolated',
      workspaceId: updated.id,
      cdPath: null,
      expectedBindingVersion: expected,
      confirmSharedExtraRepos: true,
      isAutoSwitch: true,
    }).catch((err) => {
      console.warn('workspace autoSwitch skipped:', err instanceof Error ? err.message : err)
    })
  }
}

export async function onInstanceState(
  ctx: Ctx,
  machineId: string,
  msg: Extract<DaemonToServer, { t: 'workspace.instance.state' }>,
) {
  await applyInstanceRecord(
    ctx,
    machineId,
    { groupId: msg.instance.groupId, botId: msg.instance.botId, instance: msg.instance },
    true,
  )
}

export async function reconcileMachineInstances(ctx: Ctx, machineId: string) {
  if (!ctx.hub.features(machineId).includes('isolatedWorkspace')) return
  const res = await ctx.hub.request(
    machineId,
    { t: 'workspace.instance.list', requestId: randomUUID() },
    'workspace.instance.list.result',
    RPC_TIMEOUT_MS,
  )
  if (!res) return
  for (const inst of res.instances) {
    await applyInstanceRecord(
      ctx,
      machineId,
      { groupId: inst.groupId, botId: inst.botId, instance: inst },
      false,
    )
  }
}
