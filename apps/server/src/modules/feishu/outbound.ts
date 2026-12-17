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
const POST_MAX_BYTES = 30 * 1024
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

type PostElement =
  | { tag: 'text'; text: string }
  | { tag: 'at'; user_id: string; user_name?: string }
  | { tag: 'img'; image_key: string }

const FEISHU_AT = /<at user_id="([^"]+)">([^<]*)<\/at>/g

const textBody = (text: string): FeishuBody => ({ msgType: 'text', content: JSON.stringify({ text }) })
const imageBody = (image_key: string): FeishuBody => ({
  msgType: 'image',
  content: JSON.stringify({ image_key }),
})
const isInlineImage = (a: AttachmentRow) => IMAGE_MIMES.includes(a.mime) && a.size <= IMAGE_MAX_BYTES

function postLine(line: string): PostElement[] {
  if (!line.trim()) return []
  const out: PostElement[] = []
  let last = 0
  for (const m of line.matchAll(FEISHU_AT)) {
    const idx = m.index
    const [, userId, userName] = m
    if (idx > last) out.push({ tag: 'text', text: line.slice(last, idx) })
    if (userId) out.push({ tag: 'at', user_id: userId, ...(userName && { user_name: userName }) })
    last = idx + m[0].length
  }
  if (last < line.length) out.push({ tag: 'text', text: line.slice(last) })
  return out
}

/** Combined Feishu rich-text (`post`) body with inline images; null when empty or over Feishu's 30 KB limit. */
function postBody(text: string, imageKeys: string[]): FeishuBody | null {
  const content: PostElement[][] = [
    ...text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(postLine)
      .filter((l) => l.length > 0),
    ...imageKeys.map((image_key): PostElement[] => [{ tag: 'img', image_key }]),
  ]
  if (!content.length) return null
  const json = JSON.stringify({ zh_cn: { title: '', content } })
  if (Buffer.byteLength(json) > POST_MAX_BYTES) return null
  return { msgType: 'post', content: json }
}

function parseImageKeys(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Picks a standalone `image`, a combined `post`, or a plain `text` fallback when `post` exceeds 30 KB. */
function composeBody(text: string, fallbackText: string, imageKeys: string[]) {
  const [singleKey] = imageKeys
  if (imageKeys.length > 0) {
    if (!text.trim() && imageKeys.length === 1 && singleKey) {
      return {
        body: imageBody(singleKey) as FeishuBody | null,
        postKeys: [] as string[],
        usedInline: true,
      }
    }
    const post = postBody(text, imageKeys)
    if (post) return { body: post, postKeys: imageKeys, usedInline: true }
  }
  return {
    body: fallbackText.trim() ? textBody(fallbackText) : null,
    postKeys: [] as string[],
    usedInline: false,
  }
}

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

async function formatMentions(
  ctx: Ctx,
  body: string,
  meta?: Pick<MessageMeta, 'mentionsAll' | 'userMentions'>,
) {
  const text = meta?.mentionsAll ? body.split('@所有人').join('<at user_id="all">所有人</at>') : body
  return withFeishuAts(ctx, text, meta?.userMentions ?? [])
}

/** The message's attachment rows, in the order it lists them. */
async function filesOf(ctx: Ctx, meta: MessageMeta) {
  const ids = (meta.attachments ?? []).map((a) => a.id)
  if (!ids.length) return []
  const rows = await ctx.db.select().from(attachments).where(inArray(attachments.id, ids))
  return ids.flatMap((id) => rows.filter((r) => r.id === id))
}

/**
 * Pre-uploads inline-eligible images so they can share one `post` message with the text. Stops attempting direct
 * image uploads if the app lacks `im:resource`, leaving those and any non-image files in `restFiles` for `sendFiles`
 * to proxy or turn into link notices.
 */
async function uploadInlineImages(ctx: Ctx, app: FeishuCreds, files: AttachmentRow[]) {
  const imageKeys: string[] = []
  const preUploaded = new Map<string, string>()
  const restFiles: AttachmentRow[] = []
  const allFiles: AttachmentRow[] = []
  let noScope = false
  for (const file of files) {
    if (!isInlineImage(file) || noScope) {
      restFiles.push(file)
      allFiles.push(file)
      continue
    }
    try {
      const data = Buffer.concat((await (await openStored(file)).toArray()) as Buffer[])
      const key = await ctx.feishu.api.uploadImage(app, data)
      imageKeys.push(key)
      preUploaded.set(file.id, key)
      allFiles.push(file)
    } catch (err) {
      if (isFeishuNoScope(err)) {
        noScope = true
        restFiles.push(file)
        allFiles.push(file)
      } else if (err instanceof FeishuError) {
        console.error('feishu attachment:', file.name, `${err.code} ${err.message}`)
      } else {
        throw err
      }
    }
  }
  return { imageKeys, preUploaded, restFiles, allFiles }
}

/** A 共工 attachment as a Feishu message; one over Feishu's limits is named with a link to the 共工 message. */
async function attachmentBody(ctx: Ctx, app: FeishuCreds, a: AttachmentRow, url: string | null) {
  const image = isInlineImage(a)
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
  if (image) return imageBody(await ctx.feishu.api.uploadImage(app, data))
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
  preUploaded?: ReadonlyMap<string, string>,
): Promise<{ sender: { appId: string; creds: FeishuCreds }; body: FeishuBody; allowAsUser: boolean }> {
  const cachedKey = preUploaded?.get(file.id)
  if (cachedKey) return { sender: from, body: imageBody(cachedKey), allowAsUser: true }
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
    preUploaded?: ReadonlyMap<string, string>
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
      const { sender, body, allowAsUser } = await resolveAttachment(
        ctx,
        from,
        file,
        o.url,
        getProxy,
        o.preUploaded,
      )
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
  const files = root.recalledAt === null ? await filesOf(ctx, rootMeta) : []
  const rawBody =
    root.recalledAt !== null
      ? (rootMeta.threadTitle ?? zt('（原消息已撤回）'))
      : await formatMentions(ctx, root.body, rootMeta)
  const baseText = rawBody.trim() || (root.recalledAt === null ? (rootMeta.threadTitle ?? '') : rawBody)
  const fallbackName = baseText || (rootMeta.attachments ?? []).map((a) => a.name).join('、') || zt('话题')
  const mainCreds = credsOf(mainFrom)

  try {
    if (root.kind === 'bot' && root.authorBotId) {
      const [[bot], botFrom] = await Promise.all([
        ctx.db.select({ name: bots.name }).from(bots).where(eq(bots.id, root.authorBotId)),
        appOfBot(ctx, root.authorBotId),
      ])
      const own = botFrom && botFrom.botId === root.authorBotId ? botFrom : null
      let asBot: { messageId: string } | null = null
      let postKeys: string[] = []
      if (own) {
        const ownUp = files.length ? await uploadInlineImages(ctx, credsOf(own), files) : null
        const ownComposed = composeBody(baseText, fallbackName, ownUp?.imageKeys ?? [])
        postKeys = ownComposed.postKeys
        if (ownComposed.body) {
          asBot = await ctx.feishu.api.send(credsOf(own), chatId, ownComposed.body).catch((err) => {
            if (!(err instanceof FeishuError)) throw err
            return null
          })
        }
      }
      let sent = asBot
      if (!sent) {
        const mainUp = files.length ? await uploadInlineImages(ctx, mainCreds, files) : null
        const prefix = bot?.name ? `${bot.name}：` : ''
        const mainText = baseText ? `${prefix}${baseText}` : prefix
        const mainFallback = `${prefix}${fallbackName}`
        const mainComposed = composeBody(mainText, mainFallback, mainUp?.imageKeys ?? [])
        postKeys = mainComposed.postKeys
        sent = await ctx.feishu.api.send(mainCreds, chatId, mainComposed.body ?? textBody(mainFallback))
      }
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId,
        appId: asBot && own ? own.appId : mainFrom.appId,
        direction: 'out',
        kind: 'message',
        messageId: root.id,
        ...(postKeys.length && { feishuRef: JSON.stringify(postKeys) }),
      })
      return sent.messageId
    }

    const [author] = root.authorUserId
      ? await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, root.authorUserId))
      : []
    const displayName = rootMeta.webhook?.name ?? author?.name ?? rootMeta.feishu?.name ?? ''
    const token = root.authorUserId && !rootMeta.webhook ? await userToken(ctx, root.authorUserId) : null
    const up = files.length ? await uploadInlineImages(ctx, mainCreds, files) : null
    const imageKeys = up?.imageKeys ?? []
    const userComposed = composeBody(baseText, fallbackName, imageKeys)
    const asUser =
      token && userComposed.body
        ? await ctx.feishu.api
            .send(mainCreds, chatId, userComposed.body, { userToken: token })
            .catch((err) => {
              if (!(err instanceof FeishuError)) throw err
              return null
            })
        : null
    let sent = asUser
    let postKeys = userComposed.postKeys
    if (!sent) {
      const prefix = displayName ? `${displayName}：` : ''
      const appText = baseText ? `${prefix}${baseText}` : prefix
      const appFallback = `${prefix}${fallbackName}`
      const appComposed = composeBody(appText, appFallback, imageKeys)
      postKeys = appComposed.postKeys
      sent = await ctx.feishu.api.send(mainCreds, chatId, appComposed.body ?? textBody(appFallback))
    }
    await ctx.db.insert(feishuMessageLinks).values({
      feishuMessageId: sent.messageId,
      chatId,
      appId: mainFrom.appId,
      direction: 'out',
      kind: 'message',
      messageId: root.id,
      ...(asUser && root.authorUserId && { refId: root.authorUserId }),
      ...(postKeys.length && { feishuRef: JSON.stringify(postKeys) }),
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
 * Feishu, otherwise as 「名字：…」; inline images share one `post` message with the text while other files follow. A
 * DM's single chat only has the bot app in it, which sends as 「名字：…」.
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
    const body = await formatMentions(ctx, message.body, meta)
    const replyTo = message.threadRootId
      ? await threadRootFeishuId(ctx, chat.chatId, from, dm, message.threadRootId)
      : opts?.replyToRunId
        ? await runCardFeishuId(ctx, chat.chatId, opts.replyToRunId)
        : undefined
    // Only a reply in a 共工 topic (or an actions answer on a run card) joins a Feishu topic.
    const thread = { replyTo, replyInThread: !!replyTo }
    let sent: { messageId: string } | null = null
    let byUser = false
    let postKeys: string[] = []
    if (meta.webhook && meta.webhookCard) {
      const proxied = body.trim() || files.map((f) => f.name).join('、')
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
    }
    const { imageKeys, preUploaded, restFiles, allFiles } = sent
      ? { imageKeys: [], preUploaded: new Map<string, string>(), restFiles: files, allFiles: files }
      : await uploadInlineImages(ctx, app, files)
    let pendingFiles = sent ? files : allFiles
    if (!sent && token) {
      const userComposed = composeBody(body, body.trim() ? body : '', imageKeys)
      if (userComposed.body) {
        sent = await ctx.feishu.api
          .send(app, chat.chatId, userComposed.body, { userToken: token, ...thread })
          .catch((err) => {
            if (!(err instanceof FeishuError)) throw err
            return null
          })
        if (sent) {
          byUser = true
          postKeys = userComposed.postKeys
          pendingFiles = userComposed.usedInline ? restFiles : allFiles
        }
      }
    }
    if (!sent) {
      const appText = body.trim() ? `${displayName}：${body}` : `${displayName}：`
      // Without text, a proxied message still needs the author's name in front of its files.
      const proxied = body.trim() || allFiles.map((f) => f.name).join('、')
      const fallbackText = body.trim() || (!token && allFiles.length > 0) ? `${displayName}：${proxied}` : ''
      const appComposed = composeBody(appText, fallbackText, imageKeys)
      if (appComposed.body) {
        sent = await ctx.feishu.api.send(app, chat.chatId, appComposed.body, thread)
        postKeys = appComposed.postKeys
        pendingFiles = appComposed.usedInline ? restFiles : allFiles
      }
    }
    if (sent)
      await ctx.db.insert(feishuMessageLinks).values({
        feishuMessageId: sent.messageId,
        chatId: chat.chatId,
        appId: from.appId,
        direction: 'out',
        kind: 'message',
        messageId: message.id,
        ...(byUser && { refId: author.id }),
        ...(postKeys.length && { feishuRef: JSON.stringify(postKeys) }),
      })
    const link = await cardUrl(ctx)
    await sendFiles(ctx, { appId: from.appId, creds: app }, chat.chatId, pendingFiles, {
      groupId: message.groupId,
      messageId: message.id,
      url: link?.(`/g/${message.groupId}?msg=${message.id}`) ?? null,
      ...thread,
      as: token ? { userId: author.id, token } : null,
      first: !sent,
      preUploaded,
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
    const { imageKeys, preUploaded, restFiles, allFiles } = await uploadInlineImages(ctx, app, files)
    const hasText = message.body.trim().length > 0
    const prefix = from.botId === row.botId ? '' : `${row.bot}：`
    const text = hasText ? `${prefix}${message.body}` : prefix
    const fallbackText = hasText ? `${prefix}${message.body}` : ''
    const composed = composeBody(text, fallbackText, imageKeys)
    if (composed.body) {
      const sent = await ctx.feishu.api.send(app, trigger.chatId, composed.body, opts)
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
    await sendFiles(
      ctx,
      { appId: from.appId, creds: app },
      trigger.chatId,
      composed.usedInline ? restFiles : allFiles,
      {
        groupId: message.groupId,
        messageId: message.id,
        url: link?.(`/g/${message.groupId}?msg=${message.id}`) ?? null,
        ...opts,
        preUploaded,
      },
    )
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
  const [row] = await ctx.db
    .select({ link: feishuMessageLinks, meta: messages.meta })
    .from(feishuMessageLinks)
    .innerJoin(messages, eq(messages.id, feishuMessageLinks.messageId))
    .where(
      and(
        eq(feishuMessageLinks.messageId, message.id),
        eq(feishuMessageLinks.direction, 'out'),
        eq(feishuMessageLinks.kind, 'message'),
      ),
    )
  if (!row) return
  const { link, meta } = row
  enqueue(ctx, message.groupId, async () => {
    const sender = await asSender(ctx, link)
    if (!sender) return
    const body = await formatMentions(ctx, message.body, {
      mentionsAll: (meta as MessageMeta).mentionsAll,
      userMentions: message.userMentions,
    })
    const imageKeys = parseImageKeys(link.feishuRef)
    const text = link.refId ? body : `${authorName}：${body}`
    const next = imageKeys.length ? (postBody(text, imageKeys) ?? textBody(text)) : textBody(text)
    await ctx.feishu.api.edit(sender.app, link.feishuMessageId, next, sender.token)
  })
}
