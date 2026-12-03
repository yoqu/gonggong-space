import {
  type InstallDto,
  isMarketHiddenCategory,
  type ListingSummary,
  type PluginListDto,
  type PluginListItem,
  type PluginListSource,
  type PluginListTodo,
  type PluginManifest,
  pluginRunsCode,
  type SkillFile,
  type UpdatePluginListReq,
} from '@gonggong/protocol'
import { and, countDistinct, eq, isNull, ne, or } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { plugins, pluginVersions, skills } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { idParam } from '../../lib/ids.js'
import { resyncConnectors } from '../connectors/sync.js'
import { deleteInstall, installable, listInstalls, putInstall, type Target } from '../market/service.js'
import type { Layer } from '../mcp/service.js'
import { memberNeeds } from '../secrets/needs.js'
import {
  deleteSkill,
  findSkill,
  inheritedInstalls,
  inheritedSkills,
  LAYER_RANK,
  listed as listedSkills,
  setInherited,
  inLayer as skillsInLayer,
  updateSkill,
} from '../skills/service.js'
import {
  botStates,
  deletePlugin,
  groupPluginList,
  inLayer,
  listingSnapshot,
  pluginBlocker,
  pluginsOn,
  requirePluginsOn,
  savePlugin,
  setGroupPlugin,
} from './service.js'

type Group = { id: string; teamId: string }
type Row = PluginListItem & { rank: number }

const teamTarget = (teamId: string): Target => ({ scope: 'team', scopeId: teamId, teamId, groupId: null })
const groupTarget = (g: Group): Target => ({ scope: 'group', scopeId: g.id, teamId: g.teamId, groupId: g.id })
const teamLayer = (teamId: string): Layer => ({ scope: 'team', teamId, groupId: null })
const groupLayer = (g: Group): Layer => ({ scope: 'group', teamId: g.teamId, groupId: g.id })

const base = {
  listingId: null,
  skillId: null,
  icon: null,
  category: null,
  banReason: null,
  unsupported: [],
  todo: null,
} satisfies Partial<PluginListItem>

/** Agent and provider presets act on machines (机器设置), not in groups. */
const shown = (l: Pick<ListingSummary, 'type' | 'category'>, on: boolean) =>
  l.type === 'skill' || (on && !isMarketHiddenCategory(l.category))

const upgradable = (i: InstallDto) => !!i.pinVersionId && i.pinVersionId !== i.listing.versionId

function listingRow(
  l: ListingSummary,
  o: Omit<Row, keyof typeof base | 'key' | 'kind' | 'name' | 'title' | 'description'> & Partial<Row>,
): Row {
  return {
    ...base,
    key: `listing:${l.id}`,
    kind: l.type,
    name: l.name,
    title: l.title,
    description: l.description,
    listingId: l.id,
    icon: l.icon ?? null,
    category: l.category ?? null,
    ...o,
  }
}

const skillRow = (
  s: { id: string; name: string; description: string; enabled: boolean },
  o: Pick<Row, 'canToggle' | 'rank'>,
): Row => ({
  ...base,
  key: `skill:${s.id}`,
  kind: 'skill',
  name: s.name,
  title: s.name,
  description: s.description,
  skillId: s.id,
  source: 'own',
  enabled: s.enabled,
  actions: o.canToggle ? ['edit', 'history', 'delete'] : [],
  ...o,
})

/** One row per kind and name, the nearest layer winning; connectors first, then by title. */
function finish(rows: Row[], reviews: number): PluginListDto {
  const byName = new Map<string, Row>()
  for (const r of rows) {
    const k = `${r.kind}:${r.name}`
    const had = byName.get(k)
    if (!had || r.rank > had.rank) byName.set(k, r)
  }
  const items = [...byName.values()]
    .map(({ rank: _, ...r }) => r)
    .sort(
      (a, b) =>
        Number(b.category === 'connector') - Number(a.category === 'connector') ||
        a.title.localeCompare(b.title, 'zh'),
    )
  return { items, reviews }
}

async function pendingReviews(ctx: Ctx, teamId: string) {
  const [row] = await ctx.db
    .select({ n: countDistinct(plugins.id) })
    .from(plugins)
    .innerJoin(pluginVersions, eq(pluginVersions.pluginId, plugins.id))
    .where(
      and(
        eq(plugins.teamId, teamId),
        eq(plugins.visibility, 'team'),
        eq(pluginVersions.reviewStatus, 'pending'),
      ),
    )
  return row?.n ?? 0
}

/**
 * 团队设置 · 插件: the team's own listings (local uploads and approved team listings), what it imported and its local
 * skills. On = in effect in every group of the team unless a group turns it off.
 */
export async function teamPluginList(ctx: Ctx, teamId: string, admin: boolean): Promise<PluginListDto> {
  const t = teamTarget(teamId)
  const own = eq(plugins.teamId, teamId)
  const [on, installedOwn, installedOther, notInstalled, local, ownSkills, reviews] = await Promise.all([
    pluginsOn(ctx.db),
    listInstalls(ctx.db, t, own),
    listInstalls(ctx.db, t, or(isNull(plugins.teamId), ne(plugins.teamId, teamId))),
    installable(ctx.db, t, own),
    ctx.db
      .select({ id: plugins.id })
      .from(plugins)
      .where(inLayer(teamLayer(teamId))),
    listedSkills(ctx.db).where(skillsInLayer(teamLayer(teamId))),
    admin ? pendingReviews(ctx, teamId) : 0,
  ])
  const localIds = new Set(local.map((r) => r.id))
  const source = (l: ListingSummary): PluginListSource =>
    l.layer === 'platform' ? 'official' : installedOther.some((i) => i.listing.id === l.id) ? 'market' : 'own'
  const installedRows = [...installedOwn, ...installedOther]
    .filter((i) => shown(i.listing, on))
    .map((i) => {
      const banned = i.listing.status === 'banned'
      return listingRow(i.listing, {
        rank: 1,
        source: source(i.listing),
        enabled: i.enabled && !banned,
        canToggle: admin && !banned,
        banReason: i.banReason,
        actions: admin
          ? [
              ...(upgradable(i) ? (['upgrade'] as const) : []),
              'detail',
              localIds.has(i.listing.id) ? 'delete' : 'remove',
            ]
          : ['detail'],
      })
    })
  const idleRows = notInstalled
    .filter((l) => shown(l, on) && l.status === 'listed')
    .map((l) =>
      listingRow(l, {
        rank: 1,
        source: 'own',
        // Local connectors are on in every group until the team turns one off.
        enabled: localIds.has(l.id) && l.category === 'connector',
        canToggle: admin,
        actions: admin && localIds.has(l.id) ? ['detail', 'delete'] : ['detail'],
      }),
    )
  const skillRows = ownSkills.map(({ skill }) => skillRow(skill, { canToggle: admin, rank: 1 }))
  return finish([...installedRows, ...idleRows, ...skillRows], reviews)
}

/** Pins code-running plugins to the version turned on (卡点：会运行代码的插件必须固定版本). */
async function pinFor(
  ctx: Ctx,
  i: Pick<InstallDto, 'pinVersionId' | 'listing'> | undefined,
  listingId: string,
  upgrade?: boolean,
) {
  const [l] = await ctx.db
    .select({ type: plugins.type, listed: plugins.listedVersionId })
    .from(plugins)
    .where(eq(plugins.id, listingId))
  if (!l?.listed) return fail('not_found', '条目不存在')
  if (i?.pinVersionId && !upgrade) return i.pinVersionId
  if (l.type !== 'plugin') return upgrade ? l.listed : null
  const [v] = await ctx.db
    .select({ manifest: pluginVersions.manifest })
    .from(pluginVersions)
    .where(eq(pluginVersions.id, l.listed))
  return upgrade || (v && pluginRunsCode(v.manifest as PluginManifest)) ? l.listed : null
}

const parseKey = (key: string) => {
  const at = key.indexOf(':')
  const kind = key.slice(0, at)
  const id = key.slice(at + 1)
  if (kind === 'inherited' && id) return { kind, id }
  if (at < 0 || (kind !== 'listing' && kind !== 'skill')) return fail('not_found', '插件不存在')
  return { kind, id: idParam(id, '插件不存在') }
}

const findOwnSkill = async (ctx: Ctx, l: Layer, id: string) =>
  (await findSkill(ctx, l, eq(skills.id, id))) ?? fail('not_found', 'Skill 不存在')

async function requireOn(ctx: Ctx, listingId: string) {
  const [l] = await ctx.db.select({ type: plugins.type }).from(plugins).where(eq(plugins.id, listingId))
  if (l?.type === 'plugin') await requirePluginsOn(ctx.db)
}

export async function updateTeamPlugin(
  ctx: Ctx,
  teamId: string,
  key: string,
  req: UpdatePluginListReq,
  actorId: string,
) {
  const { kind, id } = parseKey(key)
  if (kind === 'skill') {
    const current = await findOwnSkill(ctx, teamLayer(teamId), id)
    await updateSkill(ctx, teamLayer(teamId), current, { enabled: req.enabled }, actorId)
    return
  }
  if (kind !== 'listing') return fail('not_found', '插件不存在')
  await requireOn(ctx, id)
  const t = teamTarget(teamId)
  const [i] = await listInstalls(ctx.db, t, eq(plugins.id, id))
  const pinVersionId = await pinFor(ctx, i, id, req.upgrade)
  await putInstall(ctx, t, id, { enabled: req.enabled, pinVersionId }, actorId)
  await resyncConnectors(ctx)
}

/** Removes an import, or deletes a local upload or skill. */
export async function deleteTeamPlugin(ctx: Ctx, teamId: string, key: string, actorId: string) {
  const { kind, id } = parseKey(key)
  const l = teamLayer(teamId)
  if (kind === 'skill') return deleteSkill(ctx, l, (await findOwnSkill(ctx, l, id)).skill, actorId)
  if (kind !== 'listing') return fail('not_found', '插件不存在')
  await deleteListing(ctx, l, teamTarget(teamId), id, actorId)
}

async function deleteListing(ctx: Ctx, l: Layer, t: Target, id: string, actorId: string) {
  const [row] = await ctx.db
    .select()
    .from(plugins)
    .where(and(inLayer(l), eq(plugins.id, id)))
  if (row) await deletePlugin(ctx, l, row, actorId)
  else await deleteInstall(ctx, t, id, actorId)
  await resyncConnectors(ctx)
}

const TODO_ORDER: PluginListTodo[] = ['secret', 'trust', 'code']

/**
 * 群设置 · 插件: plugins, imported and inherited skills and the group's local skills, one row per name, with the bots
 * that cannot use each and what an enabled one still needs from `userId`.
 */
export async function groupPluginListView(
  ctx: Ctx,
  g: Group,
  userId: string,
  admin: boolean,
): Promise<PluginListDto> {
  const on = await pluginsOn(ctx.db)
  const [pluginRows, installs, inherited, inheritedFromInstalls, ownSkills, needs] = await Promise.all([
    on ? groupPluginList(ctx.db, g.id) : [],
    listInstalls(ctx.db, groupTarget(g)),
    inheritedSkills(ctx.db, g.id),
    inheritedInstalls(ctx.db, g.id),
    listedSkills(ctx.db).where(skillsInLayer(groupLayer(g))),
    memberNeeds(ctx, g.id, userId),
  ])
  const shownPlugins = pluginRows.filter((r) => !isMarketHiddenCategory(r.version.manifest.category))
  const states = shownPlugins.length ? await botStates(ctx, g.id, userId) : []
  const installOf = new Map(installs.map((i) => [i.listing.id, i]))
  const needSecret = new Set(
    needs
      .filter((n) => n.action !== null && (n.status === 'unfilled' || n.status === 'missing_def'))
      .map((n) => n.skill),
  )

  const pluginItems = shownPlugins.map((r) => {
    const m = r.version.manifest
    const p = r.plugin
    const i = installOf.get(p.id)
    const blockers = states.map((b) => ({ b, blocker: pluginBlocker(m, b.state, r.version.id) }))
    // A connector's keys are each member's own, filled in from its connector dialog, not a bot's state.
    const todo = r.enabledInGroup
      ? (TODO_ORDER.find(
          (x) => !(x === 'secret' && m.category === 'connector') && blockers.some((s) => s.blocker === x),
        ) ?? null)
      : null
    const local = !p.visibility && p.scope === 'group'
    const source: PluginListSource =
      p.scope === 'platform'
        ? 'official'
        : r.installLayer === 'team' || r.installLayer === 'repo' || (!r.installLayer && p.scope === 'team')
          ? 'team'
          : 'own'
    return listingRow(
      {
        id: p.id,
        type: 'plugin',
        name: p.name,
        title: m.title,
        description: m.description,
        layer: p.scope as ListingSummary['layer'],
        status: 'listed',
        versionId: r.version.id,
        revision: r.version.revision,
        icon: m.icon ?? null,
        category: m.category,
      },
      {
        rank: LAYER_RANK[p.scope]!,
        source,
        enabled: r.enabledInGroup,
        canToggle: admin,
        unsupported: blockers.flatMap(({ b, blocker }) =>
          blocker === 'agent' || blocker === 'daemon' ? [{ botId: b.id, name: b.name, reason: blocker }] : [],
        ),
        todo,
        actions: admin
          ? [
              ...(i && upgradable(i) ? (['upgrade'] as const) : []),
              'detail',
              ...(local ? (['delete'] as const) : i ? (['remove'] as const) : []),
            ]
          : ['detail'],
      },
    )
  })

  const skillInstalls = installs
    .filter((i) => i.listing.type === 'skill')
    .map((i) => {
      const banned = i.listing.status === 'banned'
      return listingRow(i.listing, {
        rank: LAYER_RANK.group!,
        source: i.listing.layer === 'platform' ? 'official' : 'own',
        enabled: i.enabled && !banned,
        canToggle: admin && !banned,
        banReason: i.banReason,
        todo: i.enabled && !banned && needSecret.has(i.listing.name) ? 'secret' : null,
        actions: admin ? [...(upgradable(i) ? (['upgrade'] as const) : []), 'detail', 'remove'] : ['detail'],
      })
    })
  const inheritedRows: Row[] = [
    ...inherited.map(({ skill, enabledInGroup }) => ({
      name: skill.name,
      description: skill.description,
      scope: skill.scope,
      enabledInGroup,
    })),
    ...inheritedFromInstalls,
  ].map((s) => ({
    ...base,
    key: `inherited:${s.name}`,
    kind: 'skill',
    name: s.name,
    title: s.name,
    description: s.description,
    source: s.scope === 'platform' ? 'official' : 'team',
    enabled: s.enabledInGroup,
    canToggle: admin,
    todo: s.enabledInGroup && needSecret.has(s.name) ? 'secret' : null,
    actions: [],
    rank: LAYER_RANK[s.scope]!,
  }))
  const ownSkillRows = ownSkills.map(({ skill }) => ({
    ...skillRow(skill, { canToggle: admin, rank: LAYER_RANK.group! }),
    todo: skill.enabled && needSecret.has(skill.name) ? ('secret' as const) : null,
  }))
  return finish([...pluginItems, ...skillInstalls, ...inheritedRows, ...ownSkillRows], 0)
}

export async function updateGroupPlugin(
  ctx: Ctx,
  g: Group,
  key: string,
  req: UpdatePluginListReq,
  actorId: string,
) {
  const { kind, id } = parseKey(key)
  if (kind === 'skill') {
    const current = await findOwnSkill(ctx, groupLayer(g), id)
    await updateSkill(ctx, groupLayer(g), current, { enabled: req.enabled }, actorId)
    return
  }
  if (kind === 'inherited') {
    await setInherited(ctx, g.id, id, req.enabled, actorId)
    return
  }
  await requireOn(ctx, id)
  const plugin = (await groupPluginList(ctx.db, g.id)).find((r) => r.plugin.id === id)
  if (plugin && !req.upgrade) await setGroupPlugin(ctx, g.id, plugin.plugin, req.enabled, actorId)
  else {
    const t = groupTarget(g)
    const [i] = await listInstalls(ctx.db, t, eq(plugins.id, id))
    const pinVersionId = await pinFor(ctx, i, id, req.upgrade)
    await putInstall(ctx, t, id, { enabled: req.enabled, pinVersionId }, actorId)
  }
  await resyncConnectors(ctx)
}

export async function deleteGroupPlugin(ctx: Ctx, g: Group, key: string, actorId: string) {
  const { kind, id } = parseKey(key)
  const l = groupLayer(g)
  if (kind === 'skill') return deleteSkill(ctx, l, (await findOwnSkill(ctx, l, id)).skill, actorId)
  if (kind !== 'listing') return fail('not_found', '插件不存在')
  await deleteListing(ctx, l, groupTarget(g), id, actorId)
}

/**
 * 上传 from the list: a skill folder or a plugin package saved to the team or group, and, the first time, turned on
 * there (an admin's upload is meant to be used; code-running plugins pinned to it).
 */
export async function uploadToList(
  ctx: Ctx,
  l: Layer & { teamId: string },
  files: SkillFile[],
  actorId: string,
) {
  const s = listingSnapshot(files)
  if (s.type === 'plugin') await requirePluginsOn(ctx.db)
  const saved = await savePlugin(ctx, l, s, actorId)
  const t = l.groupId ? groupTarget({ id: l.groupId, teamId: l.teamId }) : teamTarget(l.teamId)
  if (saved.created)
    await putInstall(
      ctx,
      t,
      saved.plugin.id,
      { enabled: true, pinVersionId: await pinFor(ctx, undefined, saved.plugin.id) },
      actorId,
    )
  await resyncConnectors(ctx)
}
