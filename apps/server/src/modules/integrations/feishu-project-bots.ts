import type { FeishuProjectBotsDto, FeishuProjectDirsDto } from '@gonggong/protocol'
import { and, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { bots, feishuApps, groupBots, machineRepos, workspaceInstances } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { isManagedWorkspacePath } from '../repos/service.js'
import { listDirs } from '../workspaces/dirs.js'
import { onlineMachine } from '../workspaces/provision.js'
import { integrationTeam } from './tokens.js'

const RECENT_LIMIT = 10

/** Directories each bot worked in lately (its /cd choices, then clones known on its machine), newest first. */
async function recentWorkspaces(ctx: Ctx, list: { id: string; machineId: string | null }[]) {
  const ids = list.map((b) => b.id)
  const machineIds = [...new Set(list.flatMap((b) => (b.machineId ? [b.machineId] : [])))]
  const chosen = ids.length
    ? await ctx.db
        .select({ botId: groupBots.botId, path: groupBots.cdPath })
        .from(groupBots)
        .where(
          and(
            inArray(groupBots.botId, ids),
            eq(groupBots.workspaceKind, 'cd'),
            isNotNull(groupBots.cdPath),
            isNull(groupBots.removedAt),
          ),
        )
        .orderBy(desc(groupBots.addedAt))
    : []
  const known = machineIds.length
    ? await ctx.db
        .select({ machineId: machineRepos.machineId, path: machineRepos.path })
        .from(machineRepos)
        .where(inArray(machineRepos.machineId, machineIds))
        .orderBy(desc(machineRepos.seenAt))
    : []
  const instancePaths = machineIds.length
    ? await ctx.db
        .select({ machineId: workspaceInstances.machineId, path: workspaceInstances.path })
        .from(workspaceInstances)
        .where(and(inArray(workspaceInstances.machineId, machineIds), isNotNull(workspaceInstances.path)))
    : []
  const blocked = new Map<string, string[]>()
  for (const i of instancePaths) {
    if (!i.path) continue
    const list = blocked.get(i.machineId) ?? []
    list.push(i.path.replace(/(.)[\\/]+$/, '$1'))
    blocked.set(i.machineId, list)
  }
  return new Map(
    list.map((b) => {
      const inst = b.machineId ? (blocked.get(b.machineId) ?? []) : []
      const paths = [
        ...chosen.filter((r) => r.botId === b.id).map((r) => r.path as string),
        ...known.filter((r) => r.machineId === b.machineId).map((r) => r.path),
      ].filter((p) => {
        const norm = p.replace(/(.)[\\/]+$/, '$1')
        return (
          !isManagedWorkspacePath(norm) &&
          !inst.some((x) => norm === x || norm.startsWith(`${x}/`) || norm.startsWith(`${x}\\`))
        )
      })
      return [b.id, [...new Set(paths)].slice(0, RECENT_LIMIT)]
    }),
  )
}

/** The team's live bot by name (or id); one of another team reads as forbidden. */
async function teamBot(ctx: Ctx, teamId: string, nameOrId: string) {
  const match = isUuid(nameOrId)
    ? or(eq(bots.name, nameOrId), eq(bots.id, nameOrId))
    : eq(bots.name, nameOrId)
  const rows = await ctx.db
    .select({ id: bots.id, name: bots.name, teamId: bots.teamId, machineId: bots.machineId })
    .from(bots)
    .where(and(match, isNull(bots.deletedAt)))
  const mine = rows.find((r) => r.teamId === teamId)
  if (mine) return mine
  return rows.length ? fail('forbidden', '无权访问该 Bot') : fail('not_found', 'Bot 不存在或已删除')
}

/** The directory holding `path`; null at a filesystem root. */
export function parentOf(path: string) {
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path
  if (/^([A-Za-z]:)?[\\/]?$/.test(trimmed)) return null
  const at = trimmed.lastIndexOf(sep)
  if (at < 0) return null
  const head = trimmed.slice(0, at)
  return !head || /^[A-Za-z]:$/.test(head) ? `${head}${sep}` : head
}

const childOf = (dir: string, name: string) => {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`
}

/** Read-only views the 飞书项目 plugin uses to offer bots and their directories; same token and team as the chats call. */
export function feishuProjectBotRoutes(ctx: Ctx, app: FastifyInstance) {
  app.get('/api/integrations/feishu-project/bots', async (req): Promise<FeishuProjectBotsDto> => {
    const teamId = integrationTeam(ctx.config.feishuProjectTokens, req)
    const list = await ctx.db
      .select({
        id: bots.id,
        name: bots.name,
        machineId: bots.machineId,
        defaultWorkspace: bots.defaultWorkspace,
        appId: feishuApps.id,
      })
      .from(bots)
      .leftJoin(feishuApps, eq(feishuApps.botId, bots.id))
      .where(and(eq(bots.teamId, teamId), isNull(bots.deletedAt)))
      .orderBy(bots.name)
    const recent = await recentWorkspaces(ctx, list)
    return {
      bots: list.map((b) => ({
        id: b.id,
        name: b.name,
        online: !!onlineMachine(ctx, b.machineId),
        defaultWorkspace: b.defaultWorkspace,
        hasFeishuApp: b.appId !== null,
        recentWorkspaces: recent.get(b.id) ?? [],
      })),
    }
  })

  app.get<{ Params: { botName: string }; Querystring: { path?: string } }>(
    '/api/integrations/feishu-project/bots/:botName/dirs',
    async (req): Promise<FeishuProjectDirsDto> => {
      const teamId = integrationTeam(ctx.config.feishuProjectTokens, req)
      const bot = await teamBot(ctx, teamId, req.params.botName)
      if (!onlineMachine(ctx, bot.machineId)) return { path: '', parent: null, dirs: [], offline: true }
      const res = await listDirs(ctx, bot, req.query.path?.trim() || null, '{name} 离线，无法浏览目录')
      return {
        path: res.path,
        parent: parentOf(res.path),
        dirs: res.entries.map((e) => ({ name: e.name, path: childOf(res.path, e.name) })),
      }
    },
  )
}
