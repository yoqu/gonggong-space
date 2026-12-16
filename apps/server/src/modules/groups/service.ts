import {
  DEFAULT_UNREAD_EXPIRY_DAYS,
  type GroupDto,
  type GroupVisibility,
  type HtmlRenderRef,
  type I18nText,
  LIVE_RUN_STATUSES,
  liveRunOf,
  type Question,
  type RunStatus,
} from '@gonggong/protocol'
import { and, asc, eq, inArray, isNull, max, ne, type SQL, sql } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  approvals,
  bots,
  feishuChats,
  groupBots,
  groupMembers,
  groupRepos,
  groups,
  messages,
  questionSets,
  runs,
  statusIn,
  teamMembers,
  teams,
  users,
} from '../../db/schema.js'
import { type MessageKey, t, zhText } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { summarizeBlocks } from '../../lib/text.js'
import { forgetMembers, type MessageMeta, memberIds, postEvent, userAuthorName } from '../messages/service.js'
import { LIVE } from '../runs/dto.js'
import { stopRuns } from '../runs/stop.js'
import { fileDefaultSection } from '../sidebar/default-section.js'
import { avatarUrl } from '../users/dto.js'
import { botRepliesInThreadOf, replyStyleOf } from './params.js'
import { groupTitle, translateGroupTitle } from './title.js'

/** Non-members (of the group or of its live team) get not_found so group ids don't leak. */
export async function requireMember(ctx: Ctx, groupId: string, userId: string) {
  return (await findMember(ctx, groupId, userId)) ?? fail('not_found', '群不存在或你已不在群内')
}

/** `userId`'s membership of a live group of a live team they are in. */
export async function findMember(ctx: Ctx, groupId: string, userId: string) {
  if (!isUuid(groupId)) return undefined
  const [row] = await ctx.db
    .select({ group: groups, member: groupMembers })
    .from(groups)
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .innerJoin(teams, eq(teams.id, groups.teamId))
    .where(and(eq(groups.id, groupId), isNull(groups.archivedAt), isNull(teams.archivedAt)))
  return row
}

/** The live team id of the live group when `userId` is in that team, member of the group or not. */
export async function inTeamOfGroup(ctx: Ctx, groupId: string, userId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ teamId: groups.teamId })
    .from(groups)
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .innerJoin(teams, eq(teams.id, groups.teamId))
    .where(and(eq(groups.id, groupId), isNull(groups.archivedAt), isNull(teams.archivedAt)))
  return row?.teamId ?? null
}

/**
 * Read access (plan D19): members, plus admins of the group's live team viewing one of its groups (never a DM,
 * works space, or personal task). `member` is null for the latter; every write endpoint keeps requireMember / requireAdmin.
 */
export async function requireReader(ctx: Ctx, groupId: string, userId: string) {
  if (!isUuid(groupId)) return fail('not_found', '群不存在或你已不在群内')
  const [row] = await ctx.db
    .select({ group: groups, member: groupMembers, role: teamMembers.role })
    .from(groups)
    .innerJoin(teamMembers, and(eq(teamMembers.teamId, groups.teamId), eq(teamMembers.userId, userId)))
    .innerJoin(teams, eq(teams.id, groups.teamId))
    .leftJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .where(and(eq(groups.id, groupId), isNull(groups.archivedAt), isNull(teams.archivedAt)))
  if (row && (row.member || (row.group.kind === 'group' && row.role !== 'member'))) return row
  return fail('not_found', '群不存在或你已不在群内')
}

/** Rejects collaboration-only group mutations when `kind !== 'group'`. */
export function assertGroupKind(kind: string, dmMessage: MessageKey): void {
  if (kind === 'group') return
  if (kind === 'dm') fail('invalid', dmMessage)
  fail('conflict', '个人任务不支持此操作')
}

export async function requireAdmin(ctx: Ctx, groupId: string, userId: string) {
  const row = await requireMember(ctx, groupId, userId)
  return row.member.isAdmin ? row : fail('forbidden', '仅群管理员可操作')
}

/** Member ids of a group together with its admin user ids. */
export async function groupAdmins(ctx: Ctx, groupId: string) {
  const rows = await ctx.db
    .select({ userId: groupMembers.userId, isAdmin: groupMembers.isAdmin })
    .from(groupMembers)
    .where(eq(groupMembers.groupId, groupId))
  return {
    members: rows.map((r) => r.userId),
    admins: new Set(rows.filter((r) => r.isAdmin).map((r) => r.userId)),
  }
}

/** `userId` owns the group's item or is one of the group's `admins`. */
export const managesItem = (item: { ownerId: string | null }, userId: string, admins: Set<string>) =>
  item.ownerId === userId || admins.has(userId)

/** Owner or group admin of a group's item (403 `forbidden`), as a member of its group (404 `missing` otherwise). */
export async function requireItemManager(
  ctx: Ctx,
  item: { groupId: string; ownerId: string | null },
  userId: string,
  messages: { missing: MessageKey; forbidden: MessageKey },
) {
  const [m] = await ctx.db
    .select({ isAdmin: groupMembers.isAdmin })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, item.groupId), eq(groupMembers.userId, userId)))
  if (!m) return fail('not_found', messages.missing)
  if (item.ownerId !== userId && !m.isAdmin) fail('forbidden', messages.forbidden)
}

/** Bots currently in the group (not removed, not deleted). */
export function activeBots(ctx: Ctx, groupId: string) {
  return ctx.db
    .select({ id: bots.id, name: bots.name, ownerId: bots.ownerId, machineId: bots.machineId })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .where(
      and(
        eq(groupBots.groupId, groupId),
        isNull(groupBots.removedAt),
        eq(groupBots.guest, false),
        isNull(bots.deletedAt),
      ),
    )
    .orderBy(asc(groupBots.addedAt))
}

const preview = (kind: string, author: string | null, body: string, pages?: HtmlRenderRef[]) => {
  const line = summarizeBlocks(body, pages)
    .replace(/\n[\s\S]*$/, '')
    .slice(0, 80)
  return kind === 'event' ? line : t('{name}：{line}', { name: author ?? '', line })
}

const recallNote = (mine: boolean, author: string | null): I18nText =>
  mine ? { key: '你撤回了一条消息' } : { key: '{user} 撤回了一条消息', params: { user: author ?? '' } }

/** `list` by `key`, each bucket in list order. */
function bucket<T>(list: T[], key: (x: T) => string) {
  const out = new Map<string, T[]>()
  for (const x of list) {
    const k = key(x)
    const b = out.get(k)
    if (b) b.push(x)
    else out.set(k, [x])
  }
  return out
}

/** Group DTOs matching `where` as seen by `userId` (unread is per user). */
export async function groupDtos(ctx: Ctx, userId: string, where?: SQL): Promise<GroupDto[]> {
  return (await groupViews(ctx, [userId], where)).map((v) => v.group)
}

/**
 * A group's messages after seq `after`, spelled as row comparisons so that only the (group_id, seq) index serves them:
 * given `group_id = …` the planner may walk the global seq index instead, past every other group's messages.
 */
const inGroupAfter = (after: string) =>
  `(m.group_id, m.seq) > ("groups"."id", ${after}) and (m.group_id, m.seq) < ("groups"."id", ${Number.MAX_SAFE_INTEGER})`
// Thread replies not also sent to the group live in their thread only (plan 话题).
const MAIN = `(m.thread_root_id is null or m.meta->>'alsoSent' is not null)`
const latest = (col: string) =>
  sql.raw(
    `(select m.${col} from messages m where ${inGroupAfter('0')} and ${MAIN} order by m.group_id desc, m.seq desc limit 1)`,
  )
const lastSeq = sql<number | null>`${latest('seq')}`
const lastId = sql<string | null>`${latest('id')}`
// System events and the viewer's own messages never count as unread. Counting stops at 100 (shown as 99+),
// so a long-unread group costs no more than a busy one. Scanning backwards from newest to oldest keeps the
// index scan bounded to 100 rows before filtering by the user's unread expiry window (`unreadExpireDays`).
const unreadWindowSql = (col: string, now?: Date) => {
  const days = `coalesce((select (usr.notify_prefs->>'unreadExpireDays')::int from users usr where usr.id = "group_members"."user_id"), ${DEFAULT_UNREAD_EXPIRY_DAYS})`
  const clock = now ? `'${now.toISOString()}'::timestamptz` : 'now()'
  return `(${days} <= 0 or ${col} >= ${clock} - make_interval(days => ${days}))`
}

export const unreadAt = (now?: Date) =>
  sql<number>`${sql.raw(`(select count(*) from (select m.created_at from messages m where ${inGroupAfter('"group_members"."last_read_seq"')}
  and m.kind <> 'event' and m.author_user_id is distinct from "group_members"."user_id" and ${MAIN}
  order by m.group_id desc, m.seq desc limit 100) u where ${unreadWindowSql('u.created_at', now)})`)}`.mapWith(
    Number,
  )

export const unread = unreadAt()

// Unread messages that @ the viewer (@所有人 lists every member), up to 99. Served by the messages_user_mentions partial index.
export const mentionCountAt = (now?: Date) =>
  sql<number>`${sql.raw(`(select count(*) from (select m.created_at from messages m where ${inGroupAfter('"group_members"."last_read_seq"')}
  and m.meta->'userMentions' @> jsonb_build_array("group_members"."user_id")
  and m.author_user_id is distinct from "group_members"."user_id" and m.recalled_at is null and ${MAIN}
  order by m.group_id desc, m.seq desc limit 99) u where ${unreadWindowSql('u.created_at', now)})`)}`.mapWith(
    Number,
  )

export const mentionCount = mentionCountAt()

/** Current highest message seq in `groupId` so new members start with pre-join history already read. */
export async function latestGroupSeq(db: Pick<Ctx['db'], 'select'>, groupId: string) {
  const [row] = await db
    .select({ seq: max(messages.seq) })
    .from(messages)
    .where(eq(messages.groupId, groupId))
  return row?.seq ?? 0
}

/** `userId`'s unread DM messages per team, as the 消息 badge counts them: live DMs whose 通知 is not off. */
export async function unreadByTeam(ctx: Ctx, userId: string) {
  const rows = await ctx.db
    .select({ teamId: groups.teamId, unread: unreadAt(ctx.now()) })
    .from(groups)
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)))
    .where(and(isNull(groups.archivedAt), eq(groups.kind, 'dm'), ne(groupMembers.notifyLevel, 'off')))
  const byTeam = new Map<string, number>()
  for (const r of rows) byTeam.set(r.teamId, (byTeam.get(r.teamId) ?? 0) + r.unread)
  return byTeam
}

/**
 * Each of `userIds`' views of their groups matching `where` (all when omitted): what the groups are is loaded once;
 * unread, the last line's wording and their own settings differ per viewer.
 */
async function groupViews(ctx: Ctx, userIds: string[], where?: SQL) {
  if (!userIds.length) return []
  const rows = await ctx.db
    .select({
      group: groups,
      title: groupTitle,
      me: groupMembers,
      lastSeq,
      lastId,
      unread: unreadAt(ctx.now()),
      mentionCount: mentionCountAt(ctx.now()),
    })
    .from(groups)
    .innerJoin(groupMembers, and(eq(groupMembers.groupId, groups.id), inArray(groupMembers.userId, userIds)))
    .where(and(isNull(groups.archivedAt), where))
    .orderBy(asc(groups.createdAt))
  const gids = [...new Set(rows.map((r) => r.group.id))]
  if (!gids.length) return []
  const lastIds = [...new Set(rows.flatMap((r) => (r.lastId ? [r.lastId] : [])))]

  const [members, groupBotRows, repos, lasts, live, chats] = await Promise.all([
    ctx.db
      .select({
        groupId: groupMembers.groupId,
        userId: users.id,
        name: users.name,
        avatar: users.avatar,
        isAdmin: groupMembers.isAdmin,
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(inArray(groupMembers.groupId, gids))
      .orderBy(asc(groupMembers.joinedAt)),
    ctx.db
      .select({ groupId: groupBots.groupId, botId: groupBots.botId, workspacePath: groupBots.workspacePath })
      .from(groupBots)
      .innerJoin(bots, eq(bots.id, groupBots.botId))
      .where(
        and(
          inArray(groupBots.groupId, gids),
          isNull(groupBots.removedAt),
          eq(groupBots.guest, false),
          isNull(bots.deletedAt),
        ),
      )
      .orderBy(asc(groupBots.addedAt)),
    ctx.db
      .select()
      .from(groupRepos)
      .where(inArray(groupRepos.groupId, gids))
      .orderBy(asc(groupRepos.createdAt)),
    lastIds.length
      ? ctx.db
          .select({
            groupId: messages.groupId,
            kind: messages.kind,
            body: messages.body,
            userName: userAuthorName,
            botName: bots.name,
            authorUserId: messages.authorUserId,
            recalledAt: messages.recalledAt,
            meta: messages.meta,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .leftJoin(users, eq(users.id, messages.authorUserId))
          .leftJoin(bots, eq(bots.id, messages.authorBotId))
          .where(inArray(messages.id, lastIds))
      : [],
    ctx.db
      .select({
        groupId: runs.groupId,
        id: runs.id,
        botId: runs.botId,
        status: runs.status,
        originUserId: runs.originUserId,
        ownerId: bots.ownerId,
      })
      .from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .where(and(inArray(runs.groupId, gids), statusIn(runs.status, LIVE_RUN_STATUSES)))
      .orderBy(asc(runs.queuedAt)),
    ctx.db
      .select({ groupId: feishuChats.groupId, chatId: feishuChats.chatId, name: feishuChats.name })
      .from(feishuChats)
      .where(and(inArray(feishuChats.groupId, gids), isNull(feishuChats.unboundAt))),
  ])

  // What the waiting runs wait on: their pending approvals and questions.
  const waiting = live
    .filter((r) => r.status === 'awaiting_approval' || r.status === 'awaiting_answer')
    .map((r) => r.id)
  const [pendingApprovals, pendingQuestions] = waiting.length
    ? await Promise.all([
        ctx.db
          .select({
            runId: approvals.runId,
            status: approvals.status,
            title: approvals.title,
            detail: approvals.detail,
          })
          .from(approvals)
          .where(and(inArray(approvals.runId, waiting), eq(approvals.status, 'pending')))
          .orderBy(asc(approvals.createdAt)),
        ctx.db
          .select({
            runId: questionSets.runId,
            status: questionSets.status,
            questions: questionSets.questions,
          })
          .from(questionSets)
          .where(and(inArray(questionSets.runId, waiting), eq(questionSets.status, 'pending')))
          .orderBy(asc(questionSets.createdAt)),
      ])
    : [[], []]
  // Bucketed once: a viewer may be in many groups.
  const byGroup = <T extends { groupId: string }>(list: T[]) => bucket(list, (x) => x.groupId)
  const membersOf = byGroup(members)
  const botsOf = byGroup(groupBotRows)
  const reposOf = byGroup(repos)
  const lastsOf = byGroup(lasts)
  const liveOf = byGroup(live)
  const chatsOf = byGroup(chats)
  const approvalsOf = bucket(pendingApprovals, (a) => a.runId)
  const questionsOf = bucket(pendingQuestions, (q) => q.runId)
  const liveRuns = (groupId: string, userId: string) =>
    (liveOf.get(groupId) ?? []).map((r) =>
      liveRunOf(
        {
          ...r,
          status: r.status as RunStatus,
          approvals: approvalsOf.get(r.id) ?? [],
          questions: (questionsOf.get(r.id) ?? []).map((q) => ({
            status: q.status,
            questions: q.questions as Question[],
          })),
        },
        userId,
        r.ownerId,
      ),
    )

  const views = rows.map(({ group: g, title, me, lastSeq, unread, mentionCount }) => {
    const repo = reposOf.get(g.id)?.find((r) => r.isPrimary)
    const extraRepos = (reposOf.get(g.id) ?? [])
      .filter((r) => !r.isPrimary)
      .map((r) => ({ id: r.id, url: r.url, branch: r.baseBranch }))
    const chat = chatsOf.get(g.id)?.[0]
    const gbots = botsOf.get(g.id) ?? []
    const last = lastsOf.get(g.id)?.[0]
    const lastI18n = last?.recalledAt
      ? recallNote(last.authorUserId === me.userId, last.userName)
      : last?.kind === 'event'
        ? (last.meta as MessageMeta).i18n
        : undefined
    const group: GroupDto = {
      id: g.id,
      teamId: g.teamId,
      name: translateGroupTitle(title),
      kind: g.kind as GroupDto['kind'],
      visibility: g.visibility as GroupVisibility,
      avatar: avatarUrl(g.avatar),
      mode: g.mode as GroupDto['mode'],
      adminOnlyInvite: g.adminOnlyInvite,
      protectBase: g.protectBase,
      replyStyle: replyStyleOf(g.params),
      botRepliesInThread: botRepliesInThreadOf(g.params),
      notice: g.notice,
      noticeHidden: !!g.noticeId && me.hiddenNoticeId === g.noticeId,
      repo: repo ? { url: repo.url, branch: repo.baseBranch, workBranch: repo.workBranch ?? null } : null,
      extraRepos,
      members: (membersOf.get(g.id) ?? []).map(({ userId, name, avatar, isAdmin }) => ({
        userId,
        name,
        avatar: avatarUrl(avatar),
        isAdmin,
      })),
      botIds: gbots.map((b) => b.botId),
      unread,
      mentionCount,
      lastSeq: Number(lastSeq ?? 0),
      last: !last
        ? ''
        : last.recalledAt && lastI18n
          ? zhText(lastI18n)
          : preview(
              last.kind,
              last.userName ?? last.botName,
              last.body,
              (last.meta as MessageMeta).htmlRenders,
            ),
      ...(lastI18n && { lastI18n }),
      lastAt: (last?.createdAt ?? g.createdAt).toISOString(),
      pinned: me.pinned,
      sectionId: me.sectionId,
      teamSectionId: g.teamSectionId,
      doneSeq: me.doneSeq,
      notifyLevel: me.notifyLevel,
      foldRuns: me.foldRuns,
      liveRunIds: (liveOf.get(g.id) ?? []).filter((r) => LIVE.includes(r.status)).map((r) => r.id),
      liveRuns: liveRuns(g.id, me.userId),
      // A DM's binding is the user's single chat with the bot app, not a Feishu group.
      ...(chat && g.kind === 'group' && { feishu: { chatId: chat.chatId, name: chat.name } }),
      ...(g.kind === 'dm' && { workspacePath: gbots[0]?.workspacePath ?? null }),
    }
    return { userId: me.userId, group }
  })
  // Latest message first, as the conversation list shows them.
  return views.sort((a, b) => (b.group.lastAt ?? '').localeCompare(a.group.lastAt ?? ''))
}

export async function groupDto(ctx: Ctx, userId: string, groupId: string) {
  const [dto] = await groupDtos(ctx, userId, eq(groups.id, groupId))
  return dto ?? fail('not_found', '群不存在或你已不在群内')
}

/** The group as `userId` may read it: their own view, else a member's view without anything personal (plan D19). */
export async function readerGroupDto(ctx: Ctx, userId: string, groupId: string): Promise<GroupDto> {
  const [own] = await groupDtos(ctx, userId, eq(groups.id, groupId))
  if (own) return own
  const [view] = await groupViews(ctx, (await memberIds(ctx, groupId)).slice(0, 1), eq(groups.id, groupId))
  if (!view) return worksSpaceDto(ctx, groupId)
  const { lastI18n: _, ...group } = view.group
  return {
    ...group,
    last: '',
    unread: 0,
    mentionCount: 0,
    noticeHidden: false,
    pinned: false,
    sectionId: null,
    doneSeq: null,
    notifyLevel: 'mentions',
    foldRuns: false,
  }
}

/** A 作品空间 has no members to take a view from: its creator talks there only in its works' 画布 AI 对话. */
async function worksSpaceDto(ctx: Ctx, groupId: string): Promise<GroupDto> {
  const [g] = await ctx.db
    .select()
    .from(groups)
    .where(and(eq(groups.id, groupId), eq(groups.kind, 'works'), isNull(groups.archivedAt)))
  if (!g) return fail('not_found', '群不存在或你已不在群内')
  return {
    id: g.id,
    teamId: g.teamId,
    name: g.name,
    kind: 'works',
    visibility: 'private',
    avatar: null,
    mode: g.mode as GroupDto['mode'],
    adminOnlyInvite: g.adminOnlyInvite,
    protectBase: g.protectBase,
    notice: '',
    noticeHidden: false,
    repo: null,
    members: [],
    botIds: [],
    unread: 0,
    mentionCount: 0,
    lastSeq: 0,
    last: '',
    lastAt: g.createdAt.toISOString(),
    pinned: false,
    sectionId: null,
    doneSeq: null,
    notifyLevel: 'mentions',
    foldRuns: false,
    liveRunIds: [],
    liveRuns: [],
  }
}

type User = { id: string; name: string }

/** Takes `userId` out of the group with their bots (plan D5); those bots' unfinished runs are stopped. */
export async function removeMember(ctx: Ctx, groupId: string, userId: string, by: User) {
  const theirBots = (await activeBots(ctx, groupId)).filter((b) => b.ownerId === userId)
  const botIds = theirBots.map((b) => b.id)
  await ctx.db.transaction(async (tx) => {
    if (botIds.length)
      await tx
        .update(groupBots)
        .set({ removedAt: ctx.now() })
        .where(and(eq(groupBots.groupId, groupId), inArray(groupBots.botId, botIds)))
    await tx
      .delete(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
  })
  forgetMembers(groupId)
  if (botIds.length) await stopRuns(ctx, { groupId, botIds }, by)
  for (const b of theirBots) await postEvent(ctx, groupId, '{bot} 被移出 · 工作区保留', { bot: b.name })
  ctx.bus.publish([userId], { t: 'group.removed', groupId })
}

/** Pushes each member their own view of the group; skips default-section filing for non-group spaces. */
export async function publishGroup(ctx: Ctx, groupId: string) {
  const [row] = await ctx.db.select({ kind: groups.kind }).from(groups).where(eq(groups.id, groupId))
  if (row?.kind === 'group') await fileDefaultSection(ctx, groupId)
  for (const { userId, group } of await groupViews(
    ctx,
    await memberIds(ctx, groupId),
    eq(groups.id, groupId),
  ))
    ctx.bus.publish([userId], { t: 'group.updated', group })
}

/** DMs are titled by their Bot, so renaming or deleting it retitles them. */
export async function publishDmsOf(ctx: Ctx, botId: string) {
  const rows = await ctx.db
    .selectDistinct({ id: groups.id })
    .from(groupBots)
    .innerJoin(groups, eq(groups.id, groupBots.groupId))
    .where(and(eq(groupBots.botId, botId), eq(groups.kind, 'dm'), isNull(groups.archivedAt)))
  for (const g of rows) await publishGroup(ctx, g.id)
}
