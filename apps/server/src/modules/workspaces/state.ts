import {
  type ContextUsage,
  GitStatus,
  type GroupBotStateDto,
  protocolEn,
  type RepoAccessReason,
  type RepoSpec,
  type Tier,
  type WorkspaceSpec,
} from '@gonggong/protocol'
import { and, eq, inArray, isNotNull, isNull, ne, or, type SQL, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, groupRepos, workspaceInstances } from '../../db/schema.js'
import { en as serverEn } from '../../i18n/en.js'
import { type MessageKey, t } from '../../i18n/index.js'
import { memberIds } from '../messages/service.js'
import { refreshProviderState } from '../providers/state.js'

type Row = typeof groupBots.$inferSelect

const POSIX_ABS_PATH =
  /(?<![:/\w.-])\/(?:Users|home|var|private|tmp|opt|srv|root|mnt|Volumes|etc|usr|bin|lib|data)(?:\/[^\s，。；："'()（）]+)*|(?<![:/\w.-])\/(?:[^/\s，。；："'()（）]+\/)+[^\s，。；："'()（）]+/g
const WIN_ABS_PATH = /[A-Za-z]:\\[^\s，。；："'()（）]+/g

/** Masks machine-local filesystem paths in error/status text exposed to non-owners. */
export function sanitizeWorkspaceText(text: string | null): string | null {
  if (!text) return text
  return text.replace(WIN_ABS_PATH, '[本机路径]').replace(POSIX_ABS_PATH, '[本机路径]')
}

const botStateDto = (r: Row, opts?: { isOwner?: boolean }): GroupBotStateDto => {
  const isOwner = opts?.isOwner ?? true
  const localBound = r.workspaceKind === 'cd' || r.activeWorkspaceId !== null
  return {
    botId: r.botId,
    workspace: r.workspaceKind === 'cd' ? 'cd' : 'managed',
    state: r.workspaceState as GroupBotStateDto['state'],
    path: !isOwner && localBound ? null : r.workspacePath,
    // Parsed so statuses stored before `repos` existed gain its default.
    git: r.gitStatus ? GitStatus.parse(r.gitStatus) : null,
    error: isOwner ? r.workspaceError : sanitizeWorkspaceText(r.workspaceError),
    reason: r.workspaceState === 'failed' ? (r.workspaceReason as RepoAccessReason | null) : null,
    tier: r.tier as Tier | null,
    model: r.model,
    effort: r.effort,
    context: (r.contextUsage as ContextUsage | null) ?? null,
    extraDirs: isOwner ? r.extraDirs : [],
    repoPaths: isOwner ? r.repoPaths : {},
    ...(r.activeWorkspaceId !== null && { activeWorkspaceId: r.activeWorkspaceId }),
    ...((r.bindingVersion > 1 || r.activeWorkspaceId !== null) && { bindingVersion: r.bindingVersion }),
    ...(r.activeWorkspaceId !== null && r.extraDirs.length > 0 && { extraDirsSuspended: true }),
  }
}

export async function listBotStates(ctx: Ctx, groupId: string, viewerUserId?: string) {
  return (await botStatesOf(ctx, [groupId], viewerUserId)).get(groupId) ?? []
}

/** Bot states of several groups at once, by group id; groups without bots are absent. */
export async function botStatesOf(ctx: Ctx, groupIds: string[], viewerUserId?: string) {
  const out = new Map<string, GroupBotStateDto[]>()
  if (!groupIds.length) return out
  const rows = await ctx.db
    .select({ row: groupBots, ownerId: bots.ownerId })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(and(inArray(groupBots.groupId, groupIds), isNull(groupBots.removedAt)))
  for (const { row: r, ownerId } of rows) {
    const dto = botStateDto(r, viewerUserId ? { isOwner: ownerId === viewerUserId } : undefined)
    const list = out.get(r.groupId)
    if (list) list.push(dto)
    else out.set(r.groupId, [dto])
  }
  return out
}

/** Single write path for a (group, bot) workspace's state; pushes `group.botState` to the group's members. */
export async function updateBotState(
  ctx: Ctx,
  groupId: string,
  botId: string,
  patch: Partial<
    Pick<
      Row,
      | 'workspaceKind'
      | 'cdPath'
      | 'activeWorkspaceId'
      | 'bindingVersion'
      | 'workspaceState'
      | 'workspacePath'
      | 'workspaceError'
      | 'workspaceReason'
      | 'gitStatus'
      | 'tier'
      | 'model'
      | 'effort'
      | 'contextUsage'
      | 'extraDirs'
      | 'repoPaths'
      | 'sessionId'
      | 'newSessionReason'
    >
  >,
  where?: SQL,
) {
  const [row] = await ctx.db
    .update(groupBots)
    .set(patch)
    .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, botId), where))
    .returning()
  if (!row) return null
  return publishBotState(ctx, row)
}

/** Ends a (group, bot)'s session: the next turn opens a new one, so the old context occupancy no longer applies. */
export const RESET_SESSION = { sessionId: null, contextUsage: null } as const

/** Context occupancy arrives with every usage report: written and pushed only when it changed. */
export async function updateContextUsage(ctx: Ctx, groupId: string, botId: string, value: SQL) {
  const [row] = await ctx.db
    .update(groupBots)
    .set({ contextUsage: value })
    .where(
      and(
        eq(groupBots.groupId, groupId),
        eq(groupBots.botId, botId),
        sql`${groupBots.contextUsage} is distinct from ${value}`,
      ),
    )
    .returning()
  if (row) await publishBotState(ctx, row)
}

export async function publishBotState(ctx: Ctx, row: Row) {
  const [[bot], ids] = await Promise.all([
    ctx.db.select({ ownerId: bots.ownerId }).from(bots).where(eq(bots.id, row.botId)),
    memberIds(ctx, row.groupId),
  ])
  const ownerId = bot?.ownerId
  const ownerState = botStateDto(row, { isOwner: true })
  if (ownerId && ids.includes(ownerId)) {
    ctx.bus.publish([ownerId], { t: 'group.botState', groupId: row.groupId, state: ownerState })
  }
  const others = ownerId ? ids.filter((id) => id !== ownerId) : ids
  if (others.length) {
    ctx.bus.publish(others, {
      t: 'group.botState',
      groupId: row.groupId,
      state: botStateDto(row, { isOwner: false }),
    })
  }
  await refreshProviderState(ctx, row.groupId)
  return ownerState
}

/**
 * Groups where the bot's clone, directory binding, or isolated workspace is not ready yet (or daemon lacks support).
 * Repo-less managed workspaces need no daemon round trip and never wait.
 */
export async function unreadyGroups(
  db: Pick<Ctx['db'], 'selectDistinct'>,
  botId: string,
  hasIsolatedCapability = true,
) {
  const rows = await db
    .selectDistinct({ groupId: groupBots.groupId })
    .from(groupBots)
    .leftJoin(groupRepos, eq(groupRepos.groupId, groupBots.groupId))
    .leftJoin(workspaceInstances, eq(workspaceInstances.id, groupBots.activeWorkspaceId))
    .where(
      and(
        eq(groupBots.botId, botId),
        or(
          and(
            isNotNull(groupBots.activeWorkspaceId),
            hasIsolatedCapability
              ? or(isNull(workspaceInstances.id), ne(workspaceInstances.state, 'ready'))
              : sql`true`,
          ),
          and(
            isNull(groupBots.activeWorkspaceId),
            ne(groupBots.workspaceState, 'ready'),
            or(isNotNull(groupRepos.id), eq(groupBots.workspaceKind, 'cd')),
          ),
        ),
      ),
    )
  return new Set(rows.map((r) => r.groupId))
}

/**
 * Where a bot keeps the group's extra repos: managed clones go to the daemon as `extraRepos`, its local clones join its
 * own directories as `extraDirs` (what any daemon already gives the session). Paths of removed repos are ignored.
 * Personal `extraDirs` are temporarily suspended while an isolated workspace is active.
 */
export function splitExtras<T extends { id: string }>(
  extras: T[],
  gb: { extraDirs: string[]; repoPaths: Record<string, string>; activeWorkspaceId?: string | null },
  opts?: { suspendPersonalExtraDirs?: boolean },
) {
  const local = extras.flatMap((r) => (gb.repoPaths[r.id] ? [gb.repoPaths[r.id] as string] : []))
  const suspend = opts?.suspendPersonalExtraDirs ?? Boolean(gb.activeWorkspaceId)
  const personal = suspend ? [] : gb.extraDirs
  return {
    extraRepos: extras.filter((r) => !gb.repoPaths[r.id]),
    extraDirs: [...new Set([...personal, ...local])],
  }
}

/** Resolves effective workspace target for a (group, bot), isolating active instances from `/cd` and personal extraDirs. */
export async function resolveWorkspaceBinding(db: Pick<Ctx['db'], 'select'>, groupId: string, botId: string) {
  const [row] = await db
    .select({
      gb: groupBots,
      instance: workspaceInstances,
    })
    .from(groupBots)
    .leftJoin(workspaceInstances, eq(workspaceInstances.id, groupBots.activeWorkspaceId))
    .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, botId)))
  if (!row) return null
  const { gb, instance } = row
  const mode: 'isolated' | 'cd' | 'managed' = gb.activeWorkspaceId
    ? 'isolated'
    : gb.workspaceKind === 'cd'
      ? 'cd'
      : 'managed'
  const ready =
    mode === 'isolated' ? instance !== null && instance.state === 'ready' : gb.workspaceState === 'ready'
  const workspaceSpec = (o: {
    repo: WorkspaceSpec['repo']
    extras: RepoSpec[]
    extraReposField?: boolean
    extraDirsField?: boolean
    allowWorktree?: boolean
    protectBase?: boolean
  }): WorkspaceSpec => {
    const needExtras = Boolean(o.extraReposField || o.extraDirsField)
    const split = needExtras
      ? splitExtras(o.extras, gb, { suspendPersonalExtraDirs: mode === 'isolated' })
      : null
    return {
      repo: o.repo,
      cdPath: mode === 'isolated' ? null : gb.cdPath,
      ...(mode === 'isolated' && {
        workspaceId: gb.activeWorkspaceId,
        bindingVersion: gb.bindingVersion,
      }),
      ...(o.protectBase !== undefined && { protectBase: o.protectBase }),
      ...(o.allowWorktree !== undefined && { allowWorktree: o.allowWorktree }),
      ...(o.extraReposField && split && { extraRepos: split.extraRepos }),
      ...(o.extraDirsField && split && { extraDirs: split.extraDirs }),
    }
  }
  return { mode, gb, instance, ready, workspaceSpec }
}

/** Translates a known parameterless error string from the daemon; passes arbitrary stderr/text through untouched. */
export function translateKnown(err: string): string {
  if (err.includes('{')) return err
  if (Object.hasOwn(serverEn, err) || Object.hasOwn(protocolEn, err)) return t(err as MessageKey)
  return err
}

/** A (group, bot)'s own directories and local clones of extra repos. */
export async function botDirs(ctx: Pick<Ctx, 'db'>, groupId: string, botId: string) {
  const [gb] = await ctx.db
    .select({
      cdPath: groupBots.cdPath,
      extraDirs: groupBots.extraDirs,
      repoPaths: groupBots.repoPaths,
      activeWorkspaceId: groupBots.activeWorkspaceId,
      bindingVersion: groupBots.bindingVersion,
    })
    .from(groupBots)
    .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, botId)))
  return gb ?? { cdPath: null, extraDirs: [], repoPaths: {}, activeWorkspaceId: null, bindingVersion: 1 }
}
