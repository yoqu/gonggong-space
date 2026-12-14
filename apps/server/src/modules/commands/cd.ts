import { type I18nParams, type ProtocolKey, repoKey, type WorkspaceState } from '@gonggong/protocol'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { bots, groupBots, messages, runs, threadSessions } from '../../db/schema.js'
import { postEvent } from '../messages/service.js'
import { isProtectedInstancePath } from '../repos/service.js'
import { UNFINISHED } from '../runs/dto.js'
import { ABSOLUTE, announceCd, requestCd } from '../workspaces/cd.js'
import { listDirs, setRepoPath } from '../workspaces/dirs.js'
import { extraRepos } from '../workspaces/provision.js'
import { publishBotState, RESET_SESSION } from '../workspaces/state.js'
import type { CommandHandler } from './registry.js'
import { targets } from './system.js'

/**
 * /cd @bot <absolute path> | --reset (plan D12): only the bot owner, only in partition groups. A clone of an extra repo
 * is used for that repo (群内多工作区 D7); any other path rebinds the main workspace.
 */
export const cd: CommandHandler = async (ctx, input) => {
  const { group, user, command, bots: inGroup } = input
  const thread = input.message.threadRootId
  const say = (key: ProtocolKey, params?: I18nParams) => postEvent(ctx, group.id, key, params, {}, thread)
  if (group.mode !== 'partition')
    return void (await say('/cd 仅分区模式可用；强制同步群里非托管工作区的 Bot 为「不参与」'))
  const picked = targets(input)
  const bot = picked[0]
  if (picked.length !== 1 || !bot || !command.args) {
    const example = (bot ?? inGroup[0])?.name ?? 'bot'
    return void (await say(
      '/cd 需要 @ 一个 Bot，如 /cd @{bot} /本机/绝对路径，或 /cd @{bot} --reset 回到托管',
      {
        bot: example,
      },
    ))
  }
  if (bot.ownerId !== user.id) return void (await say('只有 Bot 主人可以使用 /cd'))
  const reset = command.args === '--reset'
  if (!reset && !ABSOLUTE.test(command.args))
    return void (await say('/cd 需要本机绝对路径，如 /Users/me/code/repo'))
  const path = reset ? null : command.args
  if (path && (await isProtectedInstancePath(ctx.db, bot.machineId, path)))
    return void (await say('不能将共工托管目录或独立工作区目录作为 /cd 目录'))
  if (path && (await toExtraRepo(ctx, { groupId: group.id, user, bot, path }))) return
  const [gbCur] = await ctx.db
    .select({ activeWorkspaceId: groupBots.activeWorkspaceId, bindingVersion: groupBots.bindingVersion })
    .from(groupBots)
    .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))
  if (gbCur?.activeWorkspaceId) {
    const blocked = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${bot.id}))`)
      const [busyRun] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(and(eq(runs.botId, bot.id), or(inArray(runs.status, UNFINISHED), eq(runs.finalizing, true))))
        .limit(1)
      if (busyRun) return 'busy' as const
      const [updated] = await tx
        .update(groupBots)
        .set({
          activeWorkspaceId: null,
          bindingVersion: gbCur.bindingVersion + 1,
          ...RESET_SESSION,
          newSessionReason: 'config_changed',
        })
        .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))
        .returning()
      await tx
        .update(threadSessions)
        .set({ sessionId: null, newSessionReason: 'config_changed', updatedAt: ctx.now() })
        .where(
          and(
            eq(threadSessions.botId, bot.id),
            inArray(
              threadSessions.rootMessageId,
              tx.select({ id: messages.id }).from(messages).where(eq(messages.groupId, group.id)),
            ),
          ),
        )
      return updated
    })
    if (blocked === 'busy')
      return void (await say('{bot} 当前有正在执行或收尾的任务，完成后再执行 /cd', { bot: bot.name }))
    if (blocked) await publishBotState(ctx, blocked)
  }
  if (!(await requestCd(ctx, { groupId: group.id, botId: bot.id, path })))
    return void (await say('{bot} 离线，无法执行 /cd', { bot: bot.name }))
  await announceCd(ctx, { groupId: group.id, userId: user.id, bot, path, threadRootId: thread })
}

/** A clone of one of the group's extra repos is used for that repo; false when `path` is not one (or can't be told). */
async function toExtraRepo(
  ctx: Ctx,
  o: {
    groupId: string
    user: { name: string }
    bot: Parameters<CommandHandler>[1]['bots'][number]
    path: string
  },
) {
  const extras = await extraRepos(ctx, o.groupId)
  if (!extras.length) return false
  const dir = await listDirs(ctx, o.bot, o.path, '{name} 离线，无法浏览目录').catch(() => null)
  const repo =
    dir?.git && !dir.unusable
      ? extras.find((r) => dir.git?.remotes.some((u) => repoKey(u) === repoKey(r.url)))
      : undefined
  if (!repo) return false
  await setRepoPath(ctx, { groupId: o.groupId, user: o.user, bot: o.bot, repo, path: o.path })
  return true
}

/** Called by the workspaces module when the daemon answers a workspace.cd request; `reset` = the request had path null. */
export async function onCdResult(ctx: Ctx, result: WorkspaceState, reset: boolean, derived = false) {
  const [bot] = await ctx.db.select({ name: bots.name }).from(bots).where(eq(bots.id, result.botId))
  const params = { bot: bot?.name ?? '', error: result.error ?? { key: '未知错误' }, path: result.path ?? '' }
  await postEvent(
    ctx,
    result.groupId,
    result.state === 'failed'
      ? '{bot} 绑定工作区失败：{error}'
      : reset
        ? '✓ {bot} 已使用托管工作区'
        : derived
          ? '{bot} 已从本机仓库派生工作树：{path}'
          : '✓ {bot} 已绑定到 {path}（本机目录）',
    params,
  )
}
