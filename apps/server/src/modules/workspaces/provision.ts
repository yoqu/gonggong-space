import { randomUUID } from 'node:crypto'
import {
  type DaemonToServer,
  type GitProtocol,
  type GroupBotStateDto,
  type ProtocolKey,
  publicRepoUrl,
  type RepoAccessReason,
  type WorkspaceState,
} from '@gonggong/protocol'
import { and, asc, eq, isNull, lt, ne, notInArray, or } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, groupMembers, groupRepos, groups, machines, users } from '../../db/schema.js'
import { fail, HttpError } from '../../lib/errors.js'
import { inSharedDm } from '../bots/shares.js'
import { onCdResult } from '../commands/cd.js'
import { postEvent } from '../messages/service.js'
import { notify } from '../notifications/notify.js'
import { forgetLocalPath, isProtectedInstanceOrManagedPath, recordRepo } from '../repos/service.js'
import { schedule } from '../runs/scheduler.js'
import { autoAlign } from '../sync/switch.js'
import { onInstanceState, reconcileMachineInstances } from './instances.js'
import { botDirs, splitExtras, translateKnown, updateBotState } from './state.js'

type BotRef = { id: string; name: string; machineId: string | null }

/**
 * An ensure / cd request awaiting its daemon's answer. Only the latest request per (group, bot) is kept.
 * 'default' = a cd to the bot's default workspace made on join (plan W2–W4).
 */
interface Pending {
  kind: 'ensure' | 'cd' | 'default'
  machineId: string
  groupId: string
  botId: string
  /** The group's repo when sent; null for repo-less groups. */
  repoId: string | null
  /** ensure: the primary repo's workBranch when sent. */
  workBranch?: string | null
  /** ensure: the ids of the group's extra repos when sent. */
  extras?: string
  /** cd target; null = back to managed. */
  cdPath: string | null
  /** cd derives a linked worktree from `cdPath`; the daemon reports the derived path in workspace.state. */
  deriveWorktree?: boolean
  /** The request was part of the bot joining the group (event wording). */
  joined: boolean
}
const pendingMaps = new WeakMap<Ctx, Map<string, Pending>>()
const SKIP_RECONNECT = ['ready', 'unbound', 'confirm']

function pendingOf(ctx: Ctx) {
  let map = pendingMaps.get(ctx)
  if (!map) {
    map = new Map()
    pendingMaps.set(ctx, map)
  }
  return map
}

/** Registers a request about to be sent; returns its requestId. */
function track(ctx: Ctx, p: Pending) {
  const map = pendingOf(ctx)
  const requestId = randomUUID()
  for (const [id, active] of map) if (active.groupId === p.groupId && active.botId === p.botId) map.delete(id)
  map.set(requestId, p)
  return requestId
}

const forget = (ctx: Ctx, requestId: string) => pendingOf(ctx).delete(requestId)

/** Drops any in-flight ensure/cd request for `(groupId, botId)` (or every bot of `groupId`) when cleared without a replacement daemon request. */
export function cancelPendingWorkspace(ctx: Ctx, groupId: string, botId?: string) {
  const map = pendingMaps.get(ctx)
  if (!map) return
  for (const [id, active] of map) {
    if (active.groupId === groupId && (!botId || active.botId === botId)) map.delete(id)
  }
}

const MANAGED = {
  workspaceKind: 'managed',
  cdPath: null,
  workspacePath: null,
  gitStatus: null,
  workspaceError: null,
  workspaceReason: null,
} as const

/** Reasons that pause a bot: its machine cannot reach the repo (a missing branch is the group's problem). */
export const PAUSING: readonly RepoAccessReason[] = ['denied', 'network', 'timeout']
const REASON_TEXT: Record<RepoAccessReason, ProtocolKey> = {
  denied: '无权限或仓库不存在',
  branch_missing: '分支不存在',
  network: '网络或证书问题',
  timeout: '连接超时',
  worktree_broken: '工作区元数据损坏',
}
export const reasonText = (r: RepoAccessReason) => REASON_TEXT[r]

const joinedName = (bot: string, joined: boolean) => (joined ? { key: '{bot} 加入', params: { bot } } : bot)

const REPAIR_TIMEOUT_MS = 60_000

/** The group's main repo as sent to daemons; `protocol` is the bot owner's preference when a bot is given. */
export async function currentRepo(ctx: Ctx, groupId: string, botId?: string) {
  const [repo] = await ctx.db
    .select({
      id: groupRepos.id,
      url: groupRepos.url,
      branch: groupRepos.baseBranch,
      workBranch: groupRepos.workBranch,
    })
    .from(groupRepos)
    .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))
  if (!repo) return null
  return {
    id: repo.id,
    url: repo.url,
    branch: repo.branch,
    ...(repo.workBranch ? { workBranch: repo.workBranch } : {}),
    protocol: botId ? await ownerProtocol(ctx, botId) : ('auto' as const),
  }
}

/**
 * D1 Option C predicate: whether a managed workspace may use a shared bare cache + linked worktree.
 * Requires the daemon's `worktree` feature and excludes DMs/personal tasks where the bot's owner is not a member
 * (checked via `group_members` + `bots.ownerId`, never `bot_shares`, because a share may be revoked while it lives).
 */
export async function allowWorktreeFor(
  db: Pick<Ctx['db'], 'select'>,
  features: readonly string[],
  groupId: string,
  groupKind: string,
  botOwnerId: string,
): Promise<boolean> {
  if (!features.includes('worktree')) return false
  if (groupKind !== 'dm' && groupKind !== 'task') return true
  const [member] = await db
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, botOwnerId)))
    .limit(1)
  return !!member
}

/** Reusable D1 Option C check for callers with a `Ctx` and optional preloaded bot/group fields. */
export async function canUseWorktree(
  ctx: Pick<Ctx, 'db' | 'hub'>,
  groupId: string,
  botId: string,
  preloaded?: { groupKind?: string; machineId?: string | null; botOwnerId?: string },
): Promise<boolean> {
  let machineId = preloaded?.machineId
  let botOwnerId = preloaded?.botOwnerId
  if (machineId === undefined || botOwnerId === undefined) {
    const [bot] = await ctx.db
      .select({ machineId: bots.machineId, ownerId: bots.ownerId })
      .from(bots)
      .where(eq(bots.id, botId))
    if (!bot) return false
    machineId = bot.machineId
    botOwnerId = bot.ownerId
  }
  if (!machineId) return false
  const features = ctx.hub.features(machineId)
  if (!features.includes('worktree')) return false
  let groupKind = preloaded?.groupKind
  if (groupKind === undefined) {
    const [g] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, groupId))
    if (!g) return false
    groupKind = g.kind
  }
  return allowWorktreeFor(ctx.db, features, groupId, groupKind, botOwnerId)
}

/** The group's extra repos as sent to daemons, oldest first (see currentRepo). */
export async function extraRepos(ctx: Pick<Ctx, 'db'>, groupId: string, protocol: GitProtocol = 'auto') {
  const rows = await ctx.db
    .select({ id: groupRepos.id, url: groupRepos.url, branch: groupRepos.baseBranch })
    .from(groupRepos)
    .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, false)))
    .orderBy(asc(groupRepos.createdAt))
  return rows.map((r) => ({ ...r, protocol }))
}

async function ownerProtocol(ctx: Ctx, botId: string) {
  const [row] = await ctx.db
    .select({ protocol: users.gitProtocol })
    .from(bots)
    .innerJoin(users, eq(users.id, bots.ownerId))
    .where(eq(bots.id, botId))
  return (row?.protocol ?? 'auto') as GitProtocol
}

export const onlineMachine = (ctx: Ctx, machineId: string | null) =>
  machineId && ctx.hub.isOnline(machineId) ? machineId : null

async function ownerName(ctx: Ctx, botId: string) {
  const [row] = await ctx.db
    .select({ name: users.name })
    .from(bots)
    .innerJoin(users, eq(users.id, bots.ownerId))
    .where(eq(bots.id, botId))
  return row?.name ?? ''
}

/** What the daemon names the managed workspace's directory after when it first places it. */
async function workspaceNames(ctx: Ctx, groupId: string, botId: string) {
  const [row] = await ctx.db
    .select({ group: groups.name, bot: bots.name })
    .from(groups)
    .innerJoin(bots, eq(bots.id, botId))
    .where(eq(groups.id, groupId))
  return row
}

/** Asks the owner's daemon to validate a directory; false when the machine is offline. */
async function sendCd(
  ctx: Ctx,
  groupId: string,
  bot: { id: string; machineId: string | null },
  path: string | null,
  kind: 'cd' | 'default',
  joined = false,
  force = false,
  derive?: { deriveWorktree?: boolean; worktreeBranch?: string; copyEnv?: boolean },
) {
  const machineId = onlineMachine(ctx, bot.machineId)
  if (!machineId) return false
  const repo = await currentRepo(ctx, groupId, bot.id)
  const requestId = track(ctx, {
    kind,
    machineId,
    groupId,
    botId: bot.id,
    repoId: repo?.id ?? null,
    cdPath: path,
    deriveWorktree: !!derive?.deriveWorktree,
    joined,
  })
  const [names, allowWorktree] = await Promise.all([
    workspaceNames(ctx, groupId, bot.id),
    path === null ? canUseWorktree(ctx, groupId, bot.id, { machineId }) : Promise.resolve(undefined),
  ])
  const sent = ctx.hub.send(machineId, {
    t: 'workspace.cd',
    requestId,
    groupId,
    botId: bot.id,
    repo,
    path,
    force,
    names,
    ...(allowWorktree !== undefined && { allowWorktree }),
    ...(derive?.deriveWorktree && {
      deriveWorktree: true,
      ...(derive.worktreeBranch && { worktreeBranch: derive.worktreeBranch }),
      copyEnv: derive.copyEnv ?? true,
    }),
  })
  if (!sent) forget(ctx, requestId)
  return sent
}

/** An explicit /cd or workspace picker choice, including a return to the managed clone. */
export async function requestCd(
  ctx: Ctx,
  o: {
    groupId: string
    botId: string
    path: string | null
    force?: boolean
    deriveWorktree?: boolean
    worktreeBranch?: string
    copyEnv?: boolean
  },
) {
  const [bot] = await ctx.db.select({ machineId: bots.machineId }).from(bots).where(eq(bots.id, o.botId))
  return sendCd(
    ctx,
    o.groupId,
    { id: o.botId, machineId: bot?.machineId ?? null },
    o.path,
    'cd',
    false,
    o.force,
    o.deriveWorktree
      ? { deriveWorktree: true, worktreeBranch: o.worktreeBranch, copyEnv: o.copyEnv }
      : undefined,
  )
}

/**
 * Picks a joining bot's workspace (plan W2–W5). In a partition repo group a bot joining while its owner is online
 * waits in `confirm` for the owner to choose a managed clone or a local one; otherwise (owner offline, force sync,
 * a shared DM, a repo change) it starts on a managed clone. A local directory, even the default one, is the
 * owner's explicit choice (/cd or the picker), never shared implicitly. Repo-less
 * groups use the bot's default directory, validated by the owner's daemon; without one (or when it is refused) the bot
 * starts on a managed directory so the first @ runs, and its owner may change it from the chat. Also used after a
 * repo change. `chosen` is what the owner already picked while creating the group (a directory, or null for the
 * system's choice), so nothing is left to confirm.
 */
export async function joinWorkspace(
  ctx: Ctx,
  groupId: string,
  bot: BotRef,
  o: { joined: boolean; chosen?: string | null },
) {
  const lead = joinedName(bot.name, o.joined)
  if (o.chosen) return bindDefault(ctx, groupId, bot, o.chosen, lead, o.joined)
  if (await currentRepo(ctx, groupId)) {
    if (
      o.chosen === undefined &&
      o.joined &&
      onlineMachine(ctx, bot.machineId) &&
      (await confirmable(ctx, groupId, bot.id))
    ) {
      await updateBotState(ctx, groupId, bot.id, { ...MANAGED, workspaceState: 'confirm' })
      return void (await postEvent(
        ctx,
        groupId,
        '{bot} · 等待 {owner} 确认工作区：自动克隆或使用本机已有目录',
        {
          bot: lead,
          owner: await ownerName(ctx, bot.id),
        },
      ))
    }
    await updateBotState(ctx, groupId, bot.id, MANAGED)
    await postEvent(
      ctx,
      groupId,
      onlineMachine(ctx, bot.machineId)
        ? '{bot} · 使用托管工作区，等待所在电脑克隆…'
        : '{bot} · 所在电脑离线，上线后克隆托管工作区',
      { bot: lead },
    )
    return ensureWorkspace(ctx, groupId, bot)
  }
  // The owner's directories are theirs alone: a shared bot works apart in each DM opened with it.
  if (await inSharedDm(ctx, groupId, bot.id)) {
    await updateBotState(ctx, groupId, bot.id, MANAGED)
    await postEvent(ctx, groupId, '{bot} · 使用独立的托管工作区', { bot: lead })
    return ensureWorkspace(ctx, groupId, bot)
  }
  const [row] = await ctx.db.select({ path: bots.defaultWorkspace }).from(bots).where(eq(bots.id, bot.id))
  const path = row?.path
  if (!path) return adoptManaged(ctx, groupId, bot, lead)
  await bindDefault(ctx, groupId, bot, path, lead, o.joined)
}

/** Binds a local directory checked by the owner's daemon; a refusal falls back to a managed workspace. */
async function bindDefault(
  ctx: Ctx,
  groupId: string,
  bot: BotRef,
  path: string,
  lead: ReturnType<typeof joinedName>,
  joined: boolean,
) {
  await updateBotState(ctx, groupId, bot.id, {
    ...MANAGED,
    workspaceKind: 'cd',
    cdPath: path,
    workspaceState: 'pending',
  })
  if (!(await sendCd(ctx, groupId, bot, path, 'default', joined)))
    await postEvent(ctx, groupId, '{bot} · 所在电脑离线，上线后使用默认工作区', { bot: lead })
}

/**
 * Puts a bot without a usable directory on a managed one, ready at once in a repo-less group (the daemon makes it on
 * the first run). Also moves bots left `unbound` before managed became the default, when they are next @-ed.
 */
export async function adoptManaged(
  ctx: Ctx,
  groupId: string,
  bot: BotRef,
  name: ReturnType<typeof joinedName>,
  threadRootId: string | null = null,
) {
  await updateBotState(ctx, groupId, bot.id, MANAGED)
  await postEvent(ctx, groupId, '{bot} · 使用托管工作区，主人可在聊天区更换', { bot: name }, {}, threadRootId)
  await ensureWorkspace(ctx, groupId, bot)
}

/** Only partition groups may use a local directory, and a shared bot never touches its owner's directories. */
async function confirmable(ctx: Ctx, groupId: string, botId: string) {
  const [g] = await ctx.db.select({ mode: groups.mode }).from(groups).where(eq(groups.id, groupId))
  return g?.mode === 'partition' && !(await inSharedDm(ctx, groupId, botId))
}

async function onDefault(ctx: Ctx, req: Pending, msg: WorkspaceState, name: string) {
  if (msg.state === 'cloning') return
  if (msg.state === 'failed') {
    if (req.cdPath) await forgetLocalPath(ctx, req.machineId, req.cdPath)
    await updateBotState(ctx, msg.groupId, msg.botId, MANAGED)
    await postEvent(ctx, msg.groupId, '{bot} 默认工作区不可用：{error}，改用托管工作区', {
      bot: name,
      error: msg.error ?? { key: '未知错误' },
    })
    await ensureWorkspace(ctx, msg.groupId, { id: msg.botId, name, machineId: req.machineId })
    return schedule(ctx, msg.botId)
  }
  await updateBotState(ctx, msg.groupId, msg.botId, {
    workspaceKind: 'cd',
    cdPath: req.cdPath,
    workspaceState: 'ready',
    workspacePath: msg.path,
    gitStatus: msg.git,
    workspaceError: null,
    workspaceReason: null,
  })
  await rememberDir(ctx, req, msg)
  await postEvent(ctx, msg.groupId, '{bot} · 使用默认工作区 {path}（主人可改绑）', {
    bot: joinedName(name, req.joined),
    path: req.cdPath ?? '',
  })
  await schedule(ctx, msg.botId)
}

/**
 * Re-requests the managed workspace the owner chose, after its machine reconnected: repo-less groups are ready at once
 * (the daemon creates `_empty` on first run); otherwise the daemon is asked to clone.
 */
export async function ensureWorkspace(ctx: Ctx, groupId: string, bot: BotRef, reconnect = false) {
  const baseGuard = reconnect
    ? and(
        isNull(groupBots.activeWorkspaceId),
        notInArray(groupBots.workspaceState, SKIP_RECONNECT),
        or(isNull(groupBots.workspaceReason), ne(groupBots.workspaceReason, 'worktree_broken')),
      )
    : isNull(groupBots.activeWorkspaceId)
  const guard = baseGuard
  const [row] = await ctx.db
    .select({
      state: groupBots.workspaceState,
      reason: groupBots.workspaceReason,
      activeWorkspaceId: groupBots.activeWorkspaceId,
    })
    .from(groupBots)
    .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, bot.id)))
  if (!row || row.activeWorkspaceId) return
  if (reconnect && (SKIP_RECONNECT.includes(row.state) || row.reason === 'worktree_broken')) return
  const repo = await currentRepo(ctx, groupId, bot.id)
  if (!repo) {
    await updateBotState(ctx, groupId, bot.id, { workspaceState: 'ready' }, guard)
    return
  }
  const { extraRepos: extras } = splitExtras(
    await extraRepos(ctx, groupId, repo.protocol),
    await botDirs(ctx, groupId, bot.id),
  )
  const extrasKey = extras.map((r) => `${r.id}@${r.branch}`).join()
  const machineId = onlineMachine(ctx, bot.machineId)
  // Written before sending so a fast answer can't be overwritten by this state.
  const updated = await updateBotState(
    ctx,
    groupId,
    bot.id,
    { workspaceState: machineId ? 'cloning' : 'pending' },
    guard,
  )
  if (!updated || !machineId) return
  const map = pendingOf(ctx)
  const workBranch = repo.workBranch ?? null
  for (const [id, p] of map)
    if (p.kind === 'ensure' && p.groupId === groupId && p.botId === bot.id) {
      // Already asked on this connection (going offline clears pending): a reconnect catch-up can race a join.
      if (
        p.machineId === machineId &&
        p.repoId === repo.id &&
        p.extras === extrasKey &&
        (p.workBranch ?? null) === workBranch
      )
        return
      map.delete(id)
    }
  const requestId = track(ctx, {
    kind: 'ensure',
    machineId,
    groupId,
    botId: bot.id,
    repoId: repo.id,
    workBranch,
    extras: extrasKey,
    cdPath: null,
    joined: false,
  })
  const [names, allowWorktree] = await Promise.all([
    workspaceNames(ctx, groupId, bot.id),
    canUseWorktree(ctx, groupId, bot.id, { machineId }),
  ])
  const msg = {
    t: 'workspace.ensure' as const,
    requestId,
    groupId,
    botId: bot.id,
    repo,
    extraRepos: extras,
    names,
    allowWorktree,
  }
  if (!ctx.hub.send(machineId, msg)) {
    forget(ctx, requestId)
    await updateBotState(ctx, groupId, bot.id, { workspaceState: 'pending' }, guard)
  }
}

/** Repairs a broken linked worktree on the bot's daemon, updates `group_bots`, and broadcasts workspace state. */
export async function repairWorkspace(ctx: Ctx, groupId: string, botId: string): Promise<GroupBotStateDto> {
  const [bot] = await ctx.db
    .select({ id: bots.id, name: bots.name, machineId: bots.machineId })
    .from(bots)
    .where(and(eq(bots.id, botId), isNull(bots.deletedAt)))
  if (!bot) return fail('not_found', 'Bot 不存在')
  const repo = await currentRepo(ctx, groupId, bot.id)
  if (!repo) return fail('conflict', '该群未绑定仓库')
  const machineId = onlineMachine(ctx, bot.machineId)
  if (!machineId) return fail('conflict', '{bot} 离线，无法修复工作区', { bot: bot.name })
  if (!ctx.hub.features(machineId).includes('worktree'))
    return fail('conflict', '{bot} 所在电脑的共工客户端版本过旧，升级后才能修复工作区', { bot: bot.name })
  const names = await workspaceNames(ctx, groupId, bot.id)
  const res = await ctx.hub.request(
    machineId,
    {
      t: 'workspace.repair',
      requestId: randomUUID(),
      groupId,
      botId: bot.id,
      repo,
      ...(names && { names }),
    },
    'workspace.repair.result',
    REPAIR_TIMEOUT_MS,
  )
  if (!res) return fail('conflict', '{name} 未响应，请稍后重试', { name: bot.name })
  if (res.error) {
    await updateBotState(ctx, groupId, bot.id, {
      workspaceState: 'failed',
      workspaceError: res.error,
      workspaceReason: 'worktree_broken',
    })
    throw new HttpError('conflict', translateKnown(res.error))
  }
  const state = await updateBotState(ctx, groupId, bot.id, {
    workspaceState: 'ready',
    workspaceError: null,
    workspaceReason: null,
    ...(res.path ? { workspacePath: res.path } : {}),
    ...(res.git !== undefined ? { gitStatus: res.git } : {}),
  })
  if (!state) return fail('not_found', '该 Bot 不在群内')
  await schedule(ctx, bot.id)
  return state
}

/** Explicitly converts a clean standalone managed clone to a linked worktree on the bot's daemon. */
export async function migrateWorkspaceToWorktree(
  ctx: Ctx,
  groupId: string,
  botId: string,
): Promise<GroupBotStateDto> {
  const [bot] = await ctx.db
    .select({ id: bots.id, name: bots.name, machineId: bots.machineId })
    .from(bots)
    .where(and(eq(bots.id, botId), isNull(bots.deletedAt)))
  if (!bot) return fail('not_found', 'Bot 不存在')
  const repo = await currentRepo(ctx, groupId, bot.id)
  if (!repo) return fail('conflict', '该群未绑定仓库')
  const machineId = onlineMachine(ctx, bot.machineId)
  if (!machineId) return fail('conflict', '{bot} 离线，无法转为工作树', { bot: bot.name })
  const features = ctx.hub.features(machineId)
  if (!features.includes('worktree') || !features.includes('worktreeSubmoduleGuard'))
    return fail('conflict', '{bot} 所在电脑的共工客户端版本过旧，升级后才能使用工作树', { bot: bot.name })
  if (!(await canUseWorktree(ctx, groupId, bot.id, { machineId })))
    return fail('conflict', '当前群或私聊不支持共享工作树缓存')
  const names = await workspaceNames(ctx, groupId, bot.id)
  const res = await ctx.hub.request(
    machineId,
    {
      t: 'workspace.migrate',
      requestId: randomUUID(),
      groupId,
      botId: bot.id,
      repo,
      ...(names && { names }),
    },
    'workspace.migrate.result',
    REPAIR_TIMEOUT_MS,
  )
  if (!res) return fail('conflict', '{name} 未响应，请稍后重试', { name: bot.name })
  if (res.error) throw new HttpError('conflict', translateKnown(res.error))
  const state = await updateBotState(ctx, groupId, bot.id, {
    workspaceState: 'ready',
    workspaceError: null,
    workspaceReason: null,
    ...(res.path ? { workspacePath: res.path } : {}),
    ...(res.git !== undefined ? { gitStatus: res.git } : {}),
  })
  if (!state) return fail('not_found', '该 Bot 不在群内')
  await schedule(ctx, bot.id)
  return state
}

async function onState(ctx: Ctx, machineId: string, msg: WorkspaceState) {
  const req = msg.requestId ? pendingOf(ctx).get(msg.requestId) : undefined
  if (msg.requestId && !req) return
  if (req && (req.machineId !== machineId || req.groupId !== msg.groupId || req.botId !== msg.botId)) return
  const [row] = await ctx.db
    .select({
      groupKind: groups.kind,
      name: bots.name,
      ownerId: bots.ownerId,
      machineId: bots.machineId,
      kind: groupBots.workspaceKind,
      cdPath: groupBots.cdPath,
      state: groupBots.workspaceState,
      error: groupBots.workspaceError,
    })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .innerJoin(groups, eq(groups.id, groupBots.groupId))
    .where(
      and(
        eq(groupBots.groupId, msg.groupId),
        eq(groupBots.botId, msg.botId),
        eq(bots.machineId, machineId),
        isNull(groupBots.activeWorkspaceId),
        isNull(groupBots.removedAt),
        isNull(bots.deletedAt),
      ),
    )
  if (!row) return
  if (req && msg.state !== 'cloning') forget(ctx, msg.requestId as string)
  // Personal tasks pre-write `(workspaceKind = 'cd', cdPath)` before `requestCd` and clear it on `none`; ignore stale replies.
  if (row.groupKind === 'task' && req?.kind === 'cd' && (row.kind !== 'cd' || row.cdPath !== req.cdPath))
    return
  // Answers for the group's previous repo are stale.
  if (req && ((await currentRepo(ctx, msg.groupId))?.id ?? null) !== req.repoId) return
  if (req?.kind === 'default') return onDefault(ctx, req, msg, row.name)

  // A refused /cd leaves an already-ready or cloning workspace untouched, while an initial/pending or failed cd surfaces the failure so runs wait visibly and stay retryable.
  const boundCdPath = req?.deriveWorktree ? (msg.path ?? req.cdPath) : req?.cdPath
  const keepPreviousWorkspace =
    req?.kind === 'cd' &&
    !!req.cdPath &&
    msg.state !== 'ready' &&
    (row.state === 'ready' || row.state === 'cloning')
  if (!keepPreviousWorkspace)
    await updateBotState(ctx, msg.groupId, msg.botId, {
      workspaceState: msg.state,
      // A retry's `cloning` keeps the last error, so the same failure is not announced again.
      ...(msg.state !== 'cloning' && { workspaceError: msg.error }),
      workspaceReason: msg.state === 'failed' ? msg.reason : null,
      ...(msg.path && { workspacePath: msg.path }),
      ...(msg.state === 'ready' && { gitStatus: msg.git }),
      ...(req?.kind === 'cd' &&
        msg.state === 'ready' && { workspaceKind: boundCdPath ? 'cd' : 'managed', cdPath: boundCdPath }),
      ...(req?.kind === 'cd' &&
        req.cdPath &&
        msg.state !== 'ready' && { workspaceKind: 'cd', cdPath: req.cdPath }),
    })
  if (req?.kind === 'cd' && msg.state === 'ready') await rememberDir(ctx, req, msg)
  if (req?.kind === 'cd' && req.cdPath && msg.state === 'failed')
    await forgetLocalPath(ctx, machineId, req.cdPath)
  const sameCdFailure =
    req?.kind === 'cd' && msg.state === 'failed' && row.state === 'failed' && msg.error === row.error
  if (req?.kind === 'cd' && msg.state !== 'cloning' && !sameCdFailure)
    await onCdResult(ctx, msg, req.cdPath === null, !!req.deriveWorktree)
  // The daemon cancelled the superseded clone; a refused new directory must not leave a phantom clone in progress.
  if (req?.kind === 'cd' && req.cdPath && msg.state === 'failed' && row.state === 'cloning')
    await ensureWorkspace(ctx, msg.groupId, { id: msg.botId, name: row.name, machineId: row.machineId })
  if (req?.kind === 'ensure' && msg.state === 'ready')
    await postEvent(
      ctx,
      msg.groupId,
      msg.git?.backing === 'worktree' ? '{bot} · 已创建托管工作树' : '{bot} · 已克隆到托管工作区',
      { bot: row.name },
    )
  // A retry failing the same way (e.g. on every reconnect) is not announced again.
  if (req?.kind === 'ensure' && msg.state === 'failed' && msg.error !== row.error)
    await postEvent(ctx, msg.groupId, '{bot} 工作区创建失败：{error}', {
      bot: row.name,
      error: msg.error ?? { key: '未知错误' },
    })
  // Clones fail from ensure and from `/cd --reset` alike.
  if (msg.state === 'failed' && msg.reason && PAUSING.includes(msg.reason) && msg.error !== row.error)
    await notifyPaused(ctx, msg, row)
  if (msg.state === 'ready') {
    await autoAlign(ctx, msg.groupId, msg.botId)
    await schedule(ctx, msg.botId)
  }
}

async function isManagedOnMachine(ctx: Ctx, machineId: string, path: string) {
  if (await isProtectedInstanceOrManagedPath(ctx.db, machineId, path)) return true
  const [row] = await ctx.db
    .select({ groupId: groupBots.groupId })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(
      and(
        eq(bots.machineId, machineId),
        eq(groupBots.workspaceKind, 'managed'),
        eq(groupBots.workspacePath, path),
        isNull(groupBots.removedAt),
      ),
    )
    .limit(1)
  return !!row
}

/** A ready /cd directory: its remotes go to the repo history, and non-managed paths are remembered on this machine. */
async function rememberDir(ctx: Ctx, req: Pending, msg: WorkspaceState) {
  if (!req.cdPath) return
  const [bot] = await ctx.db
    .select({ ownerId: bots.ownerId, teamId: bots.teamId })
    .from(bots)
    .where(eq(bots.id, req.botId))
  if (!bot) return
  const managed = await isManagedOnMachine(ctx, req.machineId, req.cdPath)
  for (const url of msg.remotes)
    await recordRepo(ctx, {
      url,
      teamId: bot.teamId,
      userId: bot.ownerId,
      ...(managed ? {} : { machineId: req.machineId, path: req.cdPath }),
    })
}

async function notifyPaused(ctx: Ctx, msg: WorkspaceState, bot: { name: string; ownerId: string }) {
  const [group] = await ctx.db.select({ name: groups.name }).from(groups).where(eq(groups.id, msg.groupId))
  const repo = await currentRepo(ctx, msg.groupId)
  await notify(ctx, bot.ownerId, 'repo_access', {
    groupId: msg.groupId,
    groupName: group?.name ?? '',
    botId: msg.botId,
    botName: bot.name,
    repo: repo ? publicRepoUrl(repo.url) : '',
    reason: msg.reason ? reasonText(msg.reason) : '',
  })
}

/**
 * Workspaces not ready yet are (re)ensured whenever the owner's machine connects: managed clones, and default
 * directories that could not be checked while it was offline. Unbound and unconfirmed ones wait for their owner.
 */
async function onOnline(ctx: Ctx, machineId: string) {
  void reconcileMachineInstances(ctx, machineId).catch((err) =>
    console.warn('workspace instance reconcile:', err instanceof Error ? err.message : err),
  )
  const rows = await ctx.db
    .select({
      groupId: groupBots.groupId,
      groupKind: groups.kind,
      id: bots.id,
      name: bots.name,
      machineId: bots.machineId,
      cdPath: groupBots.cdPath,
      state: groupBots.workspaceState,
    })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .innerJoin(groups, eq(groups.id, groupBots.groupId))
    .innerJoin(machines, eq(machines.id, bots.machineId))
    .where(
      and(
        eq(bots.machineId, machineId),
        // Only recover workspaces that existed before this connection. Joining a bot during the hello handshake
        // belongs to its own workspace flow, not to reconnect recovery.
        lt(groupBots.addedAt, machines.lastSeenAt),
        isNull(groupBots.activeWorkspaceId),
        isNull(bots.deletedAt),
        isNull(groupBots.removedAt),
        isNull(groups.archivedAt),
        notInArray(groupBots.workspaceState, SKIP_RECONNECT),
        or(isNull(groupBots.workspaceReason), ne(groupBots.workspaceReason, 'worktree_broken')),
      ),
    )
  for (const { groupId, groupKind, cdPath, state, ...bot } of rows) {
    // A request already sent on this connection is still being answered by the daemon.
    if (
      [...pendingOf(ctx).values()].some(
        (p) => p.machineId === machineId && p.groupId === groupId && p.botId === bot.id,
      )
    )
      continue
    // The join flow may have asked the owner or selected a directory after the query above.
    const [current] = await ctx.db
      .select({
        state: groupBots.workspaceState,
        cdPath: groupBots.cdPath,
        reason: groupBots.workspaceReason,
        activeWorkspaceId: groupBots.activeWorkspaceId,
      })
      .from(groupBots)
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, bot.id)))
    if (
      !current ||
      current.activeWorkspaceId ||
      SKIP_RECONNECT.includes(current.state) ||
      current.reason === 'worktree_broken'
    )
      continue
    if ((groupKind === 'task' || current.state !== state) && current.cdPath)
      await requestCd(ctx, { groupId, botId: bot.id, path: current.cdPath })
    else if (cdPath) await sendCd(ctx, groupId, bot, cdPath, 'default')
    else await ensureWorkspace(ctx, groupId, bot, true)
  }
}

/** Wires daemon workspace reports and machine presence; handled in arrival order. Returns a drain-and-detach fn. */
export function startWorkspaceEngine(ctx: Ctx) {
  let chain = Promise.resolve()
  const enqueue = (job: () => Promise<void>) => {
    chain = chain.then(job).catch((err) => console.error('workspace engine:', err))
  }
  const onMessage = (machineId: string, msg: DaemonToServer) => {
    if (msg.t === 'workspace.state') enqueue(() => onState(ctx, machineId, msg))
    else if (msg.t === 'workspace.instance.state') enqueue(() => onInstanceState(ctx, machineId, msg))
  }
  const online = (machineId: string) => enqueue(() => onOnline(ctx, machineId))
  const offline = (machineId: string) => {
    const map = pendingOf(ctx)
    for (const [id, p] of map) if (p.machineId === machineId) map.delete(id)
  }
  ctx.hub.on('message', onMessage)
  ctx.hub.on('online', online)
  ctx.hub.on('offline', offline)
  return async () => {
    ctx.hub.off('message', onMessage)
    ctx.hub.off('online', online)
    ctx.hub.off('offline', offline)
    await chain
    pendingOf(ctx).clear()
  }
}
