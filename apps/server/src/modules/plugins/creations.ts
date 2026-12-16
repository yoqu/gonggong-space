import { randomUUID } from 'node:crypto'
import {
  AUTO_DESIGN_SYSTEM,
  type CreationCard,
  type CreationDraftCard,
  type CreationReq,
  type CreationRes,
  createsArtifacts,
  groupDesignSystemId,
  type PluginInput,
  type PluginManifest,
  teamDesignSystemId,
  templateInputs,
  usesDesignSystem,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { artifacts, messages } from '../../db/schema.js'
import { type MessageKey, zh } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { editorVersionFor } from '../artifacts/editors.js'
import { pluginKit } from '../artifacts/kit.js'
import { type Artifact, cardOf, newArtifactDir } from '../artifacts/service.js'
import { claimAttachments } from '../attachments/service.js'
import { mirrorUserMessage } from '../feishu/outbound.js'
import { requireMember } from '../groups/service.js'
import {
  authorName,
  type MessageMeta,
  type MessageRow,
  memberIds,
  messageDto,
  postEvent,
  postMessage,
  publishMessage,
} from '../messages/service.js'
import { triggerRuns } from '../runs/trigger.js'
import { followOnReply, isArtifactChat, touchThread } from '../threads/service.js'
import { designSystemDto, findAccessibleDesignSystem } from './designSystems.js'
import { botStates, groupPluginList, pluginBlocker, requirePluginsOn, skillLine } from './service.js'

/** The picked one of `list`; null only when the plugin offers none. */
function pick<T extends { id: string }>(
  list: T[],
  id: string | null,
  missing: MessageKey,
  unknown: MessageKey,
) {
  if (id === null) return list.length ? fail('invalid', missing) : null
  return list.find((x) => x.id === id) ?? fail('invalid', unknown)
}

/** The design system a creation uses: a preset of the plugin, 自动 (the agent picks a preset) or a team/group import. */
export async function designSource(ctx: Ctx, groupId: string, m: PluginManifest, key: string | null) {
  if (key === AUTO_DESIGN_SYSTEM) return { kind: 'auto' as const, key, title: '自动选择', swatches: [] }
  if (groupDesignSystemId(key) !== null || teamDesignSystemId(key) !== null) {
    const found =
      (await findAccessibleDesignSystem(ctx, { groupId }, key as string)) ?? fail('invalid', '设计系统不存在')
    return { kind: found.kind, key: key as string, row: found.row, ...designSystemDto(found.row) }
  }
  const preset = pick(m.designSystems, key, '请选择设计系统', '设计系统不存在')
  return preset && { kind: 'preset' as const, key: preset.id, ...preset }
}

/**
 * The template's form values as `label：value` lines; defaults fill what was left out, values of other inputs are
 * dropped. `missing` lists blank required ones, which only a proposal may leave.
 */
function inputLines(asked: PluginInput[], values: CreationReq['inputs'], lenient: boolean) {
  const missing: string[] = []
  const lines = asked.flatMap((i) => {
    const v = values[i.id] ?? i.default
    const label = { label: i.label }
    if (i.type === 'boolean') {
      if (v !== null && typeof v !== 'boolean') fail('invalid', '参数格式不对：{label}', label)
      return v === null ? [] : [{ label: i.label, value: v ? '是' : '否' }]
    }
    if (v !== null && typeof v !== 'string') fail('invalid', '参数格式不对：{label}', label)
    const text = ((v as string | null) ?? '').trim()
    if (!text) {
      if (i.required && !lenient) fail('invalid', '请填写{label}', label)
      if (i.required) missing.push(i.label)
      return []
    }
    if (i.type === 'select' && !i.options.includes(text)) fail('invalid', '{label}的取值不在选项里', label)
    return [{ label: i.label, value: text }]
  })
  return { lines, missing }
}

type Draft = Pick<
  CreationReq,
  'pluginId' | 'templateId' | 'designSystemId' | 'inputs' | 'directions' | 'botId'
>

/** A creation checked against the group's plugins and the bot as `originUserId` would start it now. */
export async function resolve(ctx: Ctx, groupId: string, originUserId: string, req: Draft, lenient: boolean) {
  await requirePluginsOn(ctx.db)
  const found =
    (await groupPluginList(ctx.db, groupId)).find((r) => r.plugin.id === req.pluginId && r.enabledInGroup) ??
    fail('conflict', '这个插件没有在本群启用')
  const m = found.version.manifest
  if (!createsArtifacts(m)) fail('invalid', '这个插件不能用来创作')
  const template = pick(m.templates, req.templateId, '请选择模板', '模板不存在')
  const ds = usesDesignSystem(m, template)
    ? await designSource(ctx, groupId, m, req.designSystemId)
    : req.designSystemId === null
      ? null
      : fail('invalid', '这个模板不用设计系统')
  const { lines, missing } = inputLines(templateInputs(m, template), req.inputs, lenient)
  const [bot] = await botStates(ctx, groupId, originUserId, req.botId)
  if (!bot) return fail('not_found', 'Bot 不在本群')
  if (pluginBlocker(m, bot.state, found.version.id))
    fail('conflict', '{bot} 现在用不了这个插件', { bot: bot.name })
  const card: CreationCard = {
    type: 'creation',
    pluginId: found.plugin.id,
    pluginTitle: m.title,
    category: m.category,
    pluginVersion: m.version,
    template: template && { id: template.id, title: template.title },
    designSystem: ds && { id: ds.key, title: ds.title, swatches: ds.swatches },
    inputs: lines,
    directions: req.directions,
    botId: bot.id,
    botName: bot.name,
  }
  return { m, card, design: ds, missing, versionId: found.version.id, features: bot.state.features }
}

const L1_FILES =
  '按 SKILL.md 的多屏结构写：gg-artifact.json（清单，每屏写 prompt：一段设计说明，讲这屏做什么、有哪些模块、关键文案和跳转）、DESIGN.md 和 tokens.css（从所选设计系统原样复制到产物根目录；参数给了 DESIGN.md、参考网站或参考仓库时按 SKILL.md 生成）、screens/<id>.html（每屏一个完整 HTML）、assets/（图片等）'

/** Where the artifact goes (agent-facing): hosted ones are uploaded by the daemon, others published with preview_static. */
function outputLines(hosted: { dir: string } | null, l1: boolean) {
  if (hosted)
    return [
      `产物目录：${hosted.dir}/（由共工空间托管：运行前已检出到工作区，跑完自动上传为新版本并更新群里的产物卡片，不需要 preview_static）。`,
      l1
        ? `${L1_FILES}；index.html 和 _gg/ 由平台托管提供，不要复制也不要修改。`
        : `以 ${hosted.dir}/index.html 为入口。`,
      '完成后简短说明做了什么。',
    ]
  return l1
    ? [
        `产物写到 design/<slug>/（slug 用简短的英文小写和连字符）。${L1_FILES}；没有平台托管，预览要用外壳：把 skill 目录的 kit/index.html 复制为 index.html、kit/gg-kit.css 和 kit/gg-kit.js 复制到 _gg/（原样复制，不要修改）。完成后用 preview_static 发布，再简短说明做了什么。`,
      ]
    : [
        '产物写到 design/<slug>/index.html（slug 用简短的英文小写和连字符），完成后用 preview_static 发布，再简短说明做了什么。',
      ]
}

type Design = Awaited<ReturnType<typeof designSource>>

/** The design-system lines (agent-facing). Filled-in design sources (PluginInput.designSource) win over a preset. */
function designLines(m: PluginManifest, card: CreationCard, design: Design) {
  const sourceLabels = new Set(m.inputs.filter((i) => i.designSource).map((i) => i.label))
  const sources = card.inputs.filter((i) => sourceLabels.has(i.label)).map((i) => `「${i.label}」`)
  if (!design) return []
  if (design.kind === 'auto')
    return [
      '设计系统：未指定，按需求从 skill 目录下的预设里挑最合适的一个（先读它的 DESIGN.md 和 tokens.css），回复里说明选了哪个、为什么：',
      ...m.designSystems.map((d) => `- ${d.dir}/ ${d.title}：${d.description}`),
    ]
  if (design.kind !== 'preset') {
    const { title, designMd, tokensCss, url, repo } = design.row
    const scopeLabel = design.kind === 'team' ? '团队设计系统' : '本群导入的设计系统'
    return [
      designMd
        ? `设计系统：${scopeLabel}「${title}」，按 SKILL.md 当作「粘贴 DESIGN.md」处理（原文见下），并生成 tokens.css。`
        : tokensCss
          ? `设计系统：${scopeLabel}「${title}」，按下面的 tokens.css 令牌构建设计系统并补充 DESIGN.md。`
          : `设计系统：${scopeLabel}「${title}」，按 SKILL.md 从下面的参考来源提取 DESIGN.md 和 tokens.css。`,
      ...(url ? [`参考网站：${url}`] : []),
      ...(repo ? [`参考仓库：${repo}`] : []),
      // Four backticks: a DESIGN.md may hold ``` blocks of its own.
      ...(designMd ? ['DESIGN.md 原文：', '````markdown', designMd, '````'] : []),
      ...(!designMd && tokensCss ? ['tokens.css 原文：', '````css', tokensCss, '````'] : []),
    ]
  }
  return sources.length
    ? [
        `设计系统：以参数里的${sources.join('、')}为准，按 SKILL.md 生成 DESIGN.md 和 tokens.css；所选预设「${design.title}」（skill 目录下的 ${design.dir}/）只在设计来源没有覆盖的地方作参考。`,
      ]
    : [
        `设计系统：${design.title}（${design.id}），先读取 skill 目录下的 ${design.dir}/DESIGN.md 和 ${design.dir}/tokens.css。`,
      ]
}

/** What the agent is asked to do (agent-facing: not translated). */
export function instructions(
  m: PluginManifest,
  card: CreationCard,
  design: Design,
  hosted: { dir: string } | null,
  l1: boolean,
) {
  return [
    `@${card.botName} 请用插件「${m.title}」（${m.name} v${m.version}）创作。`,
    skillLine(m.name, m.entry!),
    ...(card.template ? [`模板：${card.template.title}（${card.template.id}）`] : []),
    ...designLines(m, card, design),
    `先出 2–3 个视觉方向：${card.directions ? '是' : '否'}`,
    ...(card.inputs.length ? ['参数：', ...card.inputs.map((i) => `- ${i.label}：${i.value}`)] : []),
    ...outputLines(hosted, l1),
  ].join('\n')
}

const textOf = (v: string | boolean | undefined) => (typeof v === 'string' ? v.trim() : '')

/** The artifact's title: the creation's 主题 input, else the prompt's first phrase, the template or the plugin. */
function creationTitle(m: PluginManifest, req: CreationReq, card: CreationCard) {
  const prompt = m.composer
    ? (textOf(req.inputs[m.composer.prompt]).split(/[\n，。,.:：；;！!？?]/)[0] ?? '')
    : ''
  const lead = prompt.length > 24 ? `${prompt.slice(0, 24)}…` : prompt
  return (textOf(req.inputs.title) || lead || card.template?.title || card.pluginTitle).slice(0, 80)
}

/** A pending 创作确认卡 of the group. */
async function pendingDraft(ctx: Ctx, groupId: string, messageId: string) {
  const [row] = isUuid(messageId)
    ? await ctx.db.select().from(messages).where(eq(messages.id, messageId))
    : []
  const card = (row?.meta as MessageMeta | undefined)?.card
  if (!row || row.groupId !== groupId || card?.type !== 'creation-draft')
    return fail('not_found', '这张创作确认卡不存在')
  if (card.status !== 'pending') fail('conflict', '这张创作确认卡已经处理过了')
  return { row: row as MessageRow, card }
}

async function settleDraft(
  ctx: Ctx,
  row: MessageRow,
  card: CreationDraftCard,
  patch: Pick<CreationDraftCard, 'status' | 'by' | 'creationId'>,
) {
  const [updated] = await ctx.db
    .update(messages)
    .set({ meta: { ...(row.meta as MessageMeta), card: { ...card, ...patch } } })
    .where(eq(messages.id, row.id))
    .returning()
  const dto = messageDto(updated as MessageRow, await authorName(ctx, updated as MessageRow))
  ctx.bus.publish(await memberIds(ctx, dto.groupId), { t: 'message.edited', message: dto })
}

/**
 * POST /api/groups/:id/creations: a creation card from the requester @-ing the bot, which triggers its turn. With
 * `fromDraft` it also marks that 创作确认卡 started.
 */
export async function createCreation(
  ctx: Ctx,
  me: { id: string; name: string },
  groupId: string,
  req: CreationReq,
) {
  const { group } = await requireMember(ctx, groupId, me.id)
  const draft = req.fromDraft ? await pendingDraft(ctx, group.id, req.fromDraft) : null
  const { m, card, design, versionId, features } = await resolve(ctx, group.id, me.id, req, false)
  // A daemon that checks artifacts out and uploads them gets one made up front (§2); older ones publish themselves.
  const hosted = features.includes('artifacts')
  const l1 = !!(await pluginKit(ctx.db, versionId))
  // Started from a card in a thread, the creation goes on there.
  const thread = draft?.row.threadRootId
  const [root] = thread ? await ctx.db.select().from(messages).where(eq(messages.id, thread)) : []
  const { row, artifact } = await ctx.db.transaction(async (tx) => {
    const id = randomUUID()
    const files = await claimAttachments(tx, req.attachmentIds, {
      uploaderId: me.id,
      groupId: group.id,
      messageId: id,
    })
    const [artifact] = hosted
      ? await tx
          .insert(artifacts)
          .values({
            groupId: group.id,
            pluginId: card.pluginId,
            pluginVersionId: versionId,
            kind: m.artifact?.kind ?? 'prototype',
            editorVersion: editorVersionFor(m.artifact?.kind ?? 'prototype'),
            designSystemId: design?.kind === 'auto' ? null : (card.designSystem?.id ?? null),
            title: creationTitle(m, req, card),
            dir: newArtifactDir(card.template?.id ?? m.name),
            botId: card.botId,
            visibility: group.kind === 'dm' || group.kind === 'task' ? 'private' : 'group',
            createdBy: me.id,
          })
          .returning()
      : []
    const meta: MessageMeta = {
      mentions: [card.botId],
      card,
      ...(files.length > 0 && { attachments: files }),
      ...(artifact && { artifactRefs: [artifact.id] }),
    }
    const body = instructions(m, card, design, artifact ? { dir: artifact.dir } : null, l1)
    const [inserted] = await tx
      .insert(messages)
      .values({
        id,
        groupId: group.id,
        kind: 'user',
        authorUserId: me.id,
        body,
        meta,
        threadRootId: root?.id,
      })
      .returning()
    if (root && !isArtifactChat(root)) await followOnReply(tx, root, inserted as MessageRow, [])
    return { row: inserted as MessageRow, artifact: artifact as Artifact | undefined }
  })
  const dto = messageDto(row, me.name)
  await publishMessage(ctx, dto)
  if (artifact) {
    const posted = await postEvent(
      ctx,
      group.id,
      '产物「{title}」',
      { title: artifact.title },
      {
        card: await cardOf(ctx.db, artifact),
      },
      root?.id,
    )
    await ctx.db.update(artifacts).set({ messageId: posted.id }).where(eq(artifacts.id, artifact.id))
  }
  await touchThread(ctx, root?.id)
  if (draft)
    await settleDraft(ctx, draft.row, draft.card, { status: 'started', by: me.name, creationId: row.id })
  if (!root || !isArtifactChat(root)) await mirrorUserMessage(ctx, row, me)
  await triggerRuns(ctx, row)
  return { ...dto, ...(artifact && { artifactId: artifact.id }) } satisfies CreationRes
}

/** POST /api/groups/:id/creation-drafts/:messageId/dismiss — 不用了. */
export async function dismissDraft(
  ctx: Ctx,
  me: { id: string; name: string },
  groupId: string,
  messageId: string,
) {
  await requireMember(ctx, groupId, me.id)
  const { row, card } = await pendingDraft(ctx, groupId, messageId)
  await settleDraft(ctx, row, card, { status: 'dismissed', by: me.name, creationId: null })
}

/** creation_propose: the run's bot posts a 创作确认卡 for a member to start; blank required inputs are listed. */
export async function proposeCreation(
  ctx: Ctx,
  run: { groupId: string; botId: string; originUserId: string; threadRootId: string | null },
  req: Omit<Draft, 'botId'>,
  note: string | null,
) {
  const { card, missing } = await resolve(
    ctx,
    run.groupId,
    run.originUserId,
    { ...req, botId: run.botId },
    true,
  )
  const draft: CreationDraftCard = {
    ...card,
    type: 'creation-draft',
    missing,
    note,
    status: 'pending',
    by: null,
    creationId: null,
  }
  const i18n = {
    key: '{bot} 提议用「{plugin}」创作，等群成员确认',
    params: { bot: card.botName, plugin: card.pluginTitle },
  } as const
  const summary = [
    card.template?.title,
    card.designSystem?.title,
    ...card.inputs.map((i) => `${i.label}：${i.value}`),
  ]
  const dto = await postMessage(ctx, {
    groupId: run.groupId,
    kind: 'event',
    body: [zh(i18n.key, i18n.params), summary.filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
    meta: { card: draft, i18n } satisfies MessageMeta,
    threadRootId: run.threadRootId,
  })
  await touchThread(ctx, run.threadRootId)
  return { id: dto.id, missing }
}
