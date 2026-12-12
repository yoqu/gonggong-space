import {
  type Answer,
  type Attachment,
  GONGGONG_TOOLS,
  type GonggongToolName,
  type Question,
} from '@gonggong/protocol'
import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lt, lte, or, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Ctx } from '../../context.js'
import {
  bots,
  groupBots,
  groupMembers,
  groupRepos,
  groups,
  messages,
  questionSets,
  runs,
  threadFollows,
  users,
} from '../../db/schema.js'
import { HttpError } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { open } from '../../lib/seal.js'
import { likePattern, patchPaths, snippet } from '../../lib/text.js'
import { connectorRequestTool } from '../connectors/requests.js'
import { groupParams } from '../groups/params.js'
import { activeBots } from '../groups/service.js'
import { type MessageMeta, postMessage, userAuthorName } from '../messages/service.js'
import { connectorStatusTool } from '../plugins/connectors.js'
import { closeOwnPreview, exposePreview } from '../previews/service.js'
import { answerText } from '../questions/dto.js'
import { redactDeep } from '../runs/redact.js'
import { runRedactors } from '../secrets/resolve.js'
import { inMainTimeline, threadSummaries } from '../threads/service.js'
import { artifactCheckout, artifactGet, artifactList } from './artifacts.js'
import { listFeishuMessages } from './feishu.js'
import { kbCreate, kbDelete, kbGet, kbList, kbSearch, kbUpdate } from './knowledge.js'
import { teamOf } from './layers.js'
import {
  marketGet,
  marketInstall,
  marketInstalls,
  marketListTool,
  marketMine,
  marketPublish,
  marketReview,
  marketReviews,
  marketSubmit,
  marketUninstall,
  marketUpdate,
} from './market.js'
import { mcpCreate, mcpDelete, mcpGet, mcpList, mcpToggle, mcpUpdate } from './mcp.js'
import { creationPropose, pluginCatalog } from './plugins.js'
import { progressCard } from './progress.js'
import { scheduleCreate, scheduleDelete, scheduleList, scheduleUpdate } from './schedules.js'
import { secretList, secretRequest } from './secrets.js'
import {
  listSkillVersions,
  skillCreate,
  skillDelete,
  skillGet,
  skillList,
  skillRollback,
  skillToggle,
  skillUpdate,
} from './skills.js'
import { tabCreate, tabList } from './tabs.js'
import { webhookCreate, webhookDelete, webhookList, webhookUpdate } from './webhooks.js'

type Run = typeof runs.$inferSelect
type Group = typeof groups.$inferSelect
type Args<N extends GonggongToolName> = z.infer<(typeof GONGGONG_TOOLS)[N]['input']>
type Scope = { run: Run; groups: Map<string, Group>; pick: (id?: string) => Group }
/** `groups`: whose content the call returned, audited when not the run's own (plan C9). */
export type ToolOutput = { text: string; attachments?: Attachment[]; groups: string[] }

/** A failure the agent can act on: returned as an `isError` tool result, not an HTTP error. */
export class ToolError extends Error {}
export const refuse = (message: string): never => {
  throw new ToolError(message)
}

/** The services' HTTP errors become tool errors the agent can correct. */
export async function asTool<T>(f: () => Promise<T>) {
  try {
    return await f()
  } catch (e) {
    return e instanceof HttpError ? refuse(e.message) : Promise.reject(e)
  }
}

const BODY_MAX = 2000
/** Enough of a bot's instructions to tell what it is good at (schedule_create orders bots by it). */
const INTRO_MAX = 200
const PATCH_MAX = 20_000
const TYPE: Record<Question['type'], string> = {
  single: '单选',
  multi: '多选',
  yesno: '是/否',
  text: '自由文本',
}
const STATE: Record<string, string> = { pending: '等待回答', expired: '超时未答', void: '已作废' }
const MODE: Record<string, string> = { partition: '分区模式', force: '强制同步' }

const time = (d: Date) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
const clip = (s: string, max = BODY_MAX) =>
  s.length > max ? `${s.slice(0, max)}…（已截断，共 ${s.length} 字）` : s

/**
 * The run's own conversation plus the other live groups of its team its bot is in; private chats only from inside
 * (plan C4, 团队层级 D6).
 */
async function scopeOf(ctx: Ctx, run: Run): Promise<Scope> {
  const joined = ctx.db
    .select({ id: groupBots.groupId })
    .from(groupBots)
    .where(and(eq(groupBots.botId, run.botId), isNull(groupBots.removedAt)))
  const team = ctx.db.select({ id: groups.teamId }).from(groups).where(eq(groups.id, run.groupId))
  const rows = await ctx.db
    .select()
    .from(groups)
    .where(
      or(
        eq(groups.id, run.groupId),
        and(
          inArray(groups.id, joined),
          inArray(groups.teamId, team),
          isNull(groups.archivedAt),
          eq(groups.kind, 'group'),
        ),
      ),
    )
    .orderBy(asc(groups.createdAt))
  const map = new Map(rows.map((g) => [g.id, g]))
  const pick = (id = run.groupId) => map.get(id) ?? refuse(`无权读取该群或群不存在：${id}`)
  return { run, groups: map, pick }
}

const date = (s: string) => {
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? refuse(`时间格式无效：${s}`) : d
}

/** Humans' messages and bots' final replies (what agents get as context), with the common filters. */
function messageRows(
  ctx: Ctx,
  where: SQL | undefined,
  f: { author?: string; since?: string; until?: string },
) {
  return ctx.db
    .select({
      id: messages.id,
      seq: messages.seq,
      groupId: messages.groupId,
      body: messages.body,
      meta: messages.meta,
      at: messages.createdAt,
      author: sql<string>`coalesce(${userAuthorName}, ${bots.name}, '')`,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(bots, eq(bots.id, messages.authorBotId))
    .where(
      and(
        where,
        inArray(messages.kind, ['user', 'bot']),
        sql`${messages.meta}->>'command' is null`,
        isNull(messages.recalledAt),
        f.author
          ? or(ilike(users.name, likePattern(f.author)), ilike(bots.name, likePattern(f.author)))
          : undefined,
        f.since ? gte(messages.createdAt, date(f.since)) : undefined,
        f.until ? lte(messages.createdAt, date(f.until)) : undefined,
      ),
    )
}
type MessageRow = Awaited<ReturnType<typeof messageRows>>[number]

const attachmentsOf = (m: Pick<MessageRow, 'meta'>) => (m.meta as MessageMeta).attachments ?? []

function line(m: MessageRow, replies = 0) {
  const files = attachmentsOf(m).map((a) => a.name)
  return `[#${m.seq} ${time(m.at)}] ${m.author}: ${clip(m.body)}${files.length ? `（附件：${files.join('、')}）` : ''}${replies ? `（话题 ${replies} 条回复：thread=${m.seq}）` : ''}`
}

async function listMessages(ctx: Ctx, s: Scope, a: Args<'list_messages'>): Promise<ToolOutput> {
  const g = s.pick(a.group)
  const limit = a.limit ?? 20
  const [root] =
    a.thread === undefined
      ? []
      : await ctx.db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.groupId, g.id), eq(messages.seq, a.thread), isNull(messages.threadRootId)))
  if (a.thread !== undefined && !root) return refuse(`没有这个话题：#${a.thread}`)
  const scope = root ? or(eq(messages.id, root.id), eq(messages.threadRootId, root.id)) : inMainTimeline
  const rows = (where?: SQL) => messageRows(ctx, and(eq(messages.groupId, g.id), scope, where), a)
  let list: MessageRow[]
  if (a.after !== undefined)
    list = await rows(gt(messages.seq, a.after)).orderBy(asc(messages.seq)).limit(limit)
  else if (a.around !== undefined) {
    const older = await rows(lte(messages.seq, a.around))
      .orderBy(desc(messages.seq))
      .limit(Math.floor((limit - 1) / 2) + 1)
    const newer = await rows(gt(messages.seq, a.around))
      .orderBy(asc(messages.seq))
      .limit(limit - older.length)
    list = [...older.reverse(), ...newer]
  } else
    list = (
      await rows(a.before === undefined ? undefined : lt(messages.seq, a.before))
        .orderBy(desc(messages.seq))
        .limit(limit)
    ).reverse()
  const first = list[0]
  const last = list.at(-1)
  if (!first || !last) return { text: '没有符合条件的消息', groups: [] }
  const threads = root
    ? new Map()
    : await threadSummaries(
        ctx,
        list.map((m) => m.id),
      )
  const out = [
    `群「${g.name}」${root ? `话题 #${a.thread} ` : ''}#${first.seq}–#${last.seq}（${list.length} 条）`,
    ...list.map((m) => line(m, threads.get(m.id)?.replyCount)),
  ]
  if (list.length === limit && a.around === undefined)
    out.push(a.after === undefined ? `更早：before=${first.seq}` : `更新：after=${last.seq}`)
  return { text: out.join('\n'), groups: [g.id] }
}

async function searchMessages(ctx: Ctx, s: Scope, a: Args<'search_messages'>): Promise<ToolOutput> {
  const targets = a.group === 'all' ? [...s.groups.values()] : [s.pick(a.group)]
  const list = await messageRows(
    ctx,
    and(
      inArray(
        messages.groupId,
        targets.map((g) => g.id),
      ),
      ilike(messages.body, likePattern(a.query)),
    ),
    a,
  )
    .orderBy(desc(messages.seq))
    .limit(a.limit ?? 10)
  if (!list.length) return { text: `没有命中「${a.query}」的消息`, groups: [] }
  const lines = list.map(
    (m) =>
      `[#${m.seq} ${time(m.at)}] ${s.groups.get(m.groupId)?.name} · ${m.author}: ${snippet(m.body, a.query)}`,
  )
  return {
    text: [`命中「${a.query}」${list.length} 条（从新到旧）`, ...lines].join('\n'),
    groups: [...new Set(list.map((m) => m.groupId))],
  }
}

async function getGroupInfo(ctx: Ctx, s: Scope, a: Args<'get_group_info'>): Promise<ToolOutput> {
  const g = s.pick(a.group)
  const repos = await ctx.db
    .select()
    .from(groupRepos)
    .where(eq(groupRepos.groupId, g.id))
    .orderBy(asc(groupRepos.createdAt))
  const repo = repos.find((r) => r.isPrimary)
  const members = await ctx.db
    .select({ name: users.name, isAdmin: groupMembers.isAdmin })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(eq(groupMembers.groupId, g.id))
    .orderBy(asc(groupMembers.joinedAt))
  const botRows = await ctx.db
    .select({ bot: bots, owner: users.name })
    .from(groupBots)
    .innerJoin(bots, eq(bots.id, groupBots.botId))
    .innerJoin(users, eq(users.id, bots.ownerId))
    .where(and(eq(groupBots.groupId, g.id), isNull(groupBots.removedAt)))
    .orderBy(asc(groupBots.addedAt))
  const others = [...s.groups.values()].filter((x) => x.id !== g.id)
  const out = [
    `群「${g.name}」（${g.kind === 'dm' ? '私聊' : '群聊'} · ${MODE[g.mode] ?? g.mode}）`,
    g.notice ? `公告：${g.notice}` : null,
    repo
      ? repo.workBranch
        ? `仓库：${repo.url}（基准 ${repo.baseBranch} · 工作分支 ${repo.workBranch}）`
        : `仓库：${repo.url}（${repo.baseBranch}）`
      : '仓库：未绑定',
    ...repos.filter((r) => !r.isPrimary).map((r) => `附加仓库：${r.url}（${r.baseBranch}）`),
    '成员：',
    ...members.map((m) => `- ${m.name}${m.isAdmin ? '（管理员）' : ''}`),
    'bot：',
    ...botRows.map(({ bot, owner }) => {
      const online = bot.machineId && ctx.hub.isOnline(bot.machineId)
      const self = bot.id === s.run.botId ? '（你）' : ''
      const intro = bot.systemPrompt.trim().replace(/\s+/g, ' ')
      const about = intro ? ` · 介绍：${clip(intro, INTRO_MAX)}` : ''
      return `- ${bot.name}${self} · 主人 ${owner} · ${bot.agentKind} · ${online ? '在线' : '离线'}${about}`
    }),
    ...(others.length ? ['其他可读的群：', ...others.map((x) => `- ${x.name}（id: ${x.id}）`)] : []),
  ]
  return { text: out.filter((l) => l !== null).join('\n'), groups: [g.id] }
}

type QuestionSet = typeof questionSets.$inferSelect

function questionBlock(prefix: string, set: QuestionSet, answeredBy: string | null) {
  const answers = set.answers as Answer[] | null
  const head =
    set.status === 'answered'
      ? `${prefix} · ${answeredBy ?? '群成员'} 的回答：`
      : `${prefix}（${STATE[set.status] ?? set.status}）：`
  const lines = (set.questions as Question[]).map((q, i) => {
    const base = `${i + 1}. ${q.title}（${TYPE[q.type]}）`
    const answer = answerText(q, answers)
    return answer === null ? base : `${base}→ ${answer}`
  })
  return [head, ...lines].join('\n')
}

function questionRows(ctx: Ctx, where: SQL) {
  return ctx.db
    .select({ set: questionSets, bot: bots.name, answeredBy: users.name })
    .from(questionSets)
    .innerJoin(runs, eq(runs.id, questionSets.runId))
    .innerJoin(bots, eq(bots.id, runs.botId))
    .leftJoin(users, eq(users.id, questionSets.answeredBy))
    .where(where)
}

async function getRun(ctx: Ctx, s: Scope, a: Args<'get_run'>): Promise<ToolOutput> {
  const ref = a.run ?? `#${a.message}`
  let runId = a.run
  if (a.message !== undefined) {
    const [m] = await ctx.db
      .select({ runId: messages.runId })
      .from(messages)
      .where(and(eq(messages.seq, a.message), inArray(messages.groupId, [...s.groups.keys()])))
    runId = m?.runId ?? refuse(`#${a.message} 不是 Bot 的运行回复`)
  }
  const [r] = runId && isUuid(runId) ? await ctx.db.select().from(runs).where(eq(runs.id, runId)) : []
  const group = r && s.groups.get(r.groupId)
  if (!r || !group) return refuse(`找不到该运行：${ref}`)
  const [bot] = await ctx.db.select({ name: bots.name }).from(bots).where(eq(bots.id, r.botId))
  const [trigger] = await messageRows(ctx, eq(messages.id, r.triggerMessageId), {})
  const [reply] = await messageRows(ctx, and(eq(messages.runId, r.id), eq(messages.kind, 'bot')), {})
    .orderBy(desc(messages.seq))
    .limit(1)
  const questions = await questionRows(ctx, eq(questionSets.runId, r.id)).orderBy(asc(questionSets.createdAt))
  const patch = r.patch ? open(r.patch) : null
  const files = patch ? patchPaths(patch) : []
  const usage = r.usage as { totalTokens?: number } | null
  const out = [
    `运行 ${r.id} · ${bot?.name} · 群「${group.name}」`,
    trigger ? `触发（#${trigger.seq}）${trigger.author}: ${clip(trigger.body)}` : null,
    `状态：${r.status}${r.step ? ` · ${r.step}` : ''}`,
    `时间：${time(r.queuedAt)} → ${r.endedAt ? time(r.endedAt) : '进行中'}`,
    r.summary ? `摘要：${r.summary}` : null,
    files.length ? `改动文件：${files.join('、')}` : r.filesChanged ? `改动文件：${r.filesChanged} 个` : null,
    usage?.totalTokens ? `用量：${usage.totalTokens} tokens` : null,
    ...questions.map((q) => questionBlock('提问', q.set, q.answeredBy)),
    reply ? `回复（#${reply.seq}）：${clip(reply.body)}` : null,
  ]
  if (a.include_patch)
    out.push(
      patch
        ? `diff：\n${clip(patch, PATCH_MAX)}`
        : r.purgedAt
          ? '运行过程已过期，diff 已清理'
          : '本轮没有 diff',
    )
  return { text: out.filter((l) => l !== null).join('\n'), groups: [r.groupId] }
}

async function listQuestions(ctx: Ctx, s: Scope, a: Args<'list_questions'>): Promise<ToolOutput> {
  const g = s.pick(a.group)
  const rows = await questionRows(ctx, eq(runs.groupId, g.id))
    .orderBy(desc(questionSets.createdAt))
    .limit(a.limit ?? 10)
  if (!rows.length) return { text: '暂无提问', groups: [] }
  const blocks = rows.map(
    (q) => `[${time(q.set.createdAt)}] ${questionBlock(`${q.bot} 提问`, q.set, q.answeredBy)}`,
  )
  return { text: blocks.join('\n\n'), groups: [g.id] }
}

async function fetchAttachments(ctx: Ctx, s: Scope, a: Args<'fetch_attachments'>): Promise<ToolOutput> {
  const [m] = await ctx.db
    .select({ groupId: messages.groupId, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.seq, a.message), inArray(messages.groupId, [...s.groups.keys()])))
  if (!m) return refuse(`找不到消息 #${a.message}`)
  const attachments = attachmentsOf(m)
  if (!attachments.length) return refuse(`#${a.message} 没有附件`)
  return { text: `#${a.message} 的附件：`, attachments, groups: [m.groupId] }
}

/** Registers the next hop; it starts once this run completes (spec §4.6), so the reply is in its context. */
async function handOff(ctx: Ctx, s: Scope, a: Args<'hand_off'>): Promise<ToolOutput> {
  const { run } = s
  const max = (await groupParams(ctx, s.pick())).chainMaxHops
  if (run.hop >= max) refuse(`接力已达上限（${max} 跳），不能再交给其他 Bot；请在回复里说明，由群成员决定`)
  // Other groups in scope are exactly the live team groups this bot is in.
  const target = s.groups.get(a.group ?? run.groupId) ?? refuse(`你不在该群或群不存在：${a.group}`)
  const away = target.id !== run.groupId
  const members = await activeBots(ctx, target.id)
  const name = a.bot.trim().replace(/^@/, '')
  const toMain = a.thread === 'main'
  if (toMain && away) refuse('thread 只用于本群：交给其他群的 Bot 总在该群主会话')
  const bot = members.find((b) => b.name === name)
  if (bot?.id === run.botId) {
    if (!toMain) refuse('不能交给自己')
    const [trigger] = await ctx.db
      .select({ thread: messages.threadRootId })
      .from(messages)
      .where(eq(messages.id, run.triggerMessageId))
    if (!trigger?.thread) refuse('你已在主会话，不能交给自己')
  }
  if (!bot) {
    const others = members.filter((b) => b.id !== run.botId).map((b) => b.name)
    const where = away ? `群「${target.name}」` : '本群'
    return refuse(`${where}没有叫「${name}」的 Bot，可接手的有：${others.join('、') || '无'}`)
  }
  if (a.report) {
    if (away) refuse('交回只用于本群的 Bot')
    if (bot.id === run.botId) refuse('交回不能交给自己')
    if (run.hop + 2 > max)
      refuse(`交回要再用 2 跳，超过接力上限（${max} 跳）；请自己完成，或在回复里说明由群成员决定`)
  }
  const task = a.task.trim()
  const groupId = away ? target.id : undefined
  const handoffs = [
    ...run.handoffs.filter(
      (h) => h.threadRootId || h.botId !== bot.id || h.groupId !== groupId || !!h.toMain !== toMain,
    ),
    {
      botId: bot.id,
      task,
      ...(groupId && { groupId }),
      ...(toMain && { toMain }),
      ...(a.report && { report: true }),
    },
  ]
  await ctx.db.update(runs).set({ handoffs }).where(eq(runs.id, run.id))
  const who = away ? `群「${target.name}」的「${bot.name}」` : `「${bot.name}」${toMain ? '在主会话' : ''}`
  const back = a.report ? '，做完自动交回给你' : ''
  return { text: `已登记：本轮结束后由${who}接手（任务：${task}）${back}。回复里不需要再 @ 它。`, groups: [] }
}

const THREADS_PER_TURN = 3

/**
 * A thread for a hop: its opening message goes out now, the bot starts in it once this run completes (like hand_off).
 * The chain's initiator follows it so it does not get lost under the main timeline.
 */
async function threadCreate(ctx: Ctx, s: Scope, a: Args<'thread_create'>): Promise<ToolOutput> {
  const { run } = s
  const group = s.pick()
  const max = (await groupParams(ctx, group)).chainMaxHops
  if (run.hop >= max) refuse(`接力已达上限（${max} 跳），不能再开话题；请在回复里说明，由群成员决定`)
  if (run.handoffs.filter((h) => h.threadRootId).length >= THREADS_PER_TURN)
    refuse(`每轮最多开 ${THREADS_PER_TURN} 个话题`)
  const members = await activeBots(ctx, group.id)
  const name = a.bot.trim().replace(/^@/, '')
  const bot =
    members.find((b) => b.name === name) ??
    refuse(`这里没有叫「${name}」的 Bot，可选的有：${members.map((b) => b.name).join('、')}`)
  const task = a.task.trim()
  const root = await postMessage(ctx, {
    groupId: group.id,
    kind: 'bot',
    authorBotId: run.botId,
    body: a.title.trim(),
    meta: {},
  })
  await ctx.db
    .update(runs)
    .set({ handoffs: [...run.handoffs, { botId: bot.id, task, threadRootId: root.id }] })
    .where(eq(runs.id, run.id))
  if (run.originUserId)
    await ctx.db
      .insert(threadFollows)
      .values({ rootMessageId: root.id, userId: run.originUserId, groupId: group.id })
      .onConflictDoNothing()
  return {
    text: `已开话题 #${root.seq}「${root.body}」：本轮结束后由「${bot.name}」在话题里接手（任务：${task}）。`,
    groups: [],
  }
}

const TOOLS: { [N in GonggongToolName]: (ctx: Ctx, s: Scope, a: Args<N>) => Promise<ToolOutput> } = {
  list_messages: listMessages,
  search_messages: searchMessages,
  get_group_info: getGroupInfo,
  get_run: getRun,
  list_questions: listQuestions,
  fetch_attachments: fetchAttachments,
  list_feishu_messages: (ctx, s, a) => listFeishuMessages(ctx, s.run, a),
  preview_expose: async (ctx, s, a) => ({ text: await exposePreview(ctx, s.run, a), groups: [] }),
  preview_close: async (ctx, s, a) => ({ text: await closeOwnPreview(ctx, s.run, a.preview), groups: [] }),
  hand_off: handOff,
  thread_create: threadCreate,
  schedule_create: (ctx, s, a) => scheduleCreate(ctx, s.run, a),
  schedule_list: (ctx, s) => scheduleList(ctx, s.run),
  schedule_update: (ctx, s, a) => scheduleUpdate(ctx, s.run, a),
  schedule_delete: (ctx, s, a) => scheduleDelete(ctx, s.run, a),
  webhook_create: (ctx, s, a) => webhookCreate(ctx, s.run, a),
  webhook_list: (ctx, s) => webhookList(ctx, s.run),
  webhook_update: (ctx, s, a) => webhookUpdate(ctx, s.run, a),
  webhook_delete: (ctx, s, a) => webhookDelete(ctx, s.run, a),
  skill_list: (ctx, s) => skillList(ctx, s.run),
  skill_get: (ctx, s, a) => skillGet(ctx, s.run, a),
  skill_create: (ctx, s, a) => skillCreate(ctx, s.run, a),
  skill_update: (ctx, s, a) => skillUpdate(ctx, s.run, a),
  skill_delete: (ctx, s, a) => skillDelete(ctx, s.run, a),
  skill_toggle: (ctx, s, a) => skillToggle(ctx, s.run, a),
  skill_versions: (ctx, s, a) => listSkillVersions(ctx, s.run, a),
  skill_rollback: (ctx, s, a) => skillRollback(ctx, s.run, a),
  market_list: (ctx, s, a) => marketListTool(ctx, s.run, a),
  market_get: (ctx, s, a) => marketGet(ctx, s.run, a),
  market_publish: (ctx, s, a) => marketPublish(ctx, s.run, a),
  market_mine: (ctx, s) => marketMine(ctx, s.run),
  market_submit: (ctx, s, a) => marketSubmit(ctx, s.run, a),
  market_update: (ctx, s, a) => marketUpdate(ctx, s.run, a),
  market_installs: (ctx, s) => marketInstalls(ctx, s.run),
  market_install: (ctx, s, a) => marketInstall(ctx, s.run, a),
  market_uninstall: (ctx, s, a) => marketUninstall(ctx, s.run, a),
  market_reviews: (ctx, s) => marketReviews(ctx, s.run),
  market_review: (ctx, s, a) => marketReview(ctx, s.run, a),
  kb_list: (ctx, s, a) => kbList(ctx, s.run, a),
  kb_get: (ctx, s, a) => kbGet(ctx, s.run, a),
  kb_search: (ctx, s, a) => kbSearch(ctx, s.run, a),
  kb_create: (ctx, s, a) => kbCreate(ctx, s.run, a),
  kb_update: (ctx, s, a) => kbUpdate(ctx, s.run, a),
  kb_delete: (ctx, s, a) => kbDelete(ctx, s.run, a),
  tab_list: (ctx, s) => tabList(ctx, s.run),
  tab_create: (ctx, s, a) => tabCreate(ctx, s.run, a),
  mcp_list: (ctx, s) => mcpList(ctx, s.run),
  mcp_get: (ctx, s, a) => mcpGet(ctx, s.run, a),
  mcp_create: (ctx, s, a) => mcpCreate(ctx, s.run, a),
  mcp_update: (ctx, s, a) => mcpUpdate(ctx, s.run, a),
  mcp_toggle: (ctx, s, a) => mcpToggle(ctx, s.run, a),
  mcp_delete: (ctx, s, a) => mcpDelete(ctx, s.run, a),
  secret_list: (ctx, s) => secretList(ctx, s.run),
  secret_request: (ctx, s, a) => secretRequest(ctx, s.run, a),
  connector_status: async (ctx, s, a) => connectorStatusTool(ctx, s.run, await teamOf(ctx, s.run), a),
  connector_request: (ctx, s, a) => connectorRequestTool(ctx, s.run, a),
  progress_card: (ctx, s, a) => progressCard(ctx, s.run, a),
  plugin_catalog: (ctx, s, a) => pluginCatalog(ctx, s.run, a),
  creation_propose: (ctx, s, a) => creationPropose(ctx, s.run, a),
  artifact_list: (ctx, s, a) => artifactList(ctx, s.run, a),
  artifact_get: (ctx, s, a) => artifactGet(ctx, s.run, a),
  artifact_checkout: (ctx, s, a) => artifactCheckout(ctx, s.run, a),
}

export async function callTool(
  ctx: Ctx,
  run: Run,
  name: GonggongToolName,
  args: unknown,
): Promise<ToolOutput> {
  const parsed = GONGGONG_TOOLS[name].input.safeParse(args ?? {})
  if (!parsed.success) return refuse(`参数无效：${z.prettifyError(parsed.error)}`)
  const tool = TOOLS[name] as (ctx: Ctx, s: Scope, a: unknown) => Promise<ToolOutput>
  // What the agent writes (messages, hand-offs, knowledge, skill files, prompts, titles) never stores a known value.
  const masked = redactDeep(parsed.data, (await runRedactors(ctx, run.id)).mask)
  return tool(ctx, await scopeOf(ctx, run), masked)
}
