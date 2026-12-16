import type { ShareTaskReq, ShareTaskRes } from '@gonggong/protocol'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import { artifactMembers, artifacts, groupMembers, messages, personalTasks } from '../../db/schema.js'
import { t } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { cardOf } from '../artifacts/service.js'
import type { SessionUser } from '../auth/session.js'
import { requireMember } from '../groups/service.js'
import { forgetGuests } from '../messages/guests.js'
import { postEvent, postMessage } from '../messages/service.js'
import { sanitizeForShare } from './sanitize.js'
import { publishTaskUpdated, requireTaskOwner } from './service.js'

export async function shareTask(
  ctx: Ctx,
  me: SessionUser,
  taskId: string,
  input: z.output<typeof ShareTaskReq>,
): Promise<ShareTaskRes> {
  const { task, group } = await requireTaskOwner(ctx, taskId, me.id)
  const { group: target } = await requireMember(ctx, input.targetGroupId, me.id)
  if (target.kind !== 'group' && target.kind !== 'dm') {
    return fail('invalid', '只能分享到群聊或私聊')
  }
  if (target.teamId !== task.teamId) {
    return fail('forbidden', '只能分享到本团队的群聊或私聊')
  }

  const cleanNote = input.note.trim() ? sanitizeForShare(input.note.trim()) : ''
  let sharedMessageId: string

  if (input.mode === 'reply') {
    const messageId = input.messageId ?? fail('invalid', '选择要分享的回复')
    const [msg] = isUuid(messageId)
      ? await ctx.db
          .select()
          .from(messages)
          .where(
            and(eq(messages.id, messageId), eq(messages.groupId, task.groupId), isNull(messages.recalledAt)),
          )
      : []
    if (!msg) return fail('not_found', '消息不存在')
    if (msg.kind !== 'bot') return fail('invalid', '只能分享 Bot 的回复')

    const [firstReply] = await ctx.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.groupId, task.groupId), eq(messages.kind, 'bot'), isNull(messages.recalledAt)))
      .orderBy(asc(messages.seq))
      .limit(1)
    const isFirstBotReply = firstReply?.id === msg.id
    // Only an explicitly named/locked first reply may use the task title; follow-ups & untitled tasks stay neutral.
    const heading = isFirstBotReply && task.titleLocked ? sanitizeForShare(group.name) : t('对话回复摘要')
    const cleanBody = sanitizeForShare(msg.body.trim())
    const postedBody = [
      `「${heading}」`,
      ...(cleanNote ? [cleanNote] : []),
      ...(cleanBody ? [cleanBody] : []),
    ].join('\n\n')
    const dto = await postMessage(ctx, {
      groupId: target.id,
      kind: 'user',
      authorUserId: me.id,
      body: postedBody,
      meta: { mentions: [] },
    })
    sharedMessageId = dto.id
  } else {
    const artifactId = input.artifactId ?? fail('invalid', '选择要分享的作品')
    const [art] = isUuid(artifactId)
      ? await ctx.db
          .select()
          .from(artifacts)
          .where(
            and(
              eq(artifacts.id, artifactId),
              eq(artifacts.groupId, task.groupId),
              isNull(artifacts.archivedAt),
            ),
          )
      : []
    if (!art) return fail('not_found', '产物不存在')

    const members = await ctx.db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, target.id))
    const grantees = members.map((m) => m.userId).filter((id) => id !== art.createdBy)
    if (grantees.length) {
      await ctx.db
        .insert(artifactMembers)
        .values(grantees.map((userId) => ({ artifactId: art.id, userId, role: 'view', grantedBy: me.id })))
        .onConflictDoNothing()
      forgetGuests()
    }

    if (cleanNote) {
      await postMessage(ctx, {
        groupId: target.id,
        kind: 'user',
        authorUserId: me.id,
        body: cleanNote,
        meta: { mentions: [] },
      })
    }
    const cleanTitle = sanitizeForShare(art.title)
    const rawCard = await cardOf(ctx.db, art)
    const dto = await postEvent(
      ctx,
      target.id,
      '{user} 分享了作品「{title}」',
      { user: me.name, title: cleanTitle },
      { card: { ...rawCard, title: sanitizeForShare(rawCard.title) } },
    )
    sharedMessageId = dto.id
  }

  await ctx.db
    .update(personalTasks)
    .set({ lastSharedAt: ctx.now() })
    .where(eq(personalTasks.groupId, task.groupId))
  await publishTaskUpdated(ctx, me.id, task.groupId)

  return { targetGroupId: target.id, messageId: sharedMessageId }
}
