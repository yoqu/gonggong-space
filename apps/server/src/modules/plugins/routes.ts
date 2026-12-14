import {
  CreateDesignSystemReq,
  CreateGroupDesignSystemReq,
  CreationReq,
  type SkillFile,
  TogglePluginReq,
  UpdateDesignSystemReq,
  UpdatePluginListReq,
  UploadPluginReq,
} from '@gonggong/protocol'
import { and, eq, exists, inArray, or, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Ctx } from '../../context.js'
import { requireMachine } from '../../daemon/auth.js'
import {
  bots,
  groupMembers,
  installs,
  plugins,
  pluginVersions,
  repos,
  runs,
  teamMembers,
} from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { idParam } from '../../lib/ids.js'
import { requireUser } from '../auth/session.js'
import { resyncConnectors } from '../connectors/sync.js'
import { requireAdmin, requireMember, requireReader } from '../groups/service.js'
import { listingSummary } from '../market/service.js'
import { type Authorize, eachLayer } from '../mcp/routes.js'
import { ACTIVE } from '../runs/scheduler.js'
import { currentTeam, requireTeam } from '../teams/service.js'
import { connectorRoutes } from './connectors.js'
import { createCreation, dismissDraft } from './creations.js'
import {
  createDesignSystem,
  createTeamDesignSystem,
  deleteDesignSystem,
  deleteTeamDesignSystem,
  designSystemCatalog,
  designSystemDto,
  listDesignSystems,
  promoteGroupDesignSystem,
  updateTeamDesignSystem,
} from './designSystems.js'
import {
  deleteGroupPlugin,
  deleteTeamPlugin,
  groupPluginListView,
  teamPluginList,
  updateGroupPlugin,
  updateTeamPlugin,
  uploadToList,
} from './list.js'
import { presetSync } from './presets.js'
import {
  deletePlugin,
  groupPluginDtos,
  groupPluginList,
  inLayer,
  listed,
  listingSnapshot,
  pluginDto,
  pluginsOn,
  requirePluginsOn,
  savePlugin,
  setGroupPlugin,
} from './service.js'
import { trustRoutes } from './trusts.js'

type Params = { Params: { id?: string; pluginId?: string } }

/** Up to 8 MB of base64 in the JSON body; the decoded files are capped at PLUGIN_MAX_BYTES. */
const BODY_LIMIT = 8 * 1024 * 1024

/** `group`: the group layer, managed only while the master switch is on; its list is the group view below. */
function layerRoutes(ctx: Ctx, app: FastifyInstance, base: string, authorize: Authorize, group: boolean) {
  const writer = async (req: Parameters<Authorize>[0]) => {
    const auth = await authorize(req)
    if (group) await requirePluginsOn(ctx.db)
    return auth
  }
  const find = async (layer: Parameters<typeof inLayer>[0], id: string) => {
    const [row] = await listed(ctx.db, and(inLayer(layer), eq(plugins.id, idParam(id, '插件不存在'))))
    return row ?? fail('not_found', '插件不存在')
  }

  if (!group)
    app.get<Params>(base, async (req) => {
      const { layer } = await authorize(req, true)
      return (await listed(ctx.db, and(inLayer(layer), eq(plugins.type, 'plugin')))).map(pluginDto)
    })

  app.post<Params>(base, { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const { actorId, layer } = await writer(req)
    const { files } = UploadPluginReq.parse(req.body)
    const s = listingSnapshot(files)
    const saved = await savePlugin(ctx, layer, s, actorId)
    await resyncConnectors(ctx)
    const row = await find(layer, saved.plugin.id)
    // A skill listing answers with its market summary: its manifest is not a plugin's.
    return reply
      .status(saved.created ? 201 : 200)
      .send(s.type === 'skill' ? listingSummary(row.plugin, row.version) : pluginDto(row))
  })

  app.delete<Params>(`${base}/:pluginId`, async (req, reply) => {
    const { actorId, layer } = await writer(req)
    const { plugin } = await find(layer, req.params.pluginId ?? '')
    await deletePlugin(ctx, layer, plugin, actorId)
    await resyncConnectors(ctx)
    return reply.status(204).send()
  })
}

/** 群设置 / 团队设置 · 插件: one list of plugins and skills, its switches and removals. */
function listRoutes(ctx: Ctx, app: FastifyInstance) {
  type K = { Params: { id: string; key?: string } }
  const team = async (req: FastifyRequest<K>, read: boolean) => {
    const me = await requireUser(ctx, req)
    const { team, role } = await requireTeam(ctx, me.id, req.params.id, read ? 'member' : 'admin')
    return { me, teamId: team.id, admin: role !== 'member' }
  }
  app.get<K>('/api/teams/:id/plugin-list', async (req) => {
    const { teamId, admin } = await team(req, true)
    return teamPluginList(ctx, teamId, admin)
  })
  app.post<K>('/api/teams/:id/plugin-list', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { me, teamId } = await team(req, false)
    await uploadToList(
      ctx,
      { scope: 'team', teamId, groupId: null },
      UploadPluginReq.parse(req.body).files,
      me.id,
    )
    return teamPluginList(ctx, teamId, true)
  })
  app.put<K>('/api/teams/:id/plugin-list/:key', async (req) => {
    const { me, teamId } = await team(req, false)
    await updateTeamPlugin(ctx, teamId, req.params.key ?? '', UpdatePluginListReq.parse(req.body), me.id)
    return teamPluginList(ctx, teamId, true)
  })
  app.delete<K>('/api/teams/:id/plugin-list/:key', async (req) => {
    const { me, teamId } = await team(req, false)
    await deleteTeamPlugin(ctx, teamId, req.params.key ?? '', me.id)
    return teamPluginList(ctx, teamId, true)
  })

  const group = async (req: FastifyRequest<K>, read: boolean) => {
    const me = await requireUser(ctx, req)
    const { group, member } = await (read ? requireMember : requireAdmin)(ctx, req.params.id, me.id)
    return { me, group, admin: member.isAdmin }
  }
  app.get<K>('/api/groups/:id/plugin-list', async (req) => {
    const { me, group: g, admin } = await group(req, true)
    return groupPluginListView(ctx, g, me.id, admin)
  })
  app.post<K>('/api/groups/:id/plugin-list', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { me, group: g } = await group(req, false)
    const layer = { scope: 'group' as const, teamId: g.teamId, groupId: g.id }
    await uploadToList(ctx, layer, UploadPluginReq.parse(req.body).files, me.id)
    return groupPluginListView(ctx, g, me.id, true)
  })
  app.put<K>('/api/groups/:id/plugin-list/:key', async (req) => {
    const { me, group: g } = await group(req, false)
    await updateGroupPlugin(ctx, g, req.params.key ?? '', UpdatePluginListReq.parse(req.body), me.id)
    return groupPluginListView(ctx, g, me.id, true)
  })
  app.delete<K>('/api/groups/:id/plugin-list/:key', async (req) => {
    const { me, group: g } = await group(req, false)
    await deleteGroupPlugin(ctx, g, req.params.key ?? '', me.id)
    return groupPluginListView(ctx, g, me.id, true)
  })
}

/** Plugins in effect for a group with its switch and per-bot availability; off entirely without the master switch. */
function groupRoutes(ctx: Ctx, app: FastifyInstance) {
  type P = { Params: { id: string; pluginId?: string } }
  const list = (groupId: string, userId: string) => groupPluginDtos(ctx, groupId, userId)

  app.get<P>('/api/groups/:id/plugins', async (req) => {
    const me = await requireUser(ctx, req)
    const { group } = await requireMember(ctx, req.params.id, me.id)
    return (await pluginsOn(ctx.db)) ? list(group.id, me.id) : []
  })

  app.put<P>('/api/groups/:id/plugins/:pluginId', async (req) => {
    const me = await requireUser(ctx, req)
    const { group } = await requireAdmin(ctx, req.params.id, me.id)
    await requirePluginsOn(ctx.db)
    const { enabled } = TogglePluginReq.parse(req.body)
    const found = (await groupPluginList(ctx.db, group.id)).find((r) => r.plugin.id === req.params.pluginId)
    if (!found) return fail('not_found', '插件不存在')
    await setGroupPlugin(ctx, group.id, found.plugin, enabled, me.id)
    await resyncConnectors(ctx)
    return (await list(group.id, me.id)).find((p) => p.id === found.plugin.id)
  })

  app.post<P>('/api/groups/:id/creations', async (req) => {
    const me = await requireUser(ctx, req)
    return createCreation(ctx, me, req.params.id, CreationReq.parse(req.body))
  })

  type D = { Params: { id: string; dsId?: string } }
  const member = async (req: FastifyRequest<D>) => {
    const me = await requireUser(ctx, req)
    const row = await requireMember(ctx, req.params.id, me.id)
    await requirePluginsOn(ctx.db)
    return { me, ...row }
  }
  app.get<D>('/api/groups/:id/design-systems', async (req) => {
    const { group } = await member(req)
    return (await listDesignSystems(ctx, group.id)).map(designSystemDto)
  })
  app.post<D>('/api/groups/:id/design-systems', async (req, reply) => {
    const { me, group } = await member(req)
    const row = await createDesignSystem(ctx, group.id, me.id, CreateGroupDesignSystemReq.parse(req.body))
    return reply.status(201).send(designSystemDto(row))
  })
  app.delete<D>('/api/groups/:id/design-systems/:dsId', async (req, reply) => {
    const { me, group, member: m } = await member(req)
    await deleteDesignSystem(ctx, group.id, req.params.dsId ?? '', { id: me.id, isAdmin: m.isAdmin })
    return reply.status(204).send()
  })

  app.post<{ Params: { id: string; messageId: string } }>(
    '/api/groups/:id/creation-drafts/:messageId/dismiss',
    async (req, reply) => {
      const me = await requireUser(ctx, req)
      await dismissDraft(ctx, me, req.params.id, req.params.messageId)
      return reply.status(204).send()
    },
  )
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  css: 'text/css; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
}

/** Installs applying where `userId` is: groups they are in, their teams and those teams' repos, their own. */
const installedFor = (db: Ctx['db'], userId: string) =>
  or(
    and(
      eq(installs.scope, 'group'),
      exists(
        db
          .select({ one: sql`1` })
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, installs.scopeId), eq(groupMembers.userId, userId))),
      ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(teamMembers)
        .leftJoin(repos, eq(repos.id, installs.scopeId))
        .where(
          and(
            eq(teamMembers.userId, userId),
            or(
              and(eq(installs.scope, 'team'), eq(teamMembers.teamId, installs.scopeId)),
              and(eq(installs.scope, 'repo'), eq(teamMembers.teamId, repos.teamId)),
            ),
          ),
        ),
    ),
    and(eq(installs.scope, 'user'), eq(installs.scopeId, userId)),
  )

/**
 * A file of a plugin (template previews): at the version installed where the caller is, which may be another team's
 * public listing; otherwise its current version, for readers of its layer.
 */
function fileRoutes(ctx: Ctx, app: FastifyInstance) {
  app.get<{ Params: { id: string; '*': string } }>('/api/plugins/:id/files/*', async (req, reply) => {
    const me = await requireUser(ctx, req)
    const id = idParam(req.params.id, '插件不存在')
    const [installed] = await ctx.db
      .select({ files: pluginVersions.files })
      .from(installs)
      .innerJoin(pluginVersions, eq(pluginVersions.id, installs.resolvedVersionId))
      .where(and(eq(installs.listingId, id), installedFor(ctx.db, me.id)))
      .limit(1)
    const files = installed?.files ?? (await layerFiles(ctx, me.id, id))
    const path = req.params['*']
    const file = (files as SkillFile[]).find((f) => f.path === path) ?? fail('not_found', '文件不存在')
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    return reply
      .headers({
        'content-type': MIME[ext] ?? 'application/octet-stream',
        'content-security-policy': 'sandbox',
        'x-content-type-options': 'nosniff',
      })
      .send(Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8'))
  })
}

async function layerFiles(ctx: Ctx, userId: string, id: string) {
  const [row] = await ctx.db
    .select({ plugin: plugins, files: pluginVersions.files })
    .from(plugins)
    .innerJoin(pluginVersions, eq(pluginVersions.id, plugins.versionId))
    .where(eq(plugins.id, id))
  if (!row) return fail('not_found', '插件不存在')
  const { scope, teamId, groupId } = row.plugin
  if (scope === 'team') await requireTeam(ctx, userId, teamId!)
  if (scope === 'group') await requireReader(ctx, groupId!, userId)
  return row.files
}

/** A plugin version for a machine one of whose live runs was sent it (RunStart.plugins). */
function daemonRoutes(ctx: Ctx, app: FastifyInstance) {
  app.get<{ Params: { versionId: string } }>('/api/daemon/plugins/:versionId', async (req) => {
    const machine = await requireMachine(ctx, req)
    const versionId = idParam(req.params.versionId, '版本不存在')
    const [found] = await ctx.db
      .select({ files: pluginVersions.files })
      .from(pluginVersions)
      .where(eq(pluginVersions.id, versionId))
    if (!found) return fail('not_found', '版本不存在')
    const [sent] = await ctx.db
      .select({ id: runs.id })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .where(
        and(
          eq(bots.machineId, machine.id),
          inArray(runs.status, ACTIVE),
          sql`${runs.plugins} @> ${JSON.stringify([{ versionId }])}::jsonb`,
        ),
      )
      .limit(1)
    if (!sent) return fail('forbidden', '这台电脑上没有正在使用这个插件版本的运行')
    return { files: found.files as SkillFile[] }
  })
}

function teamDesignSystemRoutes(ctx: Ctx, app: FastifyInstance) {
  type DsParams = { Params: { dsId: string } }
  const resolveTeam = async (req: FastifyRequest) => {
    const me = await requireUser(ctx, req)
    const teamId = await currentTeam(ctx, req, me.id)
    const { role } = await requireTeam(ctx, me.id, teamId, 'member')
    return { me, teamId, isTeamAdmin: role !== 'member' }
  }

  app.get('/api/design-systems', async (req) => {
    const { me, teamId } = await resolveTeam(req)
    if (!(await pluginsOn(ctx.db))) return { presets: [], team: [], legacyGroups: [] }
    return designSystemCatalog(ctx, teamId, me.id)
  })
  app.post('/api/design-systems', async (req, reply) => {
    const { me, teamId } = await resolveTeam(req)
    await requirePluginsOn(ctx.db)
    const dto = await createTeamDesignSystem(ctx, teamId, me.id, CreateDesignSystemReq.parse(req.body))
    return reply.status(201).send(dto)
  })
  app.patch<DsParams>('/api/design-systems/:dsId', async (req) => {
    const { me, teamId, isTeamAdmin } = await resolveTeam(req)
    await requirePluginsOn(ctx.db)
    return updateTeamDesignSystem(
      ctx,
      teamId,
      req.params.dsId,
      { id: me.id, isTeamAdmin },
      UpdateDesignSystemReq.parse(req.body),
    )
  })
  app.delete<DsParams>('/api/design-systems/:dsId', async (req, reply) => {
    const { me, teamId, isTeamAdmin } = await resolveTeam(req)
    await requirePluginsOn(ctx.db)
    await deleteTeamDesignSystem(ctx, teamId, req.params.dsId, { id: me.id, isTeamAdmin })
    return reply.status(204).send()
  })
  app.post<DsParams>('/api/design-systems/:dsId/promote', async (req) => {
    const { me, teamId, isTeamAdmin } = await resolveTeam(req)
    await requirePluginsOn(ctx.db)
    return promoteGroupDesignSystem(ctx, teamId, req.params.dsId, { id: me.id, isTeamAdmin })
  })
}

export function pluginRoutes(ctx: Ctx) {
  presetSync(ctx)
  return async (app: FastifyInstance) => {
    eachLayer(ctx, 'plugins', (base, authorize) =>
      layerRoutes(ctx, app, base, authorize, base.startsWith('/api/groups/')),
    )
    groupRoutes(ctx, app)
    teamDesignSystemRoutes(ctx, app)
    listRoutes(ctx, app)
    fileRoutes(ctx, app)
    daemonRoutes(ctx, app)
    trustRoutes(ctx, app)
    connectorRoutes(ctx, app)
  }
}
