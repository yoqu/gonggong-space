import { z } from 'zod'
import { PluginCategory } from './plugins.js'

/** Where a row comes from, as the list labels it: platform, another team's market listing, the team, the scope itself. */
export const PluginListSource = z.enum(['official', 'market', 'team', 'own'])
export type PluginListSource = z.infer<typeof PluginListSource>

/** What a row offers besides its switch: `remove` drops an import, `delete` a local upload or skill. */
export const PluginListAction = z.enum(['edit', 'history', 'upgrade', 'detail', 'remove', 'delete'])
export type PluginListAction = z.infer<typeof PluginListAction>

/** What an enabled row still needs (connectors' account state comes from the connector list). */
export const PluginListTodo = z.enum(['secret', 'trust', 'code'])
export type PluginListTodo = z.infer<typeof PluginListTodo>

export const PluginListItem = z.object({
  /** Stable handle for PUT/DELETE …/plugin-list/:key. */
  key: z.string(),
  kind: z.enum(['plugin', 'skill']),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  /** Market listing (also local uploads, connectors); null for a local skill. */
  listingId: z.string().nullable(),
  /** Local skill (its editor and history); null otherwise. */
  skillId: z.string().nullable(),
  /** Path of the plugin's own tile inside its version (GET /api/plugins/:listingId/files/…). */
  icon: z.string().nullable(),
  category: PluginCategory.nullable(),
  source: PluginListSource,
  enabled: z.boolean(),
  canToggle: z.boolean(),
  banReason: z.string().nullable(),
  /** Bots of the group that cannot use it at all: wrong agent, or a client too old. */
  unsupported: z.array(
    z.object({ botId: z.string(), name: z.string(), reason: z.enum(['agent', 'daemon']) }),
  ),
  todo: PluginListTodo.nullable(),
  actions: z.array(PluginListAction),
})
export type PluginListItem = z.infer<typeof PluginListItem>

/** GET /api/{groups|teams}/:id/plugin-list — every plugin and skill in effect there, one row per name. */
export const PluginListDto = z.object({
  items: z.array(PluginListItem),
  /** Team listings waiting for this team's review (team admins only, else 0). */
  reviews: z.number().int(),
})
export type PluginListDto = z.infer<typeof PluginListDto>

/** PUT /api/{groups|teams}/:id/plugin-list/:key — the switch; `upgrade` moves a pinned import to its latest version. */
export const UpdatePluginListReq = z.object({ enabled: z.boolean(), upgrade: z.boolean().optional() })
export type UpdatePluginListReq = z.infer<typeof UpdatePluginListReq>
