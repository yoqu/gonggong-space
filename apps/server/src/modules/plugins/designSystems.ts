import {
  type BuiltinDesignSystemDto,
  type CreateDesignSystemReq,
  type CreateGroupDesignSystemReq,
  compileDesignMdTokens,
  type DesignSystemCatalogDto,
  type DesignSystemDto,
  designMdDescription,
  designMdSwatches,
  designMdTitle,
  type GroupDesignSystemDto,
  groupDesignSystemId,
  type PluginManifest,
  type SkillFile,
  teamDesignSystemId,
  type UpdateDesignSystemReq,
} from '@gonggong/protocol'
import { and, desc, eq, isNotNull, isNull, or } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { groupDesignSystems, groupMembers, groups, plugins, pluginVersions, users } from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { groupTitle, translateGroupTitle } from '../groups/title.js'

export type GroupDesignSystem = typeof groupDesignSystems.$inferSelect

export const designSystemDto = (r: GroupDesignSystem): GroupDesignSystemDto => ({
  id: r.id,
  groupId: r.groupId ?? '',
  title: r.title,
  swatches: r.designMd ? designMdSwatches(r.designMd) : [],
  designMd: r.designMd,
  url: r.url,
  repo: r.repo,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
})

export const fullDesignSystemDto = (
  r: GroupDesignSystem,
  extra?: { creatorName?: string | null; groupTitle?: string | null },
): DesignSystemDto => ({
  id: r.id,
  teamId: r.teamId,
  groupId: r.groupId,
  ...(extra?.groupTitle !== undefined && { groupTitle: extra.groupTitle }),
  title: r.title,
  description: r.description,
  swatches: r.designMd ? designMdSwatches(r.designMd) : extractCssSwatches(r.tokensCss),
  designMd: r.designMd,
  tokensCss: r.tokensCss,
  url: r.url,
  repo: r.repo,
  createdBy: r.createdBy,
  ...(extra?.creatorName !== undefined && { creatorName: extra.creatorName }),
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
})

function extractCssSwatches(css: string | null): string[] {
  if (!css) return []
  const matches = css.match(/--color-[a-z0-9-]+\s*:\s*(#[0-9a-fA-F]{6})\b/gi) ?? []
  return matches.map((m) => m.slice(m.lastIndexOf('#'))).slice(0, 5)
}

/** The explicit title, else DESIGN.md's name, else the site's host or the repository's last segment. */
function titleOf(req: { title?: string; designMd?: string; url?: string; repo?: string }) {
  if (req.title?.trim()) return req.title.trim().slice(0, 60)
  const md = req.designMd && designMdTitle(req.designMd)
  if (md) return md
  if (req.url) return new URL(req.url).host
  const repo = req.repo
    ?.replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .split(/[/:]/)
    .pop()
  return repo || t('我的设计')
}

function descriptionOf(req: { description?: string; designMd?: string }) {
  if (req.description?.trim()) return req.description.trim().slice(0, 200)
  return req.designMd ? designMdDescription(req.designMd) : ''
}

function resolveTokensCss(designMd: string | null, explicitCss: string | null | undefined) {
  if (explicitCss !== undefined) return explicitCss
  return designMd ? compileDesignMdTokens(designMd) : null
}

/** Returns the teamId of a group. */
export async function teamIdOfGroup(ctx: Ctx, groupId: string): Promise<string | null> {
  const [g] = await ctx.db.select({ teamId: groups.teamId }).from(groups).where(eq(groups.id, groupId))
  return g?.teamId ?? null
}

// ── Group-scoped (legacy) ────────────────────────────────────────────────────

export const listDesignSystems = (ctx: Ctx, groupId: string) =>
  ctx.db
    .select()
    .from(groupDesignSystems)
    .where(eq(groupDesignSystems.groupId, groupId))
    .orderBy(desc(groupDesignSystems.createdAt))

export async function createDesignSystem(
  ctx: Ctx,
  groupId: string,
  userId: string,
  req: CreateGroupDesignSystemReq,
) {
  const teamId = await teamIdOfGroup(ctx, groupId)
  const designMd = req.designMd ?? null
  const [row] = await ctx.db
    .insert(groupDesignSystems)
    .values({
      teamId,
      groupId,
      title: titleOf(req),
      description: descriptionOf(req),
      designMd,
      tokensCss: resolveTokensCss(designMd, undefined),
      url: req.url ?? null,
      repo: req.repo ?? null,
      createdBy: userId,
    })
    .returning()
  return row as GroupDesignSystem
}

export async function findDesignSystem(ctx: Ctx, groupId: string, id: string) {
  if (!isUuid(id)) return null
  const [row] = await ctx.db
    .select()
    .from(groupDesignSystems)
    .where(and(eq(groupDesignSystems.groupId, groupId), eq(groupDesignSystems.id, id)))
  return row ?? null
}

/** The importer or a group admin. */
export async function deleteDesignSystem(
  ctx: Ctx,
  groupId: string,
  id: string,
  me: { id: string; isAdmin: boolean },
) {
  const row = (await findDesignSystem(ctx, groupId, id)) ?? fail('not_found', '设计系统不存在')
  if (row.createdBy !== me.id && !me.isAdmin) fail('forbidden', '只有导入的人或群管理员可以删除')
  await ctx.db.delete(groupDesignSystems).where(eq(groupDesignSystems.id, row.id))
}

// ── Team-scoped (unified) ────────────────────────────────────────────────────

export async function listTeamDesignSystems(ctx: Ctx, teamId: string): Promise<DesignSystemDto[]> {
  const rows = await ctx.db
    .select({ ds: groupDesignSystems, creatorName: users.name })
    .from(groupDesignSystems)
    .leftJoin(users, eq(users.id, groupDesignSystems.createdBy))
    .where(and(eq(groupDesignSystems.teamId, teamId), isNull(groupDesignSystems.groupId)))
    .orderBy(desc(groupDesignSystems.updatedAt), desc(groupDesignSystems.createdAt))
  return rows.map((r) => fullDesignSystemDto(r.ds, { creatorName: r.creatorName }))
}

export async function listLegacyGroupDesignSystems(
  ctx: Ctx,
  teamId: string,
  userId: string,
): Promise<DesignSystemDto[]> {
  const rows = await ctx.db
    .select({ ds: groupDesignSystems, creatorName: users.name, groupTitle })
    .from(groupDesignSystems)
    .innerJoin(
      groups,
      and(eq(groups.id, groupDesignSystems.groupId), eq(groups.teamId, teamId), isNull(groups.archivedAt)),
    )
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .leftJoin(users, eq(users.id, groupDesignSystems.createdBy))
    .where(isNotNull(groupDesignSystems.groupId))
    .orderBy(desc(groupDesignSystems.createdAt))
  return rows.map((r) =>
    fullDesignSystemDto(r.ds, {
      creatorName: r.creatorName,
      groupTitle: translateGroupTitle(r.groupTitle),
    }),
  )
}

export async function listBuiltinDesignSystems(ctx: Ctx, teamId: string): Promise<BuiltinDesignSystemDto[]> {
  const rows = await ctx.db
    .select({
      pluginId: plugins.id,
      pluginName: plugins.name,
      manifest: pluginVersions.manifest,
      files: pluginVersions.files,
    })
    .from(plugins)
    .innerJoin(pluginVersions, eq(pluginVersions.id, plugins.versionId))
    .where(
      and(
        eq(plugins.type, 'plugin'),
        eq(plugins.status, 'listed'),
        or(eq(plugins.scope, 'platform'), and(eq(plugins.scope, 'team'), eq(plugins.teamId, teamId))),
      ),
    )

  // Prefer web-prototype presets first, then other creation plugins shipping design systems.
  const sorted = [...rows].sort((a, b) => {
    const aProto = a.pluginName === 'web-prototype' ? 0 : 1
    const bProto = b.pluginName === 'web-prototype' ? 0 : 1
    return aProto - bProto || a.pluginName.localeCompare(b.pluginName)
  })

  const out: BuiltinDesignSystemDto[] = []
  const seen = new Set<string>()
  for (const row of sorted) {
    const m = row.manifest as PluginManifest
    if (!m.entry || !m.designSystems.length) continue
    // Focus on prototype/web presets first; avoid duplicate ids across plugins.
    const files = row.files as SkillFile[]
    for (const ds of m.designSystems) {
      if (seen.has(ds.id)) continue
      seen.add(ds.id)
      const read = (name: string) => {
        const f = files.find((x) => x.path === `skills/${m.entry}/${ds.dir}/${name}`)
        return f ? Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8') : null
      }
      out.push({
        id: ds.id,
        title: ds.title,
        description: ds.description,
        category: ds.category,
        swatches: ds.swatches,
        pluginId: row.pluginId,
        pluginTitle: m.title,
        designMd: read('DESIGN.md'),
        tokensCss: read('tokens.css'),
      })
    }
  }
  return out
}

export async function designSystemCatalog(
  ctx: Ctx,
  teamId: string,
  userId: string,
): Promise<DesignSystemCatalogDto> {
  const [presets, team, legacyGroups] = await Promise.all([
    listBuiltinDesignSystems(ctx, teamId),
    listTeamDesignSystems(ctx, teamId),
    listLegacyGroupDesignSystems(ctx, teamId, userId),
  ])
  return { presets, team, legacyGroups }
}

export async function findTeamDesignSystem(ctx: Ctx, teamId: string, id: string) {
  if (!isUuid(id)) return null
  const [row] = await ctx.db
    .select()
    .from(groupDesignSystems)
    .where(
      and(
        eq(groupDesignSystems.id, id),
        eq(groupDesignSystems.teamId, teamId),
        isNull(groupDesignSystems.groupId),
      ),
    )
  return row ?? null
}

/**
 * Resolves a custom design system accessible in `groupId` / `teamId`:
 * - `team:<uuid>` → team-wide row of `teamId`
 * - `group:<uuid>` → group row of `groupId` (or promoted team-wide row of `teamId`)
 * - raw `<uuid>` (legacy apply-design-system callers) → group row first, else team-wide row of `teamId`
 */
export async function findAccessibleDesignSystem(
  ctx: Ctx,
  scope: { groupId: string; teamId?: string | null },
  keyOrId: string,
): Promise<{ row: GroupDesignSystem; kind: 'team' | 'group' } | null> {
  const teamId = scope.teamId ?? (await teamIdOfGroup(ctx, scope.groupId))
  const teamKey = teamDesignSystemId(keyOrId)
  if (teamKey !== null) {
    if (!teamId) return null
    const row = await findTeamDesignSystem(ctx, teamId, teamKey)
    return row ? { row, kind: 'team' } : null
  }
  const groupKey = groupDesignSystemId(keyOrId)
  if (groupKey !== null) {
    const inGroup = await findDesignSystem(ctx, scope.groupId, groupKey)
    if (inGroup) return { row: inGroup, kind: 'group' }
    // Allow previously promoted legacy group design systems to keep resolving.
    if (teamId) {
      const promoted = await findTeamDesignSystem(ctx, teamId, groupKey)
      if (promoted) return { row: promoted, kind: 'team' }
    }
    return null
  }
  if (!isUuid(keyOrId)) return null
  const inGroup = await findDesignSystem(ctx, scope.groupId, keyOrId)
  if (inGroup) return { row: inGroup, kind: 'group' }
  if (teamId) {
    const inTeam = await findTeamDesignSystem(ctx, teamId, keyOrId)
    if (inTeam) return { row: inTeam, kind: 'team' }
  }
  return null
}

export async function createTeamDesignSystem(
  ctx: Ctx,
  teamId: string,
  userId: string,
  req: CreateDesignSystemReq,
): Promise<DesignSystemDto> {
  const designMd = req.designMd ?? null
  const tokensCss = resolveTokensCss(designMd, req.tokensCss)
  const [row] = await ctx.db
    .insert(groupDesignSystems)
    .values({
      teamId,
      groupId: null,
      title: titleOf(req),
      description: descriptionOf(req),
      designMd,
      tokensCss,
      url: req.url ?? null,
      repo: req.repo ?? null,
      createdBy: userId,
    })
    .returning()
  const [creator] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId))
  return fullDesignSystemDto(row as GroupDesignSystem, { creatorName: creator?.name ?? null })
}

export async function updateTeamDesignSystem(
  ctx: Ctx,
  teamId: string,
  id: string,
  me: { id: string; isTeamAdmin: boolean },
  req: UpdateDesignSystemReq,
): Promise<DesignSystemDto> {
  const row = (await findTeamDesignSystem(ctx, teamId, id)) ?? fail('not_found', '设计系统不存在')
  if (row.createdBy !== me.id && !me.isTeamAdmin) fail('forbidden', '只有创建人或团队管理员可以编辑')
  const nextDesignMd = req.designMd !== undefined ? req.designMd || null : row.designMd
  const nextUrl = req.url !== undefined ? req.url || null : row.url
  const nextRepo = req.repo !== undefined ? req.repo || null : row.repo
  const nextTokensCss =
    req.tokensCss !== undefined
      ? req.tokensCss || null
      : req.designMd !== undefined
        ? nextDesignMd
          ? compileDesignMdTokens(nextDesignMd)
          : null
        : row.tokensCss
  if (!nextDesignMd && !nextTokensCss && !nextUrl && !nextRepo)
    fail('invalid', '请粘贴 DESIGN.md，或填写参考网站、参考仓库')
  const [updated] = await ctx.db
    .update(groupDesignSystems)
    .set({
      title: req.title ?? row.title,
      description:
        req.description !== undefined
          ? req.description || (nextDesignMd ? designMdDescription(nextDesignMd) : '')
          : row.description,
      designMd: nextDesignMd,
      tokensCss: nextTokensCss,
      url: nextUrl,
      repo: nextRepo,
      updatedAt: ctx.now(),
    })
    .where(eq(groupDesignSystems.id, row.id))
    .returning()
  const [creator] = await ctx.db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, (updated as GroupDesignSystem).createdBy))
  return fullDesignSystemDto(updated as GroupDesignSystem, { creatorName: creator?.name ?? null })
}

export async function deleteTeamDesignSystem(
  ctx: Ctx,
  teamId: string,
  id: string,
  me: { id: string; isTeamAdmin: boolean },
) {
  const row = (await findTeamDesignSystem(ctx, teamId, id)) ?? fail('not_found', '设计系统不存在')
  if (row.createdBy !== me.id && !me.isTeamAdmin) fail('forbidden', '只有创建人或团队管理员可以删除')
  await ctx.db.delete(groupDesignSystems).where(eq(groupDesignSystems.id, row.id))
}

/** Promotes a legacy group-imported design system to team-wide (`groupId = null`). */
export async function promoteGroupDesignSystem(
  ctx: Ctx,
  teamId: string,
  id: string,
  me: { id: string; isTeamAdmin: boolean },
): Promise<DesignSystemDto> {
  if (!isUuid(id)) return fail('not_found', '设计系统不存在')
  const [row] = await ctx.db
    .select({ ds: groupDesignSystems, isAdmin: groupMembers.isAdmin })
    .from(groupDesignSystems)
    .innerJoin(
      groups,
      and(eq(groups.id, groupDesignSystems.groupId), eq(groups.teamId, teamId), isNull(groups.archivedAt)),
    )
    .leftJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, me.id)))
    .where(eq(groupDesignSystems.id, id))
  if (!row) return fail('not_found', '设计系统不存在')
  if (row.ds.createdBy !== me.id && !row.isAdmin && !me.isTeamAdmin)
    fail('forbidden', '只有导入的人或管理员可以升级为团队共享')
  const [updated] = await ctx.db
    .update(groupDesignSystems)
    .set({ teamId, groupId: null, updatedAt: ctx.now() })
    .where(eq(groupDesignSystems.id, row.ds.id))
    .returning()
  const [creator] = await ctx.db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, (updated as GroupDesignSystem).createdBy))
  return fullDesignSystemDto(updated as GroupDesignSystem, { creatorName: creator?.name ?? null })
}
