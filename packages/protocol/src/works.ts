import { z } from 'zod'
import { ArtifactAccess, ArtifactDesignSystem, ArtifactVisibility } from './artifacts.js'
import { Role } from './web/errors-auth.js'

/**
 * How 作品 groups works: the artifact's kind, else its plugin's category (slides made before kinds existed are
 * `prototype` artifacts of a `deck` plugin); poster, dashboard, video… go under `other`.
 */
export const WorkType = z.enum(['prototype', 'slides', 'site', 'whiteboard', 'motion', 'other'])
export type WorkType = z.infer<typeof WorkType>
export const ALL_WORK_TYPES: readonly WorkType[] = WorkType.options

/** Member document governance role assigned by sysadmin in 管理后台 · 人员管理. */
export const WorkDocRole = z.enum(['admin', 'collaborator', 'reader'])
export type WorkDocRole = z.infer<typeof WorkDocRole>

/** The caller's effective document permission (default: collaborator with all work types). */
export const WorkPermissionDto = z.object({
  role: WorkDocRole,
  allowedTypes: z.array(WorkType),
})
export type WorkPermissionDto = z.infer<typeof WorkPermissionDto>

/** Row of 管理后台 · 人员管理 (document governance per member). */
export const AdminWorkMemberDto = z.object({
  userId: z.string(),
  name: z.string(),
  account: z.string(),
  avatar: z.string().nullable(),
  systemRole: Role,
  teams: z.array(z.string()),
  disabled: z.boolean(),
  docRole: WorkDocRole,
  allowedTypes: z.array(WorkType),
  updatedByName: z.string().nullable(),
  updatedAt: z.string().nullable(),
})
export type AdminWorkMemberDto = z.infer<typeof AdminWorkMemberDto>

/** PUT /api/admin/work-members/:userId — sysadmin updates a member's document role and allowed work types. */
export const UpdateWorkMemberReq = z.object({
  role: WorkDocRole,
  allowedTypes: z.array(WorkType).optional(),
})
export type UpdateWorkMemberReq = z.infer<typeof UpdateWorkMemberReq>

/** Compact avatar preview shown beside the creator on a work card. */
export const WorkViewerBriefDto = z.object({
  userId: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
})
export type WorkViewerBriefDto = z.infer<typeof WorkViewerBriefDto>

/** GET /api/artifacts/:id/viewers — full list of people who can access a work. */
export const WorkViewerDto = WorkViewerBriefDto.extend({
  access: z.enum(['owner', 'edit', 'view']),
  source: z.enum(['owner', 'member', 'group', 'team']),
})
export type WorkViewerDto = z.infer<typeof WorkViewerDto>

/** GET /api/works — every artifact the caller may open in the current team (作品), latest first. */
export const WorkDto = z.object({
  id: z.string(),
  groupId: z.string(),
  /** Empty for another member's DM shared with the team (shown as 私聊). */
  groupTitle: z.string(),
  groupKind: z.enum(['group', 'dm', 'works', 'task']),
  groupVisibility: z.enum(['public', 'private']),
  title: z.string(),
  /** The plugin's title (产品原型, 幻灯片…). */
  pluginTitle: z.string().nullable(),
  /** A hosted site (托管网页) rather than a design. */
  site: z.boolean(),
  type: WorkType,
  visibility: ArtifactVisibility,
  createdBy: z.string().nullable(),
  creatorName: z.string().nullable(),
  creatorAvatar: z.string().nullable().optional(),
  /** Up to 3 visible people (excluding creator) for the card avatar stack. */
  viewers: z.array(WorkViewerBriefDto).optional(),
  /** Total number of visible people (excluding creator) so the card can render `+N`. */
  viewerCount: z.number().int().nonnegative().optional(),
  thumbnailUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  access: ArtifactAccess,
  /** Whether the caller owns/manages this work (may change bound group, visibility, collaborators, share link). */
  canManage: z.boolean().optional(),
})
export type WorkDto = z.infer<typeof WorkDto>

/** GET /api/works/trash — archived works visible only to work admins for their allowed types. */
export const TrashWorkDto = WorkDto.extend({
  archivedAt: z.string(),
  archivedBy: z.string().nullable(),
  archivedByName: z.string().nullable(),
  archivedByAvatar: z.string().nullable(),
})
export type TrashWorkDto = z.infer<typeof TrashWorkDto>
/** What 作品 新建 can start from the page itself; hosted sites are uploaded with `gg`, other types made in a group. */
export const NewWorkType = z.enum(['prototype', 'slides'])
export type NewWorkType = z.infer<typeof NewWorkType>
/**
 * POST /api/works — 作品 新建 with one of ARTIFACT_BOT_NAMES, no group: answers the empty work to open on its canvas.
 * `templateId` picks among the type's starter templates (GET /api/works/starters); absent: its first.
 */
export const NewWorkReq = z.object({
  botId: z.string(),
  type: NewWorkType.default('prototype'),
  templateId: z.string().max(64).optional(),
  designSystemId: z.string().max(80).optional(),
})
export type NewWorkReq = z.infer<typeof NewWorkReq>
export const NewWorkRes = z.object({ artifactId: z.string() })
export type NewWorkRes = z.infer<typeof NewWorkRes>
/** GET /api/works/starters — per type 作品 新建 offers, the plugin whose templates it starts from (absent: not on). */
export const WorkStarterDto = z.object({
  type: NewWorkType,
  pluginId: z.string(),
  pluginTitle: z.string(),
  templates: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      group: z.string().nullable(),
      /** Paths inside the plugin, served by previewUrl(pluginId, path). */
      preview: z.string().nullable(),
    }),
  ),
  designSystems: z.array(ArtifactDesignSystem).optional(),
})
export type WorkStarterDto = z.infer<typeof WorkStarterDto>
/**
 * GET /api/works/groups — where the caller can create (作品 shows when there is one): their groups with a creation
 * plugin on, then their private chats with bots (`dm`, creation plugins on there by default), which need no group.
 */
export const WorkGroupDto = z.object({ id: z.string(), title: z.string(), kind: z.enum(['group', 'dm']) })
export type WorkGroupDto = z.infer<typeof WorkGroupDto>
