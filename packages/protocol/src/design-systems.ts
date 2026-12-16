import { z } from 'zod'
import { ArtifactDesignSystem } from './artifacts.js'
import { CREATION_INPUT_MAX } from './plugins.js'
import { tokenValueOk } from './styles.js'

const TEAM_DS = 'team:'
/** CreationReq / NewWorkReq designSystemId of a team-scoped design system. */
export const teamDesignSystemKey = (id: string) => `${TEAM_DS}${id}`
export const teamDesignSystemId = (key: string | null) =>
  key?.startsWith(TEAM_DS) ? key.slice(TEAM_DS.length) : null

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---/
const KEY_LINE = /^(\s*)([^\s:#][^:]*?):(?:\s+(.*))?$/
const TOKEN_NAME = /^[a-z0-9][a-z0-9-]*$/i

function unquote(raw: string): string {
  const s = raw.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    return s.slice(1, -1).trim()
  // Strip trailing inline YAML comment on unquoted scalars.
  return s.replace(/\s+#.*$/, '').trim()
}

function frontMatterText(md: string): string {
  return FENCE.exec(md)?.[1] ?? ''
}

/** A DESIGN.md's front-matter `description` (trimmed, up to 200 chars); '' when absent. */
export function designMdDescription(md: string): string {
  const fm = frontMatterText(md)
  if (!fm) return ''
  const m = /^description:\s*(.+?)\s*$/m.exec(fm)
  return m?.[1] ? unquote(m[1]).slice(0, 200) : ''
}

function parseInlineMap(raw: string): Record<string, string> {
  const inner = raw.trim()
  if (!inner.startsWith('{') || !inner.endsWith('}')) return {}
  const out: Record<string, string> = {}
  for (const part of inner.slice(1, -1).split(',')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const k = unquote(part.slice(0, colon))
    const v = unquote(part.slice(colon + 1))
    if (k && v) out[k] = v
  }
  return out
}

const DEFAULT_FALLBACK_FONT =
  '-apple-system, "Helvetica Neue", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

/**
 * Compiles `tokens.css` from a DESIGN.md's YAML front matter (`colors`, `rounded`, `spacing`, `typography`),
 * matching the web-prototype kit convention. Returns null when no valid tokens are found.
 */
export function compileDesignMdTokens(md: string): string | null {
  const fm = frontMatterText(md)
  if (!fm) return null
  const lines = fm.split(/\r?\n/)
  let name = ''
  const colors: [string, string][] = []
  const rounded: [string, string][] = []
  const spacing: [string, string][] = []
  const typography = new Map<
    string,
    { fontFamily?: string; fontSize?: string; fontWeight?: string; lineHeight?: string }
  >()

  const stack: { indent: number; key: string }[] = []
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const m = KEY_LINE.exec(line)
    if (!m) continue
    const indent = (m[1] as string).length
    const key = unquote(m[2] as string)
    const rawVal = (m[3] ?? '').trim()
    while (stack.length && (stack.at(-1) as { indent: number }).indent >= indent) stack.pop()
    stack.push({ indent, key })

    const path = stack.map((s) => s.key)
    if (path.length === 1 && path[0] === 'name' && rawVal) {
      name = unquote(rawVal)
      continue
    }
    if (path.length === 2 && rawVal) {
      const [section, token] = path as [string, string]
      if (section === 'typography' && TOKEN_NAME.test(token) && rawVal.startsWith('{')) {
        const inline = parseInlineMap(rawVal)
        typography.set(token, { ...(typography.get(token) ?? {}), ...inline })
        continue
      }
      if (!TOKEN_NAME.test(token)) continue
      const val = unquote(rawVal)
      if (!tokenValueOk(val)) continue
      if (section === 'colors') colors.push([token, val])
      else if (section === 'rounded') rounded.push([token, val])
      else if (section === 'spacing') spacing.push([token, val])
      continue
    }
    if (path.length === 3 && path[0] === 'typography' && rawVal) {
      const token = path[1] as string
      const prop = path[2] as string
      if (!TOKEN_NAME.test(token)) continue
      const val = unquote(rawVal)
      if (!tokenValueOk(val)) continue
      const entry = typography.get(token) ?? {}
      if (prop === 'fontFamily' || prop === 'fontSize' || prop === 'fontWeight' || prop === 'lineHeight') {
        entry[prop] = val
        typography.set(token, entry)
      }
    }
  }

  const typeEntries = [...typography.entries()].filter(([, t]) => t.fontSize || t.fontWeight || t.lineHeight)
  if (!colors.length && !rounded.length && !spacing.length && !typeEntries.length) return null

  const firstFamily = typeEntries.map(([, t]) => t.fontFamily).find(Boolean)
  const fontStack = firstFamily
    ? tokenValueOk(`"${firstFamily.replaceAll('"', '')}", ${DEFAULT_FALLBACK_FONT}`)
      ? `"${firstFamily.replaceAll('"', '')}", ${DEFAULT_FALLBACK_FONT}`
      : `system-ui, ${DEFAULT_FALLBACK_FONT}`
    : null

  const rootLines: string[] = []
  for (const [k, v] of colors) rootLines.push(`  --color-${k}: ${v};`)
  if (rounded.length) {
    if (rootLines.length) rootLines.push('')
    for (const [k, v] of rounded) rootLines.push(`  --rounded-${k}: ${v};`)
  }
  if (spacing.length) {
    if (rootLines.length) rootLines.push('')
    for (const [k, v] of spacing) rootLines.push(`  --space-${k}: ${v};`)
  }
  if (typeEntries.length) {
    if (rootLines.length) rootLines.push('')
    if (fontStack) rootLines.push(`  --font-sans: ${fontStack};`)
    for (const [k, t] of typeEntries) {
      if (t.fontSize && tokenValueOk(t.fontSize)) rootLines.push(`  --text-${k}-size: ${t.fontSize};`)
      if (t.fontWeight && tokenValueOk(t.fontWeight)) rootLines.push(`  --text-${k}-weight: ${t.fontWeight};`)
      if (t.lineHeight && tokenValueOk(t.lineHeight))
        rootLines.push(`  --text-${k}-leading: ${t.lineHeight};`)
    }
  }

  const typeRules = typeEntries.map(([k, t]) => {
    const props = [
      ...(fontStack ? ['font-family: var(--font-sans)'] : []),
      ...(t.fontSize ? [`font-size: var(--text-${k}-size)`] : []),
      ...(t.fontWeight ? [`font-weight: var(--text-${k}-weight)`] : []),
      ...(t.lineHeight ? [`line-height: var(--text-${k}-leading)`] : []),
    ]
    return `.t-${k} { ${props.join('; ')}; }`
  })

  const header = `/* ${name || 'Design System'} — generated from DESIGN.md front matter. */`
  return [header, ':root {', ...rootLines, '}', ...(typeRules.length ? ['', ...typeRules] : []), ''].join(
    '\n',
  )
}

/** A custom design system (team-wide when `groupId` is null, or legacy group-scoped). */
export const DesignSystemDto = z.object({
  id: z.string(),
  teamId: z.string().nullable(),
  groupId: z.string().nullable(),
  groupTitle: z.string().nullable().optional(),
  title: z.string(),
  description: z.string(),
  swatches: z.array(z.string()),
  designMd: z.string().nullable(),
  tokensCss: z.string().nullable(),
  url: z.string().nullable(),
  repo: z.string().nullable(),
  createdBy: z.string(),
  creatorName: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type DesignSystemDto = z.infer<typeof DesignSystemDto>

/** Built-in design system preset shipped by a plugin, with full source for preview & fork. */
export const BuiltinDesignSystemDto = ArtifactDesignSystem.extend({
  pluginId: z.string(),
  pluginTitle: z.string(),
  designMd: z.string().nullable(),
  tokensCss: z.string().nullable(),
})
export type BuiltinDesignSystemDto = z.infer<typeof BuiltinDesignSystemDto>

/** GET /api/design-systems — unified catalog for the current team. */
export const DesignSystemCatalogDto = z.object({
  presets: z.array(BuiltinDesignSystemDto),
  team: z.array(DesignSystemDto),
  legacyGroups: z.array(DesignSystemDto),
})
export type DesignSystemCatalogDto = z.infer<typeof DesignSystemCatalogDto>

/** POST /api/design-systems — creates a team-wide design system. */
export const CreateDesignSystemReq = z
  .object({
    title: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().max(200).optional(),
    designMd: z.string().trim().min(1).max(CREATION_INPUT_MAX).optional(),
    tokensCss: z.string().trim().min(1).max(CREATION_INPUT_MAX).optional(),
    url: z.string().trim().url('参考网站地址格式不正确').max(500).optional(),
    repo: z.string().trim().min(1).max(500).optional(),
  })
  .refine((r) => r.designMd || r.tokensCss || r.url || r.repo, '请粘贴 DESIGN.md，或填写参考网站、参考仓库')
export type CreateDesignSystemReq = z.infer<typeof CreateDesignSystemReq>

/** PATCH /api/design-systems/:id — updates a team-wide design system. */
export const UpdateDesignSystemReq = z.object({
  title: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(200).optional(),
  designMd: z.string().trim().max(CREATION_INPUT_MAX).nullable().optional(),
  tokensCss: z.string().trim().max(CREATION_INPUT_MAX).nullable().optional(),
  url: z.string().trim().url('参考网站地址格式不正确').max(500).nullable().optional(),
  repo: z.string().trim().max(500).nullable().optional(),
})
export type UpdateDesignSystemReq = z.infer<typeof UpdateDesignSystemReq>

/** PUT /api/artifacts/:id/design-system — sets the design system chosen for an artifact (especially before v1). */
export const ArtifactDesignSystemReq = z.object({
  designSystemId: z.string().max(80).nullable(),
})
export type ArtifactDesignSystemReq = z.infer<typeof ArtifactDesignSystemReq>
