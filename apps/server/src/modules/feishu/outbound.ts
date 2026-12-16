import { and, eq, inArray } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import {
  attachments,
  bots,
  feishuApps,
  feishuIdentities,
  feishuMessageLinks,
  groups,
  messages,
  runs,
  users,
} from '../../db/schema.js'
import { translator } from '../../i18n/index.js'
import type { AttachmentRow } from '../attachments/service.js'
import { openStored } from '../attachments/service.js'
import type { MessageMeta } from '../messages/service.js'
import { groupProxyApp, mainApp } from './apps.js'
import { webhookNotificationCard } from './cards.js'
import {
  type FeishuBody,
  type FeishuCreds,
  FeishuError,
  type FeishuFileType,
  isFeishuNoScope,
} from './client.js'
import { credsOf, type FeishuAppRow } from './gateway.js'
import { cardUrl, userToken } from './identity.js'
import { appOfBot, boundChat, cardBody, enqueue } from './mirror.js'

type Link = typeof feishuMessageLinks.$inferSelect
type MessageRow = typeof messages.$inferSelect

const zt = translator('zh')
const withUrl = (text: string, url: string | null) => (url ? `${text} ${url}` : text)

/** Feishu takes images up to 10 MB in these formats; anything else goes as a file of at most 30 MB. */
const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const FILE_MAX_BYTES = 30 * 1024 * 1024
const IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/tiff',
  'image/bmp',
  'image/x-icon',
]
const FILE_TYPES: Record<string, FeishuFileType> = {
  pdf: 'pdf',
  doc: 'doc',
  docx: 'doc',
  xls: 'xls',
  xlsx: 'xls',
  ppt: 'ppt',
  pptx: 'ppt',
}

const textBody = (text: string): FeishuBody => ({ msgType: 'text', content: JSON.stringify({ text }) })

async function appById(ctx: Ctx, appId: string) {
  const [row] = await ctx.db.select().from(feishuApps).where(eq(feishuApps.appId, appId))
  return row
}

/** A DM's binding is a user's single chat with a bot app: the app the chat's messages came in through. */
async function singleChatApp(ctx: Ctx, chatId: string) {
  const [link] = await ctx.db
    .select({ appId: feishuMessageLinks.appId })
    .from(feishuMessageLinks)
    .where(and(eq(feishuMessageLinks.chatId, chatId), eq(feishuMessageLinks.direction, 'in')))
    .limit(1)
  return link && appById(ctx, link.appId)
}

/** The body with each @ of a member linked to Feishu as a real Feishu @ (by union id, valid for any app). */
async function withFeishuAts(ctx: Ctx, body: string, userIds: string[]) {
  if (!userIds.length) return body
  const linked = await ctx.db
    .select({ name: users.name, unionId: feishuIdentities.unionId })
    .from(feishuIdentities)
    .innerJoin(users, eq(users.id, feishuIdentities.userId))
    .where(inArray(feishuIdentities.userId, userIds))
  // Longest first, so 「@王磊磊」 is not taken for 「@王磊」.
  return linked
    .sort((a, b) => b.name.length - a.name.length)
    .reduce((text, u) => text.split(`@${u.name}`).join(`<at user_id="${u.unionId}">${u.name}</at>`), body)
}

/** The message's attachment rows, in the order it lists them. */
async function filesOf(ctx: Ctx, meta: MessageMeta) {
  const ids = (meta.attachments ?? []).map((a) => a.id)
  if (!ids.length) return []
  const rows = await ctx.db.select().from(attachments).where(inArray(attachments.id, ids))
  return ids.flatMap((id) => rows.filter((r) => r.id === id))
}

/** A 共工 attachment as a Feishu message; one over Feishu's limits is named with a link to the 共工 message. */
async function attachmentBody(ctx: Ctx, app: FeishuCreds, a: AttachmentRow, url: string | null) {
  const image = IMAGE_MIMES.includes(a.mime) && a.size <= IMAGE_MAX_BYTES
  if (!image && a.size > FILE_MAX_BYTES)
    return textBody(
      withUrl(
        zt('{name}（{mb} MB，超过飞书上限，请在共工查看）', {
          name: a.name,
          mb: Math.ceil(a.size / 1024 / 1024),
        }),
        url,
      ),
    )
  const data = Buffer.concat((await (await openStored(a)).toArray()) as Buffer[])
  if (image)
    return {
      msgType: 'image',
      content: JSON.stringify({ image_key: await ctx.feishu.api.uploadImage(app, data) }),
    } satisfies FeishuBody
  const type = FILE_TYPES[a.name.split('.').pop()?.toLowerCase() ?? ''] ?? 'stream'
  const key = await ctx.feishu.api.uploadFile(app, a.name, type, data)
  return { msgType: 'file', content: JSON.stringify({ file_key: key }) } satisfies FeishuBody
}

/**
 * Resolves a file message body, falling back to `getProxy()` in bound groups or a link text message when the
 * bot app has not enabled `im:resource` yet.
 */
async function resolveAttachment(
  ctx: Ctx,
  from: { appId: string; creds: FeishuCreds },
  file: AttachmentRow,
  url: string | null,
  getProxy: () => Promise<{ appId: string; creds: FeishuCreds } | null>,
): Promise<{ sender: { appId: string; creds: FeishuCreds }; body: FeishuBody; allowAsUser: boolean }> {
  try {
    return { sender: from, body: await attachmentBody(ctx, from.creds, file, url), allowAsUser: true }
  } catch (err) {
    if (!isFeishuNoScope(err)) throw err
    const proxy = await getProxy()
    if (proxy) {
      try {
        return { sender: proxy, body: await attachmentBody(ctx, proxy.creds, file, url), allowAsUser: true }
      } catch (proxyErr) {
        if (!isFeishuNoScope(proxyErr)) throw proxyErr
      }
    }
    return {
      sender: from,
      body: textBody(
        withUrl(
          zt('{name}（未开通飞书传文件权限，请在应用管理中点「更新权限」或在共工查看）', { name: file.name }),
          url,
        ),
      ),
      allowAsUser: false,
    }
  }
}

/**
 * Sends the files after the text, as the user of `as` when Feishu lets them, else as the app. A file Feishu refuses
 * is logged and skipped, so one bad file does not hold back the rest.
 */
async function sendFiles(
  ctx: Ctx,
  from: { appId: string; creds: FeishuCreds },
  chatId: string,
  files: AttachmentRow[],
  o: {
    groupId: string
    messageId: string
    url: string | null
    replyTo?: string
    replyInThread?: boolean
    /** Sends as this user first. */
    as?: { userId: string; token: string } | null
    /** The first file stands for the message (it had no text): a run card replies to it. */
    first?: boolean
  },
) {
  let first = o.first ?? false
  let cachedProxy: { appId: string; creds: FeishuCreds } | null | undefined
  const getProxy = async () => {
    if (cachedProxy === undefined) {
      const row = await groupProxyApp(ctx, o.groupId, from.appId)
      cachedProxy = row ? { appId: row.appId, creds: credsOf(row) } : null
    }
    return cachedProxy
  }
  for (const file of files) {
    try {
      const { sender, body, allowAsUser } = await resolveAttachment(ctx, from, file, o.url, getProxy)
      const asUser =
        allowAsUser &&
        o.as &&
        (await ctx.feishu.api
          .send(sender.creds, chatId, body, {
            userToken: o.as.token,
            replyTo: o.replyTo,
            replyInThread: o.replyInThread,
          })
          .catch((err) => {
            if (!(err instanceof FeishuError)) throw err
            return null
          }))
      const sent =
        asUser ||
        (await ctx.feishu.api.send(sender.creds, chatId, body, {
          replyTo: o.replyTo,
          replyInThread: o.replyInThread,
        }))
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId,
        appId: sender.appId,
        direction: 'out',
        kind: first ? 'message' : 'attachment',
        messageId: o.messageId,
        ...(asUser && o.as && { refId: o.as.userId }),
      })
      first = false
    } catch (err) {
      if (!(err instanceof FeishuError)) throw err
      console.error('feishu attachment:', file.name, `${err.code} ${err.message}`)
    }
  }
}

async function runCardFeishuId(ctx: Ctx, chatId: string, runId: string) {
  const [card] = await ctx.db
    .select({ id: feishuMessageLinks.feishuMessageId })
    .from(feishuMessageLinks)
    .where(
      and(
        eq(feishuMessageLinks.runId, runId),
        eq(feishuMessageLinks.chatId, chatId),
        eq(feishuMessageLinks.kind, 'run_card'),
      ),
    )
    .limit(1)
  return card?.id
}

/**
 * Resolves the Feishu message id to hang a 共工 thread reply under. Roots that never went to Feishu (e.g.
 * `thread_create`, plain messages without @, or pre-bind messages) are lazily mirrored once as a top-level anchor so
 * every reply and bot run card stays inside one Feishu topic instead of spawning a new topic per turn.
 */
async function threadRootFeishuId(
  ctx: Ctx,
  chatId: string,
  mainFrom: FeishuAppRow,
  dm: boolean,
  rootId: string,
): Promise<string | undefined> {
  const [direct] = await ctx.db
    .select({ id: feishuMessageLinks.feishuMessageId })
    .from(feishuMessageLinks)
    .where(
      and(
        eq(feishuMessageLinks.messageId, rootId),
        eq(feishuMessageLinks.chatId, chatId),
        eq(feishuMessageLinks.kind, 'message'),
      ),
    )
    .limit(1)
  if (direct) return direct.id

  const [root] = await ctx.db.select().from(messages).where(eq(messages.id, rootId))
  if (!root) return undefined
  if (root.runId) {
    const cardId = await runCardFeishuId(ctx, chatId, root.runId)
    if (cardId) return cardId
  }
  if (dm) return undefined

  const rootMeta = root.meta as MessageMeta
  const text =
    root.recalledAt !== null
      ? (rootMeta.threadTitle ?? zt('（原消息已撤回）'))
      : root.body.trim() ||
        rootMeta.threadTitle ||
        (rootMeta.attachments ?? []).map((a) => a.name).join('、') ||
        zt('话题')
  const mainCreds = credsOf(mainFrom)

  try {
    if (root.kind === 'bot' && root.authorBotId) {
      const [[bot], botFrom] = await Promise.all([
        ctx.db.select({ name: bots.name }).from(bots).where(eq(bots.id, root.authorBotId)),
        appOfBot(ctx, root.authorBotId),
      ])
      const own = botFrom && botFrom.botId === root.authorBotId ? botFrom : null
      const asBot =
        own &&
        (await ctx.feishu.api.send(credsOf(own), chatId, textBody(text)).catch((err) => {
          if (!(err instanceof FeishuError)) throw err
          return null
        }))
      const sent =
        asBot ||
        (await ctx.feishu.api.send(mainCreds, chatId, textBody(bot?.name ? `${bot.name}：${text}` : text)))
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId,
        appId: asBot && own ? own.appId : mainFrom.appId,
        direction: 'out',
        kind: 'message',
        messageId: root.id,
      })
      return sent.messageId
    }

    const [author] = root.authorUserId
      ? await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, root.authorUserId))
      : []
    const displayName = rootMeta.webhook?.name ?? author?.name ?? rootMeta.feishu?.name ?? ''
    const token = root.authorUserId && !rootMeta.webhook ? await userToken(ctx, root.authorUserId) : null
    const asUser =
      token &&
      (await ctx.feishu.api.send(mainCreds, chatId, textBody(text), { userToken: token }).catch((err) => {
        if (!(err instanceof FeishuError)) throw err
        return null
      }))
    const sent =
      asUser ||
      (await ctx.feishu.api.send(mainCreds, chatId, textBody(displayName ? `${displayName}：${text}` : text)))
    await ctx.db.insert(feishuMessageLinks).values({
      feishuMessageId: sent.messageId,
      chatId,
      appId: mainFrom.appId,
      direction: 'out',
      kind: 'message',
      messageId: root.id,
      ...(asUser && root.authorUserId && { refId: root.authorUserId }),
    })
    return sent.messageId
  } catch (err) {
    if (!(err instanceof FeishuError)) throw err
    console.error('feishu thread root:', `${err.code} ${err.message}`)
    return undefined
  }
}

/**
 * A web message that @-s bots or members goes to the bound chat through the main app: as its author when they authorized
 * Feishu, otherwise as 「名字：…」; its attachments follow as images and files. A DM's single chat only has the bot app
 * in it, which sends as 「名字：…」.
 */
export async function mirrorUserMessage(
  ctx: Ctx,
  message: MessageRow,
  author: { id: string; name: string },
  opts?: { replyToRunId?: string | null },
) {
  const chat = await boundChat(ctx.db, message.groupId)
  if (!chat?.syncOutbound) return
  enqueue(ctx, message.groupId, async () => {
    const [group] = await ctx.db
      .select({ kind: groups.kind })
      .from(groups)
      .where(eq(groups.id, message.groupId))
    const dm = group?.kind === 'dm'
    const from = dm ? await singleChatApp(ctx, chat.chatId) : await mainApp(ctx)
    if (!from) return
    const app = credsOf(from)
    const meta = message.meta as MessageMeta
    // Webhook messages go through the app under the webhook's name instead of impersonating the owner in Feishu.
    const token = dm || meta.webhook ? null : await userToken(ctx, author.id)
    const displayName = meta.webhook?.name ?? author.name
    const files = await filesOf(ctx, meta)
    const body = await withFeishuAts(
      ctx,
      meta.mentionsAll ? message.body.split('@所有人').join('<at user_id="all">所有人</at>') : message.body,
      meta.userMentions ?? [],
    )
    const replyTo = message.threadRootId
      ? await threadRootFeishuId(ctx, chat.chatId, from, dm, message.threadRootId)
      : opts?.replyToRunId
        ? await runCardFeishuId(ctx, chat.chatId, opts.replyToRunId)
        : undefined
    // Only a reply in a 共工 topic (or an actions answer on a run card) joins a Feishu topic.
    const thread = { replyTo, replyInThread: !!replyTo }
    let sent: { messageId: string } | null = null
    if (token && body.trim())
      sent = await ctx.feishu.api
        .send(app, chat.chatId, textBody(body), { userToken: token, ...thread })
        .catch((err) => {
          if (!(err instanceof FeishuError)) throw err
          return null
        })
    const byUser = !!sent
    // Without text, a proxied message still needs the author's name in front of its files.
    const proxied = body.trim() || files.map((f) => f.name).join('、')
    if (!sent && meta.webhook && meta.webhookCard)
      sent = await ctx.feishu.api
        .send(
          app,
          chat.chatId,
          cardBody(webhookNotificationCard({ title: displayName, body: proxied, ...meta.webhookCard })),
          thread,
        )
        .catch((err) => {
          if (!(err instanceof FeishuError)) throw err
          return null
        })
    if (!sent && (body.trim() || !token))
      sent = await ctx.feishu.api.send(app, chat.chatId, textBody(`${displayName}：${proxied}`), thread)
    if (sent)
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId: chat.chatId,
        appId: from.appId,
        direction: 'out',
        kind: 'message',
        messageId: message.id,
        ...(byUser && { refId: author.id }),
      })
    const link = await cardUrl(ctx)
    await sendFiles(ctx, { appId: from.appId, creds: app }, chat.chatId, files, {
      groupId: message.groupId,
      messageId: message.id,
      url: link?.(`/g/${message.groupId}?msg=${message.id}`) ?? null,
      ...thread,
      as: token ? { userId: author.id, token } : null,
      first: !sent,
    })
  })
}

/**
 * Files a bot sends during a run (send_attachments) follow its run card: they go to the chat its trigger is in, through
 * the bot's app, replying to the trigger.
 */
export async function mirrorBotAttachments(ctx: Ctx, message: MessageRow) {
  if (!message.runId) return
  const [row] = await ctx.db
    .select({ trigger: feishuMessageLinks, botId: runs.botId, bot: bots.name })
    .from(runs)
    .innerJoin(bots, eq(bots.id, runs.botId))
    .innerJoin(
      feishuMessageLinks,
      and(eq(feishuMessageLinks.messageId, runs.triggerMessageId), eq(feishuMessageLinks.kind, 'message')),
    )
    .where(eq(runs.id, message.runId))
    .limit(1)
  if (!row) return
  const { trigger } = row
  enqueue(ctx, message.groupId, async () => {
    const from = await appOfBot(ctx, row.botId)
    if (!from) return
    const app = credsOf(from)
    const files = await filesOf(ctx, message.meta as MessageMeta)
    const opts = { replyTo: trigger.feishuMessageId, replyInThread: true }
    if (message.body.trim()) {
      const text = from.botId === row.botId ? message.body : `${row.bot}：${message.body}`
      const sent = await ctx.feishu.api.send(app, trigger.chatId, textBody(text), opts)
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId: trigger.chatId,
        appId: from.appId,
        direction: 'out',
        kind: 'attachment',
        messageId: message.id,
      })
    }
    const link = await cardUrl(ctx)
    await sendFiles(ctx, { appId: from.appId, creds: app }, trigger.chatId, files, {
      groupId: message.groupId,
      messageId: message.id,
      url: link?.(`/g/${message.groupId}?msg=${message.id}`) ?? null,
      ...opts,
    })
  })
}

/** Out links sent as a user keep that user in `refId`: their token is needed to recall or edit it. */
async function asSender(ctx: Ctx, link: Link) {
  const from = await appById(ctx, link.appId)
  if (!from) return null
  const token = link.refId ? await userToken(ctx, link.refId) : undefined
  return { app: credsOf(from), token: token ?? undefined }
}

/** 共工 recall of a mirrored message recalls its Feishu copies, text and files (an inbound one is the Feishu user's own). */
export async function mirrorRecall(ctx: Ctx, messageId: string, groupId: string) {
  const links = await ctx.db
    .select()
    .from(feishuMessageLinks)
    .where(
      and(
        eq(feishuMessageLinks.messageId, messageId),
        eq(feishuMessageLinks.direction, 'out'),
        inArray(feishuMessageLinks.kind, ['message', 'attachment']),
      ),
    )
  if (!links.length) return
  enqueue(ctx, groupId, async () => {
    for (const link of links) {
      const sender = await asSender(ctx, link)
      if (sender) await ctx.feishu.api.recall(sender.app, link.feishuMessageId, sender.token)
    }
  })
}

/** 共工 edit of a mirrored message edits its Feishu copy. */
export async function mirrorEdit(
  ctx: Ctx,
  message: { id: string; groupId: string; body: string; userMentions?: string[] },
  authorName: string,
) {
  const [link] = await ctx.db
    .select()
    .from(feishuMessageLinks)
    .where(
      and(
        eq(feishuMessageLinks.messageId, message.id),
        eq(feishuMessageLinks.direction, 'out'),
        eq(feishuMessageLinks.kind, 'message'),
      ),
    )
  if (!link) return
  enqueue(ctx, message.groupId, async () => {
    const sender = await asSender(ctx, link)
    if (!sender) return
    const body = await withFeishuAts(ctx, message.body, message.userMentions ?? [])
    const text = link.refId ? body : `${authorName}：${body}`
    await ctx.feishu.api.edit(sender.app, link.feishuMessageId, textBody(text), sender.token)
  })
}
