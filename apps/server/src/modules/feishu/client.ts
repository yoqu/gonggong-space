import type { Readable } from 'node:stream'
import * as lark from '@larksuiteoapi/node-sdk'

/** An app's credentials (secret already unsealed). */
export interface FeishuCreds {
  appId: string
  appSecret: string
}

/** A message body as the Feishu IM API takes it: `content` is the JSON string for `msgType`. */
export interface FeishuBody {
  msgType: 'text' | 'post' | 'interactive' | 'image' | 'file'
  content: string
}

/** Upload types of im/v1/files that a file message can carry. */
export type FeishuFileType = 'pdf' | 'doc' | 'xls' | 'ppt' | 'stream'

/** Asked at authorization; each must also be enabled on the main app. offline_access is what yields a refresh_token. */
export const USER_SCOPES = [
  'offline_access',
  'contact:user.email:readonly',
  'contact:user.employee_id:readonly',
  'im:message',
  'im:message.send_as_user',
  'im:message.group_msg:get_as_user',
]

/** Tenant scopes of the main app: proxy sends, its chats, adding bot apps to a chat, setting its own dev config. */
export const MAIN_TENANT_SCOPES = [
  'im:message:send_as_bot',
  'im:chat:readonly',
  'im:chat.members:write_only',
  'im:chat:create',
  'im:chat.tabs:write_only',
  'im:resource',
  'im:message.reactions:write_only',
  'cardkit:card:write',
  'application:application:patch',
]

/** Approval-free Level-1 tenant scopes of a bot app; avoids L2 review so 1.0.0 auto-publishes for the creator. */
export const BOT_TENANT_SCOPES = [
  'im:message.group_at_msg:readonly',
  'im:message.p2p_msg:readonly',
  'im:message:send_as_bot',
  'im:message:readonly',
  'im:chat:readonly',
  'im:message.reactions:write_only',
  'cardkit:card:write',
]
/** Optional Level-2 scope for direct bot image/file upload (e.g. single-chat attachments); added on demand. */
export const BOT_MEDIA_SCOPES = ['im:resource']
export const BOT_EVENTS = ['im.message.receive_v1', 'im.message.recalled_v1']
/**
 * The main app gets the user messages of the chats it is in (同步全部飞书消息), follows who joins and leaves them (a
 * bound chat's members mirror the group), and being added to a chat (it offers to create the matching group).
 */
export const MAIN_EVENTS = [
  'im.message.receive_v1',
  'im.message.recalled_v1',
  'im.chat.member.user.added_v1',
  'im.chat.member.user.deleted_v1',
  'im.chat.member.user.withdrawn_v1',
  'im.chat.member.bot.added_v1',
]
/** Both apps send cards with buttons: the main app sends them for bots without their own app. */
export const CARD_CALLBACKS = ['card.action.trigger']

/** What 扫码创建 pre-fills on Feishu's confirm page; `appId` updates that app instead of letting the admin choose. */
export interface FeishuRegistration {
  name: string
  desc: string
  scopes: { tenant: string[]; user: string[] }
  events: string[]
  callbacks: string[]
  appId?: string
  signal: AbortSignal
  onUrl: (url: string, expireIn: number) => void
}

/** 扫码创建 did not finish: `reason` is the device flow's code ('access_denied', 'expired_token', 'abort', …). */
export class FeishuRegisterError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message)
  }
}

/** Sensitive dev config that cannot travel on the QR (set with the app's own tenant token). */
export interface FeishuDevConfig {
  /** Events and callbacks over the long connection. */
  websocket?: { events: string[]; callbacks: string[] }
  /** OAuth redirect URLs to add; also allows refreshing user tokens. */
  redirectUrls?: string[]
}

export interface FeishuTokens {
  accessToken: string
  refreshToken: string | null
  expiresAt: Date
  refreshExpiresAt: Date | null
}

export interface FeishuUser {
  unionId: string
  openId: string
  /** Tenant-wide id; null without the field scope. */
  userId: string | null
  name: string
  email: string | null
  avatar: string | null
}

export interface FeishuChat {
  chatId: string
  name: string
  avatar: string | null
  /** Union id of the chat's owner; absent when a bot owns it or Feishu does not say. */
  ownerUnionId?: string
}

/** A chat tab; `url` is set for url tabs only. */
export interface FeishuTab {
  tabId: string
  name: string
  url: string | null
}

export interface FeishuHistoryItem {
  messageId: string
  msgType: string
  /** Raw JSON content as Feishu returns it. */
  content: string
  /** open_id (user) or app id (bot) of the sender. */
  senderId: string
  senderType: 'user' | 'app'
  createdAt: Date
  /** The root message id, when this message belongs to a topic. */
  rootId?: string
  /** Feishu topic id (`omt_...`) used with `container_id_type=thread`. */
  threadId?: string
}

/** Failure reported by Feishu (`code` is Feishu's error code, 0 when the request itself failed). */
export class FeishuError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

/** The Feishu open API surface 共工 uses; the server swaps in a fake in tests. Every call throws FeishuError. */
export interface FeishuApi {
  /** Fetches a tenant token: proves the App ID / Secret pair. */
  verify(app: FeishuCreds): Promise<void>
  /** Zero-scope probe (`bot/v3/info`) checking whether a bot app's version is active in the tenant. */
  verifyBot(app: FeishuCreds): Promise<void>
  /**
   * Sends to a chat (or, with an open_id / union_id `receiveIdType`, to a user's DM with the app) as the app, or as the user
   * when `userToken` is given; `replyTo` quote-replies to that message (Feishu keeps it in the topic when that message is in one),
   * and with `replyInThread` opens a topic on it, falling back to a quote reply where Feishu refuses topics.
   */
  send(
    app: FeishuCreds,
    receiveId: string,
    body: FeishuBody,
    opts?: {
      replyTo?: string
      replyInThread?: boolean
      userToken?: string
      receiveIdType?: 'chat_id' | 'open_id' | 'union_id'
    },
  ): Promise<{ messageId: string }>
  /** Replaces the content of a card message the app sent. */
  updateCard(app: FeishuCreds, messageId: string, card: string): Promise<void>
  /** Edits a text / post message its sender (the app, or the user of `userToken`) sent. */
  edit(app: FeishuCreds, messageId: string, body: FeishuBody, userToken?: string): Promise<void>
  recall(app: FeishuCreds, messageId: string, userToken?: string): Promise<void>
  /** A file or image attached to a message the app can see. */
  download(app: FeishuCreds, messageId: string, fileKey: string, type: 'image' | 'file'): Promise<Buffer>
  /** Uploads an image for cards and messages; returns its image_key. */
  uploadImage(app: FeishuCreds, data: Buffer): Promise<string>
  /** Uploads a file for a file message; returns its file_key. */
  uploadFile(app: FeishuCreds, name: string, type: FeishuFileType, data: Buffer): Promise<string>
  /** Adds an emoji reaction (`emoji` is an emoji_type) as the app; returns its reaction_id. */
  addReaction(app: FeishuCreds, messageId: string, emoji: string): Promise<string>
  removeReaction(app: FeishuCreds, messageId: string, reactionId: string): Promise<void>
  /** Creates a CardKit card entity from card JSON 2.0; returns its card_id (sent as `{type:'card',data:{card_id}}`). */
  createCard(app: FeishuCreds, card: string): Promise<string>
  /** Replaces a card entity's whole JSON. `sequence` must grow strictly across all operations on one card. */
  updateCardEntity(app: FeishuCreds, cardId: string, card: string, sequence: number): Promise<void>
  /** Streams the full text of a markdown element (typewriter when the old text is its prefix). */
  streamText(
    app: FeishuCreds,
    cardId: string,
    elementId: string,
    text: string,
    sequence: number,
  ): Promise<void>
  /** Card entity settings, e.g. `{"config":{"streaming_mode":false}}`. */
  cardSettings(app: FeishuCreds, cardId: string, settings: string, sequence: number): Promise<void>
  /** The authorization page of the app's OAuth (web login). */
  authorizeUrl(appId: string, redirectUri: string, state: string): string
  exchangeCode(app: FeishuCreds, code: string, redirectUri: string): Promise<FeishuTokens>
  refresh(app: FeishuCreds, refreshToken: string): Promise<FeishuTokens>
  userInfo(app: FeishuCreds, userToken: string): Promise<FeishuUser>
  /** The app's bot name as Feishu users see it (bot/v3/info). */
  appName(app: FeishuCreds): Promise<string>
  /** Whether the app's bot is currently a member of `chatId` (strongly consistent, avoids listChats lag). */
  isInChat(app: FeishuCreds, chatId: string): Promise<boolean>
  /** Single-chat metadata when the app's bot is in `chatId`, else null. */
  getChat(app: FeishuCreds, chatId: string): Promise<FeishuChat | null>
  /** Chats the app's bot is in. */
  listChats(app: FeishuCreds): Promise<FeishuChat[]>
  /** Union ids of the chat's users (Feishu leaves bots out); the calling app must be in it. */
  chatMembers(app: FeishuCreds, chatId: string): Promise<string[]>
  /** Names of the chat's users by union id; the calling app must be in it. */
  chatMemberNames(app: FeishuCreds, chatId: string): Promise<Map<string, string>>
  /** Recent messages of a chat read as the user, oldest first, ending before `before` when given. */
  listMessages(
    app: FeishuCreds,
    chatId: string,
    userToken: string,
    opts: { before?: Date; limit: number; thread?: string },
  ): Promise<FeishuHistoryItem[]>
  /** Adds the bot of `botAppId` to the chat (the calling app must be in it). */
  addBot(app: FeishuCreds, chatId: string, botAppId: string): Promise<void>
  /**
   * Creates a chat owned by a user, with users (union ids, at most 50) in it; the calling app joins as an admin.
   * Returns its chat_id.
   */
  createChat(app: FeishuCreds, o: { name: string; ownerUnionId: string; unionIds: string[] }): Promise<string>
  /** Adds users (by union id) to the chat; the calling app must be in it. */
  addUsers(app: FeishuCreds, chatId: string, unionIds: string[]): Promise<void>
  /** The chat's tabs; the calling app must be in it. */
  listTabs(app: FeishuCreds, chatId: string): Promise<FeishuTab[]>
  /** Adds a url tab opening inside Feishu; the calling app must be in the chat. */
  addTab(app: FeishuCreds, chatId: string, tab: { name: string; url: string }): Promise<void>
  deleteTabs(app: FeishuCreds, chatId: string, tabIds: string[]): Promise<void>
  /** 扫码创建: resolves once the scanning admin confirmed; throws FeishuRegisterError otherwise. */
  register(reg: FeishuRegistration): Promise<FeishuCreds>
  /** Applies dev config the QR cannot carry; the app must already hold its long connection for `websocket`. */
  configure(app: FeishuCreds, config: FeishuDevConfig): Promise<void>
  /** Turns on the app's 网页应用 with `url` as its homepage and trusted domain, then submits a version for approval. */
  enableWebApp(app: FeishuCreds, url: string): Promise<void>
}

type Res<T> = { code?: number; msg?: string; data?: T }

/** Feishu error codes meaning the app lacks an API scope (not granted or version not published). */
const NO_SCOPE_CODES = new Set([99991672, 230027, 20027])

export const isFeishuNoScope = (err: unknown): err is FeishuError =>
  err instanceof FeishuError && NO_SCOPE_CODES.has(err.code)

/** Feishu error codes meaning the chat does not exist or the calling bot/user is not in it. */
const CHAT_NOT_ACCESSIBLE = new Set([232006, 232011])

function ok<T>(res: Res<T>): T {
  if (res.code) throw new FeishuError(res.code, res.msg ?? 'feishu error')
  return res.data as T
}

/** axios rejects 4xx/5xx; Feishu puts its code and message in the body. */
async function call<T>(p: Promise<Res<T>>): Promise<T> {
  try {
    return ok(await p)
  } catch (err) {
    if (err instanceof FeishuError) throw err
    const data = (err as { response?: { data?: { code?: number; msg?: string } } }).response?.data
    throw new FeishuError(data?.code ?? 0, data?.msg ?? (err as Error).message)
  }
}

const at = (seconds: number | undefined, now = Date.now()) =>
  seconds ? new Date(now + seconds * 1000) : null

function tokens(r: lark.AccessTokenResponse): FeishuTokens {
  return {
    accessToken: r.accessToken,
    refreshToken: r.refreshToken ?? null,
    expiresAt: at(r.expiresIn) ?? new Date(),
    refreshExpiresAt: at(r.refreshTokenExpiresIn),
  }
}

async function buffer(stream: Readable) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** Real implementation on `@larksuiteoapi/node-sdk`; one cached SDK client (and tenant token) per app. */
export function larkApi(): FeishuApi {
  const clients = new Map<string, { secret: string; client: lark.Client }>()
  const client = ({ appId, appSecret }: FeishuCreds) => {
    const hit = clients.get(appId)
    if (hit?.secret === appSecret) return hit.client
    const fresh = new lark.Client({ appId, appSecret, loggerLevel: lark.LoggerLevel.warn })
    clients.set(appId, { secret: appSecret, client: fresh })
    return fresh
  }
  const as = (userToken?: string) => (userToken ? lark.withUserAccessToken(userToken) : undefined)

  return {
    async verify(app) {
      await call(
        client(app).auth.v3.tenantAccessToken.internal({
          data: { app_id: app.appId, app_secret: app.appSecret },
        }),
      )
    },

    async verifyBot(app) {
      // bot/v3/info needs no scope; activate_status is 2 once the bot version is published and enabled in the tenant.
      let status: number | undefined
      await call(
        client(app)
          .request<Res<unknown> & { bot?: { activate_status?: number } }>({
            url: '/open-apis/bot/v3/info',
            method: 'GET',
          })
          .then((r) => {
            status = r.bot?.activate_status
            return r
          }),
      )
      if (status !== undefined && status !== 2) throw new FeishuError(20010, 'bot not activated')
    },

    async send(app, receiveId, body, opts = {}) {
      const replyTo = opts.replyTo
      const data = { msg_type: body.msgType, content: body.content }
      const sent = replyTo
        ? await call(
            client(app).im.v1.message.reply(
              {
                path: { message_id: replyTo },
                data: opts.replyInThread ? { ...data, reply_in_thread: true } : data,
              },
              as(opts.userToken),
            ),
          ).catch(async (err) => {
            // Some chats (and single chats) refuse topic replies; quote instead.
            if (!opts.replyInThread || !(err instanceof FeishuError) || err.code !== 230071) throw err
            return call(
              client(app).im.v1.message.reply({ path: { message_id: replyTo }, data }, as(opts.userToken)),
            )
          })
        : await call(
            client(app).im.v1.message.create(
              {
                params: { receive_id_type: opts.receiveIdType ?? 'chat_id' },
                data: { ...data, receive_id: receiveId },
              },
              as(opts.userToken),
            ),
          )
      if (!sent?.message_id) throw new FeishuError(0, 'no message_id')
      return { messageId: sent.message_id }
    },

    async addReaction(app, messageId, emoji) {
      const r = await call(
        client(app).im.v1.messageReaction.create({
          path: { message_id: messageId },
          data: { reaction_type: { emoji_type: emoji } },
        }),
      )
      if (!r?.reaction_id) throw new FeishuError(0, 'no reaction_id')
      return r.reaction_id
    },

    async removeReaction(app, messageId, reactionId) {
      await call(
        client(app).im.v1.messageReaction.delete({
          path: { message_id: messageId, reaction_id: reactionId },
        }),
      )
    },

    async createCard(app, card) {
      const r = await call(client(app).cardkit.v1.card.create({ data: { type: 'card_json', data: card } }))
      if (!r?.card_id) throw new FeishuError(0, 'no card_id')
      return r.card_id
    },

    async updateCardEntity(app, cardId, card, sequence) {
      await call(
        client(app).cardkit.v1.card.update({
          path: { card_id: cardId },
          data: { card: { type: 'card_json', data: card }, sequence },
        }),
      )
    },

    async streamText(app, cardId, elementId, text, sequence) {
      await call(
        client(app).cardkit.v1.cardElement.content({
          path: { card_id: cardId, element_id: elementId },
          data: { content: text, sequence },
        }),
      )
    },

    async cardSettings(app, cardId, settings, sequence) {
      await call(
        client(app).cardkit.v1.card.settings({ path: { card_id: cardId }, data: { settings, sequence } }),
      )
    },

    async updateCard(app, messageId, card) {
      await call(
        client(app).im.v1.message.patch({ path: { message_id: messageId }, data: { content: card } }),
      )
    },

    async edit(app, messageId, body, userToken) {
      await call(
        client(app).im.v1.message.update(
          { path: { message_id: messageId }, data: { msg_type: body.msgType, content: body.content } },
          as(userToken),
        ),
      )
    },

    async recall(app, messageId, userToken) {
      await call(client(app).im.v1.message.delete({ path: { message_id: messageId } }, as(userToken)))
    },

    async download(app, messageId, fileKey, type) {
      try {
        const res = await client(app).im.v1.messageResource.get({
          params: { type },
          path: { message_id: messageId, file_key: fileKey },
        })
        return await buffer(res.getReadableStream())
      } catch (err) {
        const data = (err as { response?: { data?: { code?: number; msg?: string } } }).response?.data
        throw new FeishuError(data?.code ?? 0, data?.msg ?? (err as Error).message)
      }
    },

    async uploadImage(app, data) {
      let key: string | undefined
      try {
        key = (await client(app).im.v1.image.create({ data: { image_type: 'message', image: data } }))
          ?.image_key
      } catch (err) {
        const res = (err as { response?: { data?: { code?: number; msg?: string } } }).response?.data
        throw new FeishuError(res?.code ?? 0, res?.msg ?? (err as Error).message)
      }
      if (!key) throw new FeishuError(0, 'no image_key')
      return key
    },

    async uploadFile(app, name, type, data) {
      let key: string | undefined
      try {
        key = (
          await client(app).im.v1.file.create({ data: { file_type: type, file_name: name, file: data } })
        )?.file_key
      } catch (err) {
        const res = (err as { response?: { data?: { code?: number; msg?: string } } }).response?.data
        throw new FeishuError(res?.code ?? 0, res?.msg ?? (err as Error).message)
      }
      if (!key) throw new FeishuError(0, 'no file_key')
      return key
    },

    authorizeUrl(appId, redirectUri, state) {
      const q = new URLSearchParams({
        client_id: appId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: USER_SCOPES.join(' '),
        state,
      })
      return `https://accounts.feishu.cn/open-apis/authen/v1/authorize?${q}`
    },

    async exchangeCode(app, code, redirectUri) {
      try {
        return tokens(await client(app).accessToken.retrieveByAuthorizationCode({ code, redirectUri }))
      } catch (err) {
        throw new FeishuError(0, (err as Error).message)
      }
    },

    async refresh(app, refreshToken) {
      try {
        return tokens(await client(app).accessToken.refresh({ refreshToken }))
      } catch (err) {
        throw new FeishuError(0, (err as Error).message)
      }
    },

    async userInfo(app, userToken) {
      const u = await call(client(app).authen.v1.userInfo.get(undefined, lark.withUserAccessToken(userToken)))
      if (!u?.union_id || !u.open_id) throw new FeishuError(0, 'no union_id')
      return {
        unionId: u.union_id,
        openId: u.open_id,
        userId: u.user_id ?? null,
        name: u.name ?? '',
        email: u.enterprise_email || u.email || null,
        avatar: u.avatar_url ?? null,
      }
    },

    async appName(app) {
      // bot/v3/info answers with `bot` beside `code`, not under `data`.
      let name = ''
      await call(
        client(app)
          .request<Res<unknown> & { bot?: { app_name?: string } }>({
            url: '/open-apis/bot/v3/info',
            method: 'GET',
          })
          .then((r) => {
            name = r.bot?.app_name ?? ''
            return r
          }),
      )
      return name
    },

    async isInChat(app, chatId) {
      try {
        const data = await call(client(app).im.v1.chatMembers.isInChat({ path: { chat_id: chatId } }))
        return Boolean(data?.is_in_chat)
      } catch (err) {
        if (err instanceof FeishuError && CHAT_NOT_ACCESSIBLE.has(err.code)) return false
        throw err
      }
    },

    async getChat(app, chatId) {
      if (!(await this.isInChat(app, chatId))) return null
      try {
        const data = await call(
          client(app).im.v1.chat.get({
            path: { chat_id: chatId },
            params: { user_id_type: 'union_id' },
          }),
        )
        return {
          chatId,
          name: data?.name ?? '',
          avatar: data?.avatar ?? null,
          ...(data?.owner_id_type === 'union_id' && data?.owner_id && { ownerUnionId: data.owner_id }),
        }
      } catch (err) {
        if (err instanceof FeishuError && CHAT_NOT_ACCESSIBLE.has(err.code)) return null
        throw err
      }
    },

    async listChats(app) {
      const out: FeishuChat[] = []
      try {
        for await (const page of await client(app).im.v1.chat.listWithIterator({
          params: { page_size: 100, user_id_type: 'union_id' },
        }))
          for (const c of page?.items ?? [])
            if (c.chat_id)
              out.push({
                chatId: c.chat_id,
                name: c.name ?? '',
                avatar: c.avatar ?? null,
                ...(c.owner_id_type === 'union_id' && c.owner_id && { ownerUnionId: c.owner_id }),
              })
      } catch (err) {
        if (err instanceof FeishuError) throw err
        throw new FeishuError(0, (err as Error).message)
      }
      return out
    },

    async chatMembers(app, chatId) {
      const out: string[] = []
      try {
        for await (const page of await client(app).im.v1.chatMembers.getWithIterator({
          path: { chat_id: chatId },
          params: { member_id_type: 'union_id', page_size: 100 },
        }))
          for (const m of page?.items ?? []) if (m.member_id) out.push(m.member_id)
      } catch (err) {
        if (err instanceof FeishuError) throw err
        throw new FeishuError(0, (err as Error).message)
      }
      return out
    },

    async chatMemberNames(app, chatId) {
      const out = new Map<string, string>()
      try {
        for await (const page of await client(app).im.v1.chatMembers.getWithIterator({
          path: { chat_id: chatId },
          params: { member_id_type: 'union_id', page_size: 100 },
        }))
          for (const m of page?.items ?? []) if (m.member_id) out.set(m.member_id, m.name ?? '')
      } catch (err) {
        if (err instanceof FeishuError) throw err
        throw new FeishuError(0, (err as Error).message)
      }
      return out
    },

    async listMessages(app, chatId, userToken, { before, limit, thread }) {
      const data = await call(
        client(app).im.v1.message.list(
          {
            params: {
              container_id_type: thread ? 'thread' : 'chat',
              container_id: thread ?? chatId,
              sort_type: 'ByCreateTimeDesc',
              page_size: limit,
              ...(before && { end_time: String(Math.floor(before.getTime() / 1000)) }),
            },
          },
          lark.withUserAccessToken(userToken),
        ),
      )
      return (data?.items ?? [])
        .map((m) => ({
          messageId: m.message_id ?? '',
          msgType: m.msg_type ?? '',
          content: m.body?.content ?? '',
          senderId: m.sender?.id ?? '',
          senderType: (m.sender?.sender_type === 'app' ? 'app' : 'user') as 'user' | 'app',
          createdAt: new Date(Number(m.create_time ?? 0)),
          rootId: m.root_id ?? undefined,
          threadId: m.thread_id ?? undefined,
        }))
        .reverse()
    },

    async addBot(app, chatId, botAppId) {
      await call(
        client(app).im.v1.chatMembers.create({
          path: { chat_id: chatId },
          params: { member_id_type: 'app_id' },
          data: { id_list: [botAppId] },
        }),
      )
    },

    async createChat(app, o) {
      const data = await call(
        client(app).im.v1.chat.create({
          params: { user_id_type: 'union_id', set_bot_manager: true },
          data: {
            name: o.name,
            owner_id: o.ownerUnionId,
            user_id_list: o.unionIds,
          },
        }),
      )
      return data?.chat_id ?? ''
    },

    async addUsers(app, chatId, unionIds) {
      await call(
        client(app).im.v1.chatMembers.create({
          path: { chat_id: chatId },
          params: { member_id_type: 'union_id', succeed_type: 2 },
          data: { id_list: unionIds },
        }),
      )
    },

    async listTabs(app, chatId) {
      const data = await call(client(app).im.v1.chatTab.listTabs({ path: { chat_id: chatId } }))
      return (data?.chat_tabs ?? []).map((x) => ({
        tabId: x.tab_id ?? '',
        name: x.tab_name ?? '',
        url: x.tab_type === 'url' ? (x.tab_content?.url ?? null) : null,
      }))
    },

    async addTab(app, chatId, tab) {
      await call(
        client(app).im.v1.chatTab.create({
          path: { chat_id: chatId },
          data: {
            chat_tabs: [
              {
                tab_name: tab.name,
                tab_type: 'url',
                tab_content: { url: tab.url },
                tab_config: { is_built_in: true },
              },
            ],
          },
        }),
      )
    },

    async deleteTabs(app, chatId, tabIds) {
      await call(
        client(app).im.v1.chatTab.deleteTabs({ path: { chat_id: chatId }, data: { tab_ids: tabIds } }),
      )
    },

    async register(reg) {
      try {
        const r = await lark.registerApp({
          source: 'gonggong',
          signal: reg.signal,
          appPreset: { name: reg.name, desc: reg.desc },
          // Minimal base: only the bot capability plus what 共工 declares.
          addons: {
            preset: false,
            scopes: reg.scopes,
            events: { items: { tenant: reg.events } },
            callbacks: { items: reg.callbacks },
          },
          // Without `appId` Feishu's page offers both creating an app and picking an existing one.
          ...(reg.appId && { appId: reg.appId }),
          onQRCodeReady: ({ url, expireIn }) => reg.onUrl(url, expireIn),
        })
        return { appId: r.client_id, appSecret: r.client_secret }
      } catch (err) {
        const e = err as { code?: string; description?: string; message?: string }
        throw new FeishuRegisterError(e.code ?? 'error', e.description ?? e.message ?? String(err))
      }
    },

    async configure(app, config) {
      await call(
        client(app).application.v7.applicationConfig.patch({
          path: { app_id: app.appId },
          data: {
            ...(config.websocket && {
              event: { subscription_type: 'websocket', add_events: config.websocket.events },
              callback: { callback_type: 'websocket', add_callbacks: config.websocket.callbacks },
            }),
            ...(config.redirectUrls && {
              security: { add: { redirect_urls: config.redirectUrls }, allow_refresh_token: true },
            }),
          },
        }),
      )
    },

    async enableWebApp(app, url) {
      const c = client(app).application.v7
      await call(
        c.applicationAbility.patch({
          path: { app_id: app.appId },
          data: { web_app: { enable: true, pc_url: url, mobile_url: url, pc_new_page_open_mode: 'new_tab' } },
        }),
      )
      await call(
        c.applicationConfig.patch({
          path: { app_id: app.appId },
          data: { security: { add: { h5_trusted_domains: [url] } } },
        }),
      )
      await call(
        c.applicationPublish.create({
          path: { app_id: app.appId },
          data: { remark: '共工：开启网页应用', changelog: '在飞书内打开共工' },
        }),
      )
    },
  }
}
