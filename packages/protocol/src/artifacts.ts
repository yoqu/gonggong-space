import { z } from 'zod'
import { ArtifactKind } from './artifact-kind.js'
import { ArtifactLinkDisplay, ArtifactLinkRatio, LinkFields, LinkSize } from './artifact-links.js'
import {
  ARTIFACT_PAGE_GROUPS_MAX,
  ArtifactRefFile,
  ArtifactRefKind,
  ArtifactScreenId,
  GgArtifactManifest,
  GgArtifactPageGroup,
} from './artifact-manifest.js'
import { ArtifactAnchor, ArtifactDocFile, ArtifactRuleFile } from './artifact-rules.js'
import { ArtifactStateKey } from './artifact-states.js'
import { RunStatus } from './common.js'
import { StyleProp, styleValueOk, tokenValueOk } from './styles.js'
import { SyncHash, SyncPath, syncRootText } from './sync.js'

// ── Artifacts (docs/archive/2026-11/产物托管与编辑-开发计划.md): server-hosted, versioned design/<slug>/ folders ────

export const ARTIFACT_FILE_MAX_BYTES = 10 * 1024 * 1024
export const ARTIFACT_VERSION_MAX_BYTES = 200 * 1024 * 1024
export const ARTIFACT_MAX_FILES = 500
/** Lint issues a run's context carries about the artifacts it works on. */
export const ARTIFACT_CONTEXT_ISSUES_MAX = 20

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/
/** `design/<slug>`, unique in the group. */
export const ArtifactDir = z.string().regex(/^design\/[a-z0-9][a-z0-9-]{0,63}$/)
/** An editable HTML file: a screen of an L1 artifact, or the single page of an L0 one. */
export const ArtifactHtmlFile = z.string().regex(/^(screens\/[a-z0-9]+(-[a-z0-9]+)*\.html|index\.html)$/)
/** An element of a version's HTML: the start offset of its tag in the stored source, injected as `data-gg-id`. */
export const GgId = z.string().regex(/^\d{1,9}$/)

// ── Versions ────────────────────────────────────────────────────────────────
/** No dot-file segment and no `node_modules`: the daemon never uploads them and refuses to check them out. */
const ArtifactPath = SyncPath.refine(
  (p) => p.split('/').every((s) => !s.startsWith('.') && s !== 'node_modules'),
  {
    message: '路径无效',
  },
)
export const ArtifactFile = z.object({
  path: ArtifactPath,
  hash: SyncHash,
  size: z.number().int().min(0).max(ARTIFACT_FILE_MAX_BYTES),
})
export type ArtifactFile = z.infer<typeof ArtifactFile>
/** At most ARTIFACT_MAX_FILES unique paths totalling ARTIFACT_VERSION_MAX_BYTES. */
export const ArtifactFiles = z
  .array(ArtifactFile)
  .max(ARTIFACT_MAX_FILES)
  .superRefine((files, ctx) => {
    if (new Set(files.map((f) => f.path)).size !== files.length)
      ctx.addIssue({ code: 'custom', message: '路径重复' })
    if (files.reduce((n, f) => n + f.size, 0) > ARTIFACT_VERSION_MAX_BYTES)
      ctx.addIssue({ code: 'custom', message: '超出单版大小上限' })
  })

/**
 * What a version's `digest` is the sha256 of: the sync root text (`syncRootText`) of its files with `exec` false, so
 * the daemon reuses its sync root hash to tell whether its local copy matches.
 */
export const artifactDigestText = (files: readonly { path: string; hash: string }[]) =>
  syncRootText(files.map((f) => ({ path: f.path, hash: f.hash, exec: false })))

/** A design-rule finding of a version (never blocks it); the next run's context lists them for the agent to fix. */
export const LintIssue = z.object({
  code: z.string(),
  file: z.string().optional(),
  message: z.string(),
  severity: z.literal('warn'),
})
export type LintIssue = z.infer<typeof LintIssue>

/** `run`: uploaded after a run; `edit`: the panel's direct edits; `local`: changes found on the machine before a run; `host`: a hosted site's upload. */
export const ArtifactVersionSource = z.enum(['run', 'edit', 'local', 'host'])
export type ArtifactVersionSource = z.infer<typeof ArtifactVersionSource>
/** `manual`: named milestone; `auto`: auto-saved version / AI run / restore; `action`: per-step edit inside a session. */
export const ArtifactVersionKind = z.enum(['manual', 'auto', 'action'])
export type ArtifactVersionKind = z.infer<typeof ArtifactVersionKind>
export const ArtifactVersionDto = z.object({
  id: z.string(),
  artifactId: z.string(),
  /** 1, 2, … within the artifact. */
  n: z.number().int().min(1),
  parentVersionId: z.string().nullable(),
  source: ArtifactVersionSource,
  kind: ArtifactVersionKind.optional(),
  label: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  runId: z.string().nullable(),
  userId: z.string().nullable(),
  files: z.array(ArtifactFile),
  digest: SyncHash,
  thumbnailUrl: z.string().nullable(),
  /**
   * `thumbnailUrl` is an ancestor's: a version without one of its own yet (a `local` one is uploaded before the turn,
   * an `edit` one waits for the bot's machine to take it) shows the nearest ancestor's that has one.
   */
  thumbnailStale: z.boolean().optional(),
  /**
   * One PNG per screen of the manifest, taken by the daemon after the version (the canvas copies them as PNG): PUT
   * /api/daemon/…/artifacts/:id/versions/:vid/screens/:screenId/thumbnail, read at `url`. A screen without its own
   * shows the nearest ancestor's of the same screen, `stale`.
   */
  screenThumbs: z
    .array(z.object({ screenId: ArtifactScreenId, url: z.string(), stale: z.boolean().optional() }))
    .optional(),
  /** Its parent was not the head when it was submitted: a candidate a member adopts or hands to the AI to merge. */
  stale: z.boolean(),
  issues: z.array(LintIssue),
  createdAt: z.string(),
  /** The bot of `runId` or the user of `userId`. */
  authorName: z.string().nullable(),
  /** Avatar URL of the author user or bot. */
  authorAvatar: z.string().nullable().optional(),
  /** Human user id who performed the edit or initiated the AI run. */
  editorId: z.string().nullable().optional(),
  /** Human editor display name (resolves `runs.originUserId` for AI-assisted versions). */
  editorName: z.string().nullable().optional(),
  /** Avatar URL of the human editor. */
  editorAvatar: z.string().nullable().optional(),
})
export type ArtifactVersionDto = z.infer<typeof ArtifactVersionDto>
export const ArtifactVersionSummary = ArtifactVersionDto.omit({ files: true })
export type ArtifactVersionSummary = z.infer<typeof ArtifactVersionSummary>
/** A `data-gg-link` of a screen: `to` may name a screen that does not exist (a lint issue). */
export const ArtifactLink = z.object({
  from: ArtifactScreenId,
  to: z.string(),
  /** The linking element (its `data-gg-id`). */
  ggId: GgId,
  /** Its text, trimmed and truncated. */
  text: z.string(),
})
export type ArtifactLink = z.infer<typeof ArtifactLink>
/**
 * GET /api/artifacts/:id/versions/:versionId — with its own gg-artifact.json (null for L0 or an invalid one) and the
 * links between its screens (empty for L0).
 */
export const ArtifactVersionDetail = ArtifactVersionDto.extend({
  manifest: GgArtifactManifest.nullable(),
  links: z.array(ArtifactLink),
  /** Screens whose file differs from the parent version's (none for a first version): 本版改动 on the canvas. */
  changedScreens: z.array(ArtifactScreenId).optional(),
})
export type ArtifactVersionDetail = z.infer<typeof ArtifactVersionDetail>

/**
 * Who may open an artifact: `private` its creator, its bot's owner and the group admins; `group` the group's members;
 * `team` also the members of the group's team, read-only (view and present) unless they are in the group.
 */
export const ArtifactVisibility = z.enum(['private', 'group', 'team'])
export type ArtifactVisibility = z.infer<typeof ArtifactVisibility>
/** What the caller may do with an artifact: `view` only looks and presents (anyone outside the group). */
export const ArtifactAccess = z.enum(['edit', 'view'])
export type ArtifactAccess = z.infer<typeof ArtifactAccess>

const ScreenRef = z.object({ id: z.string(), title: z.string() })

/**
 * What a live run is writing in an artifact (plan 原型协作 P1), from its daemon's artifact.activity: the screens whose
 * file it changed since it checked the artifact out, and `global` when it changed anything else (tokens.css, DESIGN.md,
 * the manifest, rules, an L0 page). Never stored.
 */
export const ArtifactActivityDto = z.object({
  runId: z.string(),
  botId: z.string(),
  /** The artifact's title, for the run card. */
  title: z.string(),
  /** Titled by the head's manifest (the id when it has none). */
  screens: z.array(ScreenRef),
  global: z.boolean(),
})
export type ArtifactActivityDto = z.infer<typeof ArtifactActivityDto>

export const ArtifactDto = z.object({
  id: z.string(),
  groupId: z.string(),
  title: z.string(),
  dir: ArtifactDir,
  pluginId: z.string().nullable(),
  pluginVersionId: z.string().nullable(),
  designSystemId: z.string().nullable(),
  /** null until the first version arrives. */
  headVersionId: z.string().nullable(),
  head: ArtifactVersionSummary.nullable().optional(),
  /** The head's gg-artifact.json; absent for L0 artifacts (rendered from index.html). */
  manifest: GgArtifactManifest.nullable().optional(),
  /**
   * Undo / Redo targets for POST …/versions/:versionId/restore, which only moves the head: the head's parent, and the
   * latest non-stale version whose parent is the head. Sent by GET /api/artifacts/:id.
   */
  undoVersionId: z.string().nullable().optional(),
  redoVersionId: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  /**
   * A live run has it checked out. Members still edit: a version the run submits on an older head is merged file by
   * file when the changes do not overlap, else kept as a stale candidate.
   */
  running: z.boolean(),
  /** That run's bot and status (the canvas shows who is at it). */
  runner: z
    .object({ botId: z.string(), status: z.enum(['running', 'awaiting_approval', 'awaiting_answer']) })
    .nullable()
    .optional(),
  /** What live runs are writing in it now (artifact.activity events keep it current). */
  activity: z.array(ArtifactActivityDto).optional(),
  /** Its bot has triggered runs waiting for its machine to come online (offline_wait); they run once it does. */
  queued: z.boolean(),
  queuedRunCount: z.number().int().min(0),
  /** Starred screen ids (PUT /api/artifacts/:id/favorites); not versioned. */
  favorites: z.array(z.string()),
  /** The bot it was created for: the canvas hands AI instructions to it by default. */
  botId: z.string().nullable(),
  visibility: ArtifactVisibility,
  /** The work owner (`createdBy` user id); owns full view/edit/share/manage permissions. */
  createdBy: z.string().nullable(),
  /** Owner display name; sent by GET /api/artifacts/:id and mutation responses. */
  creatorName: z.string().nullable().optional(),
  /** Bound group title (empty when unbound in personal works space); sent by artifact detail endpoints. */
  groupTitle: z.string().optional(),
  /** Kind of the artifact's home space (`group` when bound to a group, `works` when unbound, `dm` for DM, `task` for personal task). */
  groupKind: z.enum(['group', 'dm', 'works', 'task']).optional(),
  /** Hosted static site (uploaded built dir, not an editable design artifact). */
  site: z.boolean().optional(),
  kind: ArtifactKind,
  /** Platform editor build version pinned at creation (null for prototype/site). */
  editorVersion: z.string().nullable().optional(),
  /** The caller's access; sent by GET /api/artifacts/:id. */
  access: ArtifactAccess.optional(),
  /** The caller may manage permissions, visibility, bound group and share link (owner, or legacy fallback). */
  canManage: z.boolean().optional(),
  /** The team of the artifact's group; sent by GET /api/artifacts/:id so deep links can switch teams. */
  teamId: z.string().optional(),
})
export type ArtifactDto = z.infer<typeof ArtifactDto>

/** PATCH /api/artifacts/:id — renames it (its card follows); answers its ArtifactDto. */
export const ArtifactPatchReq = z.object({ title: z.string().trim().min(1).max(80) })
export type ArtifactPatchReq = z.infer<typeof ArtifactPatchReq>
/**
 * POST /api/artifacts/:id/move — binds/moves it to a group the caller is in, or `null` to unbind into the owner's
 * standalone works space (owner only), keeping its versions, previews and share link. Answers its ArtifactDto.
 */
export const ArtifactMoveReq = z.object({ groupId: z.uuid().nullable() })
export type ArtifactMoveReq = z.infer<typeof ArtifactMoveReq>
/** PUT /api/artifacts/:id/owner — transfers ownership to another member of the same team (owner only). */
export const ArtifactOwnerReq = z.object({
  userId: z.uuid(),
  keepCollaborator: z.boolean().optional(),
})
export type ArtifactOwnerReq = z.infer<typeof ArtifactOwnerReq>
/**
 * POST /api/artifacts/:id/post — shares the work into a group chat the caller is in, as a card for discussion: its own
 * group, or another of its team's groups once it is visible to the team. Answers 204.
 */
export const ArtifactPostReq = z.object({ groupId: z.uuid() })
export type ArtifactPostReq = z.infer<typeof ArtifactPostReq>
// POST /api/artifacts/:id/duplicate — a new artifact in the group whose v1 is a copy of the head (new `dir`, its own
// card); answers the new ArtifactDto. POST /api/artifacts/:id/archive deletes one: archived artifacts leave the
// group's list and are no longer checked out by runs.

/**
 * MessageDto.canvas — what the canvas had selected when the message was sent (composer context, a menu command or
 * sent annotations), for its bubble; screen titles are as of then.
 */
export const MessageCanvas = z.object({
  artifactId: z.string(),
  title: z.string(),
  screens: z.array(ScreenRef),
  elements: z.array(z.object({ file: ArtifactHtmlFile, ggId: GgId, label: z.string() })),
  /** Reference nodes sent along (ArtifactContext.refs). */
  refs: z.array(ScreenRef).optional(),
})
export type MessageCanvas = z.infer<typeof MessageCanvas>
/**
 * RunDto.artifacts — a version the run made (`source` run), with the screens whose file it added or changed against
 * its parent: the run card's 「在画布中查看」.
 */
export const RunArtifact = z.object({
  artifactId: z.string(),
  title: z.string(),
  versionId: z.string(),
  n: z.number().int().min(1),
  changedScreens: z.array(ScreenRef),
  /** Kept as a candidate, not the head: the run was told to change other artifacts, or the head moved on. */
  candidate: z.boolean().optional(),
})
export type RunArtifact = z.infer<typeof RunArtifact>

/** The artifact card (message `card`), updated in place as versions arrive. */
export const ArtifactCard = z.object({
  type: z.literal('artifact'),
  artifactId: z.string(),
  title: z.string(),
  /** The head's `n`; null while the first version is being generated. */
  versionN: z.number().int().nullable(),
  status: z.enum(['generating', 'ready', 'stale-candidate']),
  thumbnailUrl: z.string().nullable(),
  /** See ArtifactVersionDto.thumbnailStale. */
  thumbnailStale: z.boolean().optional(),
  issueCount: z.number().int().min(0),
  /** Absent on cards written before visibility existed: `group`. */
  visibility: ArtifactVisibility.optional(),
  createdBy: z.string().nullable().optional(),
})
export type ArtifactCard = z.infer<typeof ArtifactCard>

// ── Direct edits (3.5): spliced into the source by offset, one new version per save ──

/** How the prototype view moves to a link's target: `push-back` slides in from the left. */
export const ArtifactTransition = z.enum(['none', 'push', 'push-back', 'slide-up', 'fade'])
export type ArtifactTransition = z.infer<typeof ArtifactTransition>
export const EditableAttr = z.enum([
  'src',
  'href',
  'alt',
  'data-gg-link',
  'data-gg-transition',
  'data-gg-anchor',
])
export type EditableAttr = z.infer<typeof EditableAttr>
const RELATIVE_URL = /^(?![a-z][a-z0-9+.-]*:)(?![/\\])[^\s"'<>\\`]+$/i
const HTTP_URL = /^https?:\/\/[^\s"'<>\\`]+$/i
const HTTPS_URL = /^https:\/\/[^\s"'<>\\`]+$/i
export function attrValueOk(name: EditableAttr, value: string) {
  switch (name) {
    // A file of the artifact, or an image on the web (Stitch's Edit Image › Enter URL); https only, as previews are.
    case 'src':
      return value.length <= 2000 && (RELATIVE_URL.test(value) || HTTPS_URL.test(value))
    case 'href':
      return value.length <= 2000 && (RELATIVE_URL.test(value) || HTTP_URL.test(value))
    case 'alt':
      return value.length <= 500
    // Empty: removes the attribute.
    case 'data-gg-link':
      return value === '' || ArtifactScreenId.safeParse(value).success
    case 'data-gg-transition':
      return value === '' || ArtifactTransition.safeParse(value).success
    case 'data-gg-anchor':
      return value === '' || ArtifactAnchor.safeParse(value).success
  }
}

/**
 * A tokens.css a member may save whole: comments, `:root` rules of custom properties and `.t-*` type rules only — no
 * at-rules, `url(`, `expression`, `<` or escapes, so it cannot load anything or leave the stylesheet.
 */
export function tokensCssOk(css: string) {
  if (/@|url\(|expression|[<\\]/i.test(css)) return false
  const body = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  if (body.includes('/*')) return false
  const rule = /\s*([^{}]+?)\s*\{([^{}]*)\}/y
  let at = 0
  for (let m = rule.exec(body); m; m = rule.exec(body)) {
    at = rule.lastIndex
    const selectors = (m[1] ?? '').split(',').map((x) => x.trim())
    const root = selectors.every((x) => x === ':root')
    if (!root && !selectors.every((x) => /^\.t-[a-z0-9-]+$/.test(x))) return false
    for (const decl of (m[2] ?? '').split(';')) {
      if (!decl.trim()) continue
      const i = decl.indexOf(':')
      const name = decl.slice(0, i).trim()
      if (i < 0 || !(root ? /^--[a-z0-9-]+$/i : /^-?[a-z][a-z0-9-]*$/).test(name)) return false
      if (!tokenValueOk(decl.slice(i + 1))) return false
    }
  }
  return body.slice(at).trim() === ''
}

/** Files of an artifact a member may replace whole: the design system panel's, and the rule files (stored as plain text). */
export const ArtifactWholeFile = z.union([
  z.enum(['DESIGN.md', 'tokens.css']),
  ArtifactRuleFile,
  ArtifactDocFile,
])
export type ArtifactWholeFile = z.infer<typeof ArtifactWholeFile>
export const ARTIFACT_WHOLE_FILE_MAX_BYTES = 200 * 1024

const At = { file: ArtifactHtmlFile, ggId: GgId }
export const ArtifactEditOp = z.discriminatedUnion('kind', [
  /** Replaces the text of an element without child elements; HTML-escaped by the server. */
  z.object({ kind: z.literal('text'), ...At, text: z.string().max(5000) }),
  /** `value` null removes the attribute. */
  z
    .object({ kind: z.literal('attr'), ...At, name: EditableAttr, value: z.string().nullable() })
    .refine((o) => o.value === null || attrValueOk(o.name, o.value), {
      message: '属性值不合法',
      path: ['value'],
    }),
  /** Merged into the inline style; an empty value removes the property. */
  z
    .object({ kind: z.literal('style'), ...At, props: z.partialRecord(StyleProp, z.string()) })
    .superRefine((o, ctx) => {
      const entries = Object.entries(o.props)
      if (entries.length === 0) ctx.addIssue({ code: 'custom', path: ['props'], message: '没有样式' })
      for (const [k, v] of entries)
        if (v !== '' && !styleValueOk(v ?? '', k))
          ctx.addIssue({ code: 'custom', path: ['props', k], message: '样式值不合法' })
    }),
  /** An existing `--x` under `:root` in tokens.css. */
  z
    .object({ kind: z.literal('token'), name: z.string().regex(/^--[a-z0-9-]{1,64}$/), value: z.string() })
    .refine((o) => tokenValueOk(o.value), { message: '令牌值不合法', path: ['value'] }),
  z.object({ kind: z.literal('delete'), ...At }),
  /**
   * 墨刀's 热区: a transparent link over this rect of the page (document px, from its top left) to a screen, added at
   * the end of its body; edited and removed like any element after that.
   */
  z.object({
    kind: z.literal('hotspot'),
    file: ArtifactHtmlFile,
    rect: z.object({
      x: z.number().int().min(0).max(20000),
      y: z.number().int().min(0).max(100000),
      w: z.number().int().min(4).max(20000),
      h: z.number().int().min(4).max(100000),
    }),
    to: z.string().min(1).max(100),
    transition: ArtifactTransition.optional(),
  }),
  /** An uploaded image copied into `assets/`; the element's `src` points at it. */
  z.object({ kind: z.literal('asset'), ...At, uploadId: z.string() }),
  /** Replaces DESIGN.md or a rule file (stored as plain text; clients escape it) or tokens.css (see tokensCssOk). */
  z
    .object({ kind: z.literal('file'), path: ArtifactWholeFile, content: z.string() })
    .superRefine((o, ctx) => {
      if (new TextEncoder().encode(o.content).length > ARTIFACT_WHOLE_FILE_MAX_BYTES)
        ctx.addIssue({ code: 'custom', path: ['content'], message: '文件不能超过 200 KB' })
      else if (o.path === 'tokens.css' && !tokensCssOk(o.content))
        ctx.addIssue({
          code: 'custom',
          path: ['content'],
          message: 'tokens.css 只能包含令牌声明、注释和 .t-* 文字样式',
        })
    }),
  /**
   * Copies DESIGN.md and tokens.css of the design system `id` of the artifact's plugin version over the artifact's,
   * and makes it the artifact's design system.
   */
  z.object({
    kind: z.literal('design-system'),
    id: z
      .string()
      .regex(/^(?:(?:team|group):)?[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(64),
  }),
  /** Screen operations on gg-artifact.json (`duplicate` also copies the screen file). */
  z
    .object({
      kind: z.literal('manifest'),
      op: z.enum(['rename', 'duplicate', 'delete', 'reorder']),
      screenId: ArtifactScreenId,
      title: z.string().min(1).max(80).optional(),
      /** The screen's new position (`reorder`). */
      index: z.number().int().min(0).optional(),
    })
    .superRefine((o, ctx) => {
      if (o.op === 'rename' && o.title === undefined)
        ctx.addIssue({ code: 'custom', path: ['title'], message: '缺少标题' })
      if (o.op === 'reorder' && o.index === undefined)
        ctx.addIssue({ code: 'custom', path: ['index'], message: '缺少位置' })
    }),
  /**
   * The page list (多级分类): the page groups and every screen in its new order with its group. Group, ungroup,
   * move and reorder pages in one op; the screens must be exactly the manifest's.
   */
  z.object({
    kind: z.literal('pages'),
    groups: z.array(GgArtifactPageGroup).max(ARTIFACT_PAGE_GROUPS_MAX),
    screens: z
      .array(
        z.object({
          id: ArtifactScreenId,
          group: ArtifactScreenId.optional(),
          parent: ArtifactScreenId.optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
  /** Places the screen on the canvas. */
  z.object({
    kind: z.literal('screen-move'),
    screenId: ArtifactScreenId,
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  /** An upload (ARTIFACT_REF_TYPES) added as a reference node: `refs/<new id>.<ext>` plus its manifest entry. */
  z.object({ kind: z.literal('ref'), uploadId: z.string(), title: z.string().trim().min(1).max(120) }),
  /** Removes the reference node and its file. */
  z.object({ kind: z.literal('ref-delete'), id: ArtifactScreenId }),
  z.object({ kind: z.literal('ref-rename'), id: ArtifactScreenId, title: z.string().trim().min(1).max(80) }),
  /** Places the reference node on the canvas. */
  z.object({
    kind: z.literal('ref-move'),
    id: ArtifactScreenId,
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  /** Adds a link node (the server picks its id from the title or host). */
  z.object({
    kind: z.literal('link'),
    ...LinkFields,
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  }),
  /** Given fields replace the node's; `h` null drops it (a fixed ratio). */
  z.object({
    kind: z.literal('link-update'),
    id: ArtifactScreenId,
    title: LinkFields.title.optional(),
    display: ArtifactLinkDisplay.optional(),
    ratio: ArtifactLinkRatio.optional(),
    w: LinkSize.optional(),
    h: LinkSize.nullable().optional(),
  }),
  z.object({
    kind: z.literal('link-move'),
    id: ArtifactScreenId,
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  z.object({ kind: z.literal('link-delete'), id: ArtifactScreenId }),
])
export type ArtifactEditOp = z.infer<typeof ArtifactEditOp>
/** POST /api/artifacts/:id/edits — 409 when `baseVersionId` is not the head. */
export const ArtifactEditReq = z.object({
  baseVersionId: z.string(),
  ops: z.array(ArtifactEditOp).min(1).max(50),
  /** Editing session id for grouping per-step actions under one auto-saved version. */
  sessionId: z.string().trim().min(1).max(64).optional(),
})
export type ArtifactEditReq = z.infer<typeof ArtifactEditReq>

/** PUT /api/artifacts/:id/favorites — replaces the starred screens. */
export const ArtifactFavoritesReq = z.object({ screenIds: z.array(ArtifactScreenId).max(100) })
export type ArtifactFavoritesReq = z.infer<typeof ArtifactFavoritesReq>

/**
 * POST /api/artifacts/:id/uploads takes one file as the raw body (Content-Type one of ARTIFACT_REF_TYPES); SVG is
 * refused. Images (ARTIFACT_UPLOAD_TYPES) go into `asset` or `ref` ops, PDFs and text into `ref` ops only.
 */
export const ARTIFACT_UPLOAD_MAX_BYTES = 5 * 1024 * 1024
export const ARTIFACT_UPLOAD_PDF_MAX_BYTES = 10 * 1024 * 1024
export const ARTIFACT_UPLOAD_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} as const
export const ARTIFACT_REF_TYPES = {
  ...ARTIFACT_UPLOAD_TYPES,
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
} as const
/**
 * `uploadId` goes into an `asset` op (images: written to `path`, the element's `src` points at it; null for PDFs and
 * text) or a `ref` op.
 */
export const ArtifactUploadRes = z.object({
  uploadId: z.string(),
  path: z.string().nullable(),
  kind: ArtifactRefKind,
})
export type ArtifactUploadRes = z.infer<typeof ArtifactUploadRes>

// ── Annotations ─────────────────────────────────────────────────────────────
export const BRIDGE_MARK_RECT_MAX = 200
export const Rect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
export type Rect = z.infer<typeof Rect>
export const AnnotationStatus = z.enum(['open', 'sent', 'resolved'])
export type AnnotationStatus = z.infer<typeof AnnotationStatus>
/**
 * POST /api/artifacts/:id/annotations (GET …?version=<id> lists them) — `ggId` null: an element scripts generated
 * (annotate only, no edits); with `selector` empty too, a dragged region (bridge `mark-rect`): `rect` the region in
 * page coordinates, `snippet` the `data-gg-id`s inside it.
 */
export const CreateAnnotationReq = z.object({
  versionId: z.string(),
  file: ArtifactHtmlFile,
  ggId: GgId.nullable(),
  selector: z.string().max(500),
  rect: Rect,
  /** The element's outer HTML, truncated; absent: the server cuts it from the version's source by `ggId`. */
  snippet: z.string().max(2000).optional(),
  note: z.string().min(1).max(2000),
})
export type CreateAnnotationReq = z.infer<typeof CreateAnnotationReq>
/** PATCH /api/annotations/:id (DELETE the same path removes it). */
export const UpdateAnnotationReq = z.object({
  note: z.string().min(1).max(2000).optional(),
  status: AnnotationStatus.optional(),
})
export type UpdateAnnotationReq = z.infer<typeof UpdateAnnotationReq>
export const AnnotationDto = CreateAnnotationReq.extend({
  snippet: z.string(),
  id: z.string(),
  artifactId: z.string(),
  authorId: z.string(),
  authorName: z.string(),
  status: AnnotationStatus,
  createdAt: z.string(),
})
export type AnnotationDto = z.infer<typeof AnnotationDto>
/**
 * POST /api/artifacts/:id/annotations/send — posts an @bot message as the user (answers its MessageDto); the
 * annotations become `sent`.
 */
export const SendAnnotationsReq = z.object({
  annotationIds: z.array(z.string()).min(1).max(50),
  botId: z.string(),
  extra: z.string().max(2000).optional(),
})
export type SendAnnotationsReq = z.infer<typeof SendAnnotationsReq>

// ── Bridge (3.4): main site ⇄ each screen iframe via postMessage, exact origins both ways ──
/**
 * The server injects `/__gg/bridge.js` into the screens (and an L0 `index.html`) a member's preview serves, with the
 * main site's origin in `data-gg-parent`; shared links and the shell get none. Every element of the stored source
 * carries `data-gg-id`. The screen posts to that origin only and takes messages only from it and from `parent`.
 * Screens are AI-written pages in the same window as the bridge, so the main site treats what they post as untrusted
 * UI hints (it validates them with these schemas and never renders their strings as HTML).
 */
export const BRIDGE_SCRIPT_PATH = '/__gg/bridge.js'
export const BridgeMode = z.enum(['preview', 'mark', 'edit'])
export type BridgeMode = z.infer<typeof BridgeMode>
/** Main site → screen. */
export const BridgeToShell = z.discriminatedUnion('type', [
  /** `mark` / `edit`: clicks select elements (links and forms do nothing); `preview`: `data-gg-link` clicks post `nav`. */
  z.object({ type: z.literal('mode'), mode: BridgeMode }),
  /** Outlines these elements; empty clears. `tone`: a page rule's, like its mark (else the default dashed outline). */
  z.object({
    type: z.literal('highlight'),
    ggIds: z.array(GgId).max(500),
    tone: z.enum(['settled', 'pending']).optional(),
    unscale: z.number().min(1).max(10).optional(), // 1 / the main site's zoom: the outline stays 2px there
  }),
  /** Also ends picking text and commits text being edited (`text-edit`). */
  z.object({ type: z.literal('select-clear') }),
  /** Brings the element into view, a horizontally scrolling box's too; `instant` under reduced motion. */
  z.object({ type: z.literal('scroll-to'), ggId: GgId, behavior: z.enum(['smooth', 'instant']).optional() }),
  /** Scrolls the page there at once (coming back to a screen where it was left). */
  z.object({ type: z.literal('scroll-position'), x: z.number(), y: z.number() }),
  /**
   * Edit mode, Stitch's Edit Text: the element's text becomes editable in place (all of it selected). For an element
   * whose text cannot be edited directly (see `select.textOnly`) the one editable text inside it is, or, when it holds
   * none or several, every editable text on the screen is outlined for the member to click one.
   */
  z.object({ type: z.literal('edit-text'), ggId: GgId }),
  z.object({ type: z.literal('reload') }),
  /** 图层: the screen answers with `layers`, its elements with a `data-gg-id` in document order. */
  z.object({ type: z.literal('layers') }),
  /** Mark / edit mode, a layer picked: selects the element as a click would (posts `select`) and brings it into view. */
  z.object({ type: z.literal('pick'), ggId: GgId }),
  /**
   * Live preview of unsaved style edits on one element: puts its own `style` back, then sets these properties (an
   * empty value removes one); `null` only puts it back. One element at a time: another `ggId` restores the previous.
   */
  z
    .object({
      type: z.literal('preview-style'),
      ggId: GgId,
      props: z.partialRecord(StyleProp, z.string()).nullable(),
    })
    .superRefine((o, ctx) => {
      for (const [k, v] of Object.entries(o.props ?? {}))
        if (v !== '' && !styleValueOk(v ?? '', k))
          ctx.addIssue({ code: 'custom', path: ['props', k], message: '样式值不合法' })
    }),
])
export type BridgeToShell = z.infer<typeof BridgeToShell>
export const BRIDGE_SNIPPET_MAX = 300
const FromScreen = { source: z.literal('gg-bridge'), file: ArtifactHtmlFile }
/**
 * Where the screen's `data-gg-link` elements are, in document coordinates (for the canvas's link arrows): the
 * viewport position is `rect.x - scrollX`, `rect.y - scrollY` with the latest `scroll` (0, 0 before any).
 */
export const BridgeLinkRect = z.object({
  ggId: GgId.nullable(),
  screen: z.string(),
  rect: Rect,
  /** `data-gg-transition`, when valid. */
  transition: ArtifactTransition.optional(),
})
export type BridgeLinkRect = z.infer<typeof BridgeLinkRect>
export const BridgeBackRect = z.object({ ggId: GgId.nullable(), rect: Rect })
export type BridgeBackRect = z.infer<typeof BridgeBackRect>
export const BridgeAnchorRect = z.object({
  anchor: ArtifactAnchor,
  ggId: GgId.nullable(),
  rect: Rect,
  /** In the page but not showing: not displayed, or scrolled out of a scrolling box (`scroll-to` brings it in). */
  hidden: z.literal(true).optional(),
  /** Pinned to the viewport (position fixed, or sticky): `rect` in viewport coordinates, the scroll left out. */
  fixed: z.literal(true).optional(),
})
export type BridgeAnchorRect = z.infer<typeof BridgeAnchorRect>
export const BRIDGE_LAYERS_MAX = 800
/** One element of a screen's 图层: `name` its own text, alt or label, cut to 40 characters (empty when none). */
export const BridgeLayer = z.object({
  ggId: GgId,
  tag: z.string().max(20),
  name: z.string().max(40),
  depth: z.number().int().min(0).max(50),
  /** Not displayed (display none, or inside something that is not). */
  hidden: z.literal(true).optional(),
  /** Its `data-gg-link`: the screen a click opens. */
  link: z.string().max(100).optional(),
  /** A 热区 (`data-gg-hotspot`) added on the canvas. */
  hotspot: z.literal(true).optional(),
})
export type BridgeLayer = z.infer<typeof BridgeLayer>
const Layout = {
  width: z.number(),
  height: z.number(),
  links: z.array(BridgeLinkRect).max(500).optional(),
  /** `data-gg-back` elements. */
  back: z.array(BridgeBackRect).max(500).optional(),
  /** `data-gg-anchor` elements (page rules hang on them), in document coordinates like `links`. */
  anchors: z.array(BridgeAnchorRect).max(500).optional(),
  /** Layers pinned over the page (fixed, or sticky), in viewport coordinates: what they cover does not show. */
  covers: z.array(Rect).max(20).optional(),
}
/**
 * Element rects (`hover`, `select`) are in the screen's viewport (its iframe) when posted, in CSS pixels; `links` /
 * `back` are in document coordinates (see BridgeLinkRect).
 */
export const BridgeFromShell = z.discriminatedUnion('type', [
  /** On load, then `size` whenever the document's size or its links' layout changes (the canvas sizes the iframe to it). */
  z.object({
    ...FromScreen,
    type: z.literal('ready'),
    ...Layout,
    /** Where the page starts scrolled (a reload keeps it): overlays use it until the next `scroll`. */
    scrollX: z.number().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({ ...FromScreen, type: z.literal('size'), ...Layout }),
  /** `ggId` and `rect` null when the pointer leaves the elements. */
  z.object({ ...FromScreen, type: z.literal('hover'), ggId: GgId.nullable(), rect: Rect.nullable() }),
  z.object({
    ...FromScreen,
    type: z.literal('select'),
    /** null: an element scripts made (annotate only). */
    ggId: GgId.nullable(),
    selector: z.string(),
    rect: Rect,
    tag: z.string(),
    text: z.string(),
    /** No child elements: a `text` edit applies. */
    textOnly: z.boolean(),
    /** color, background-color, font-size, font-weight, line-height, padding, margin, border-radius, width, height. */
    computed: z.record(z.string(), z.string()),
    inlineStyle: z.string(),
    src: z.string().nullable(),
    href: z.string().nullable(),
    /** `data-gg-link`. */
    link: z.string().nullable(),
    /** `data-gg-transition`, when valid. */
    transition: ArtifactTransition.nullable(),
    /** `data-gg-anchor`, when valid. */
    anchor: ArtifactAnchor.nullable().optional(),
    /** The `data-gg-when` of it or the nearest element holding it: the screen state it shows in. */
    when: z.string().max(200).nullable().optional(),
    /** Its outer HTML without the injected `data-gg-*` attributes, cut to BRIDGE_SNIPPET_MAX characters. */
    snippet: z.string().max(BRIDGE_SNIPPET_MAX),
  }),
  /** Preview mode: a `data-gg-link` element was clicked; `transition`: its `data-gg-transition`, when valid. */
  z.object({
    ...FromScreen,
    type: z.literal('nav'),
    screen: z.string(),
    transition: ArtifactTransition.optional(),
    /** Its `data-gg-set`: the state to open the screen in. */
    set: z.record(ArtifactStateKey, ArtifactStateKey).optional(),
  }),
  /**
   * Mark mode: a region was dragged (a click without dragging posts `select`). `rect` in the viewport, like `select`;
   * `ggIds`: the outermost elements (with a `data-gg-id`) wholly inside it, in document order, at most
   * BRIDGE_MARK_RECT_MAX.
   */
  z.object({
    ...FromScreen,
    type: z.literal('mark-rect'),
    rect: Rect,
    ggIds: z.array(GgId).max(BRIDGE_MARK_RECT_MAX),
  }),
  /** Preview mode: a `data-gg-back` element was clicked. */
  z.object({ ...FromScreen, type: z.literal('back') }),
  /** Preview mode: a click hit neither a link nor a back element nor a form field (the canvas shows the hotspots). */
  z.object({ ...FromScreen, type: z.literal('miss') }),
  /**
   * In-place text editing (`edit-text`, or a double click in edit mode): `picking` while editable text is outlined,
   * `editing` once an element's text is editable, `done` when it ends — `text` the new text (Enter or leaving it),
   * null when unchanged or cancelled (Escape; `ggId` null too when picking ended without a pick).
   */
  z.object({
    ...FromScreen,
    type: z.literal('text-edit'),
    state: z.enum(['picking', 'editing', 'done']),
    ggId: GgId.nullable(),
    text: z.string().max(5000).nullable(),
  }),
  /** Preview: an unmodified key (one character, Escape, ← or →; never Home) pressed outside a control that takes keys. */
  z.object({ ...FromScreen, type: z.literal('key'), key: z.string().max(20), repeat: z.boolean() }),
  /** ⌘/Ctrl + wheel, a pinch or ⌘+ / ⌘- over the screen: zoom the view by `factor` about its viewport's (x, y). */
  z.object({ ...FromScreen, type: z.literal('zoom'), factor: z.number(), x: z.number(), y: z.number() }),
  /** The answer to `layers`: at most BRIDGE_LAYERS_MAX, `depth` counted in layers (0: no layer above it). */
  z.object({
    ...FromScreen,
    type: z.literal('layers'),
    items: z.array(BridgeLayer).max(BRIDGE_LAYERS_MAX),
    /** The page's body (画布设置 › 背景): its `data-gg-id` and computed background colour. */
    body: z
      .object({ ggId: GgId, background: z.string().max(100) })
      .nullable()
      .optional(),
  }),
  /** Scrolled (at most once a frame, the last always sent): `window.scrollX/Y`; viewport rects move by it. */
  z.object({ ...FromScreen, type: z.literal('scroll'), scrollX: z.number(), scrollY: z.number() }),
])
export type BridgeFromShell = z.infer<typeof BridgeFromShell>

// ── Export / share ──────────────────────────────────────────────────────────
// GET /api/artifacts/:id/export.zip?version= — the version's files plus the plugin's shell (index.html, _gg/) and a
// README.txt; the shell fetches gg-artifact.json, so it opens over any static HTTP server.
/** POST /api/artifacts/:id/share — turns the public link to the head preview on or off (GET reads it). */
/** PUT /api/artifacts/:id/visibility — its creator, its bot's owner or a group admin; answers its ArtifactDto. */
export const ArtifactVisibilityReq = z.object({ visibility: ArtifactVisibility })
export type ArtifactVisibilityReq = z.infer<typeof ArtifactVisibilityReq>

/**
 * GET /api/artifacts/:id/history — the canvas's 命令记录: the group's messages that told a bot to change this
 * artifact (canvas commands, sent annotations, messages with canvas context or quoting its card) and the runs they
 * started, with the versions those made of it; latest first, ARTIFACT_HISTORY_MAX at most. Group members only.
 */
export const ARTIFACT_HISTORY_MAX = 50
export const ArtifactHistoryRun = z.object({
  id: z.string(),
  botName: z.string(),
  status: RunStatus,
  /** What the bot says it did, when it ended. */
  summary: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** Its versions of this artifact; `candidate` ones did not become the head. */
  versions: z.array(z.object({ id: z.string(), n: z.number().int(), candidate: z.boolean() })),
})
export type ArtifactHistoryRun = z.infer<typeof ArtifactHistoryRun>
export const ArtifactHistoryItem = z.object({
  messageId: z.string(),
  /** Its sender (a member, or a bot that handed off). */
  authorName: z.string(),
  body: z.string(),
  createdAt: z.string(),
  /** The screens it was sent about (MessageCanvas.screens). */
  screens: z.array(ScreenRef),
  runs: z.array(ArtifactHistoryRun),
})
export type ArtifactHistoryItem = z.infer<typeof ArtifactHistoryItem>

/**
 * `follow`: true makes the link show the latest version, false pins it to the head now; absent keeps it as it is.
 * `locked`: true asks visitors for a fresh 4-digit password, false drops it; absent keeps it as it is.
 */
export const ArtifactShareReq = z.object({
  enabled: z.boolean(),
  follow: z.boolean().optional(),
  locked: z.boolean().optional(),
})
export type ArtifactShareReq = z.infer<typeof ArtifactShareReq>
export const ArtifactShareDto = z.object({
  enabled: z.boolean(),
  url: z.string().nullable(),
  expiresAt: z.string().nullable(),
  /** The version number the link is pinned to; null while it follows the latest (or is off). */
  version: z.number().int().nullable(),
  /** The artifact's head version number while the link is on. */
  latest: z.number().int().nullable(),
  /** The 4 digits visitors must enter; null when the link is open to anyone with it (or off). */
  password: z.string().nullable(),
})
export type ArtifactShareDto = z.infer<typeof ArtifactShareDto>

/**
 * Instruction templates turned into @bot messages with the selection as context (R3): the platform's own, for any
 * artifact; plugins add theirs (`contributes.commands` with `where: 'artifact'`, plan 插件扩展点 §7).
 */
export const ArtifactCommand = z.enum([
  'variations',
  'regenerate',
  'animate',
  'logo',
  'image',
  'diagram',
  'edit-with-ai',
  /** Restyles every screen to the artifact's current DESIGN.md / tokens.css, keeping content and structure. */
  'apply-design-system',
  /** Imagine new screen: a new screen as `text` describes, linked from the selected elements. */
  'connect-element',
  /** Fills in the business rules (rules/<id>.md, shared ones in rules/shared.md) of `screenIds`, pending what it cannot infer. */
  'complete-rules',
  /** Writes the page documents (docs/<id>.md, a PRD) of `screenIds` from the page and its rules, `text` its focus. */
  'write-doc',
])
export type ArtifactCommand = z.infer<typeof ArtifactCommand>

/** GET /api/artifacts/:id/commands — the artifact commands its plugin version adds (canvas 生成 and `/` menus). */
export const ArtifactPluginCommandDto = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  needsScreen: z.boolean(),
})
export type ArtifactPluginCommandDto = z.infer<typeof ArtifactPluginCommandDto>

/** An element of a screen, by `(file, ggId)` in the head version. */
export const ArtifactElementRef = z.object({ file: ArtifactHtmlFile, ggId: GgId })
export type ArtifactElementRef = z.infer<typeof ArtifactElementRef>

/**
 * POST /api/artifacts/:id/commands — posts an @bot message as the user with the instruction for `command` and the
 * selection (answers its MessageDto). `count`: how many variations (default 3); `text`: the request, needed by
 * `edit-with-ai` and `connect-element`, which also need `ggIds` or `screenIds`: with elements they change / link
 * from those elements; with screens only, `edit-with-ai` changes the whole screens and `connect-element` adds an
 * entry to the new screen where the AI sees fit on them.
 */
export const ArtifactCommandReq = z
  .object({
    /** A platform command, or a command of the artifact's plugin by name. */
    command: z.union([ArtifactCommand, z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)]),
    botId: z.string(),
    screenIds: z.array(ArtifactScreenId).max(100).optional(),
    ggIds: z.array(ArtifactElementRef).max(50).optional(),
    text: z.string().max(2000).optional(),
    count: z.number().int().min(1).max(5).optional(),
    /** apply-design-system: a design system the group imported, rewritten into DESIGN.md and tokens.css first. */
    designSystemId: z.string().optional(),
    /** What the canvas shows: a folder (`groups` entry; new screens go into it) or one page (new ones go beside it). */
    page: ArtifactScreenId.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.command !== 'edit-with-ai' && r.command !== 'connect-element') return
    if (!r.text?.trim()) ctx.addIssue({ code: 'custom', path: ['text'], message: '缺少修改要求' })
    if (!r.ggIds?.length && !r.screenIds?.length)
      ctx.addIssue({ code: 'custom', path: ['ggIds'], message: '没有选中元素或屏幕' })
  })
export type ArtifactCommandReq = z.infer<typeof ArtifactCommandReq>

/** GET /api/artifacts/:id/design-systems — the design systems of the artifact's plugin version (the panel's presets). */
export const ArtifactDesignSystem = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  swatches: z.array(z.string()),
})
export type ArtifactDesignSystem = z.infer<typeof ArtifactDesignSystem>

/**
 * SendMessageReq.artifactContext — what the canvas has selected when a member sends from the group composer: the
 * message refers to the artifact (its run checks it out) and the agent reads the selection after the text.
 */
export const ArtifactContext = z.object({
  artifactId: z.string(),
  screenIds: z.array(ArtifactScreenId).max(100).optional(),
  elements: z
    .array(ArtifactElementRef.extend({ label: z.string().max(200) }))
    .max(20)
    .optional(),
  /** Reference nodes by file (`refs/…` of the head's GgArtifactRef): the agent is told where they are. */
  refs: z.array(ArtifactRefFile).max(20).optional(),
  /** What the canvas shows: a folder (new screens go into it) or one page (new ones go beside it). */
  page: ArtifactScreenId.optional(),
})
export type ArtifactContext = z.infer<typeof ArtifactContext>
