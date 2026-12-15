import type { FeishuAppStatus } from '@gonggong/protocol'
import {
  type FeishuApi,
  type FeishuBody,
  type FeishuChat,
  type FeishuCreds,
  type FeishuDevConfig,
  FeishuError,
  type FeishuFileType,
  type FeishuHistoryItem,
  FeishuRegisterError,
  type FeishuRegistration,
  type FeishuTab,
  type FeishuTokens,
  type FeishuUser,
} from '../../src/modules/feishu/client.js'
import type { FeishuConnector, FeishuEventType, FeishuInbound } from '../../src/modules/feishu/gateway.js'

type Hooks = Parameters<FeishuConnector['connect']>[1]

export interface SentMessage {
  appId: string
  chatId: string
  messageId: string
  msgType: FeishuBody['msgType']
  /** Parsed `content`. */
  content: Record<string, unknown>
  replyTo?: string
  replyInThread?: boolean
  /** Sent as this user (token) instead of as the app. */
  userToken?: string
  /** `chatId` is a user's open_id or union_id: a DM with the app. */
  receiveIdType?: 'open_id' | 'union_id'
}

/** A Feishu user of the fake tenant; `fake.user()` fills the ids. */
export type FakeUser = FeishuUser

/**
 * In-memory Feishu for server tests: records every outbound call and delivers inbound events through the
 * connection the gateway opened for an app, exactly as the real long connection would.
 */
export class FakeFeishu {
  /** App IDs whose credentials fail `verify` (and whose connection reports an error). */
  readonly invalid = new Set<string>()
  readonly sent: SentMessage[] = []
  readonly cardUpdates: { appId: string; messageId: string; card: Record<string, unknown> }[] = []
  readonly edits: { appId: string; messageId: string; body: FeishuBody; userToken?: string }[] = []
  readonly recalls: { appId: string; messageId: string; userToken?: string }[] = []
  readonly botsAdded: { appId: string; chatId: string; botAppId: string }[] = []
  readonly usersAdded: { appId: string; chatId: string; unionIds: string[] }[] = []
  readonly chatsCreated: {
    appId: string
    chatId: string
    name: string
    ownerUnionId: string
    unionIds: string[]
  }[] = []
  /** `createChat` fails with this Feishu code when set (99991672: a scope is missing). */
  createChatError: number | null = null
  /** `addUsers` fails with this message when set (e.g. only owners and admins may add members). */
  addUsersError: string | null = null
  /** `addBot` fails with this message when set (e.g. the chat does not allow adding bots). */
  addBotError: string | null = null
  addBotErrorCode = 232024
  /** Sends by these apps fail with the Feishu error (e.g. 230035: the chat is muted). */
  readonly sendErrors = new Map<string, { code: number; message: string }>()
  /** Bot names of the apps (bot/v3/info); an app missing here has no name. */
  readonly appNames = new Map<string, string>()
  /** Sends to a chat the app is not in (per `chats`) fail as Feishu does (230002); off by default. */
  strictChats = false
  /** Milliseconds each send takes, to expose races with the queued mirror (a loaded machine). */
  sendDelayMs = 0
  /** Images uploaded per app; the key is `img_<n>`. */
  readonly images: { appId: string; key: string; data: Buffer }[] = []
  /** Files uploaded per app; the key is `file_<n>`. */
  readonly uploads: { appId: string; key: string; name: string; type: FeishuFileType; data: Buffer }[] = []
  /** Emoji reactions added through the API; `removed` once taken back. */
  readonly reactions: {
    appId: string
    messageId: string
    emoji: string
    reactionId: string
    removed: boolean
  }[] = []
  /** CardKit entities by card_id: current JSON and streaming state. */
  readonly cards = new Map<string, { appId: string; card: Record<string, unknown>; streaming: boolean }>()
  /** Every CardKit operation in call order. */
  readonly cardOps: {
    cardId: string
    op: 'update' | 'text' | 'settings'
    sequence: number
    elementId?: string
    text?: string
    data?: Record<string, unknown>
  }[] = []
  /** `createCard` fails with this message when set (e.g. the app lacks cardkit:card:write). */
  cardkitError: string | null = null
  /** Tabs of each chat (the built-in message tab left out). */
  readonly tabs = new Map<string, FeishuTab[]>()
  /** Every tab call, to tell which app made it. */
  readonly tabCalls: { appId: string; chatId: string; op: 'list' | 'add' | 'delete' }[] = []
  /** Tab calls fail with this when set (99991672: the scope is missing). */
  tabError: { code: number; message: string } | null = null
  /** Tab calls on these chats fail as Feishu does when the app left the chat (232011). */
  readonly tabErrorChats = new Set<string>()
  /** Chats each app's bot is in. */
  readonly chats = new Map<string, FeishuChat[]>()
  /** Chats visible only via direct getChat/isInChat (simulates listChats lag). */
  readonly directChats = new Map<string, FeishuChat[]>()
  /** Union ids of the users in each chat (bots excluded, as Feishu does). */
  readonly members = new Map<string, string[]>()
  /** Names of the users made by `user`, by union id. */
  readonly names = new Map<string, string>()
  /** Chat history by chat id, oldest first (read by `listMessages`). */
  readonly history = new Map<string, FeishuHistoryItem[]>()
  /** Attachments by file key. */
  readonly files = new Map<string, Buffer>()
  /** Dev config applied per app (`configure`). */
  readonly configs: { appId: string; config: FeishuDevConfig }[] = []
  /** `configure` fails with this message when set. */
  configureError: string | null = null
  configureErrorCode = 99991672
  /** `verifyBot` fails with this message when set (e.g. 20010: first version awaiting approval). */
  verifyBotError: string | null = null
  verifyBotErrorCode = 20010
  /** `uploadImage` / `uploadFile` fail for these apps with this Feishu error (e.g. 99991672: lacks im:resource). */
  readonly uploadErrors = new Map<string, { code: number; message: string }>()
  /** 网页应用 turned on per app (`enableWebApp`). */
  readonly webApps: { appId: string; url: string }[] = []
  /** `enableWebApp` fails with this when set. */
  webAppError: { code: number; message: string } | null = null
  /** 扫码创建 sessions waiting for the admin to scan; settle them with `approve` / `deny`. */
  readonly registrations: (FeishuRegistration & { url: string; settle: (r: FeishuCreds | Error) => void })[] =
    []
  private readonly codes = new Map<string, FakeUser>()
  private readonly tokens = new Map<string, FakeUser>()
  private readonly conns = new Map<string, { hooks: Hooks; open: boolean }>()
  private n = 0

  private tabCall(appId: string, chatId: string, op: 'list' | 'add' | 'delete') {
    this.check(appId)
    if (this.tabError) throw new FeishuError(this.tabError.code, this.tabError.message)
    if (this.tabErrorChats.has(chatId)) throw new FeishuError(232011, 'Operator can NOT be out of the chat.')
    this.tabCalls.push({ appId, chatId, op })
  }

  private next(prefix: string) {
    return `${prefix}_${++this.n}`
  }

  /** A tenant user; pass the result to `authorize` / `message`. */
  user(o: Partial<FakeUser> = {}): FakeUser {
    const k = ++this.n
    const u = {
      unionId: `on_${k}`,
      openId: `ou_${k}`,
      userId: `uid_${k}`,
      name: `飞书用户${k}`,
      email: `user${k}@example.com`,
      avatar: null,
      ...o,
    }
    this.names.set(u.unionId, u.name)
    return u
  }

  /** The `code` the authorization page would redirect back with after `user` consents. */
  authorize(user: FakeUser) {
    const code = this.next('code')
    this.codes.set(code, user)
    return code
  }

  /** The admin confirms the newest registration on Feishu: it yields these credentials. */
  approve(creds: FeishuCreds) {
    this.pending().settle(creds)
  }

  /** The newest registration ends without an app ('access_denied', 'expired_token', …). */
  deny(reason = 'access_denied') {
    this.pending().settle(new FeishuRegisterError(reason, reason))
  }

  private pending() {
    const r = this.registrations.at(-1)
    if (!r) throw new Error('no pending Feishu registration')
    return r
  }

  /** Whether the gateway currently holds an open connection for the app. */
  connected(appId: string) {
    return this.conns.get(appId)?.open ?? false
  }

  /** Reports a connection state change of the app, as the SDK would. */
  setStatus(appId: string, status: FeishuAppStatus, error: string | null = null) {
    this.conn(appId).hooks.onStatus(status, error)
  }

  /** Delivers an inbound event to the app's connection; resolves with the handler's answer. */
  emit<K extends FeishuEventType>(appId: string, type: K, data: FeishuInbound[K]) {
    return this.conn(appId).hooks.onEvent(type, data)
  }

  /** A text message `from` sends to `chatId`, delivered to `appId` (@-mentioned users/bots via `mentions`). */
  message(
    appId: string,
    o: {
      chatId: string
      from: FakeUser
      text: string
      messageId?: string
      parentId?: string
      rootId?: string
      /** The Feishu topic it is in: set for topic replies, not for plain quote replies. */
      threadId?: string
      mentions?: { key: string; name: string; openId: string; unionId?: string }[]
      /** 'p2p': a user's single chat with the app. */
      chatType?: 'group' | 'p2p'
    },
  ) {
    const messageId = o.messageId ?? this.next('om')
    const done = this.emit(appId, 'im.message.receive_v1', {
      app_id: appId,
      sender: {
        sender_id: { union_id: o.from.unionId, open_id: o.from.openId, user_id: o.from.userId ?? undefined },
        sender_type: 'user',
      },
      message: {
        message_id: messageId,
        parent_id: o.parentId,
        root_id: o.rootId ?? o.parentId,
        thread_id: o.threadId,
        create_time: String(Date.now()),
        chat_id: o.chatId,
        chat_type: o.chatType ?? 'group',
        message_type: 'text',
        content: JSON.stringify({ text: o.text }),
        mentions: o.mentions?.map((m) => ({
          key: m.key,
          name: m.name,
          id: { open_id: m.openId, union_id: m.unionId },
        })),
      },
    })
    return { messageId, done }
  }

  /**
   * `operator` clicks a card button (or submits a form) on a message `appId` sent. A CardKit card can't take a
   * click in streaming mode, and can't be updated until the click was answered (200810).
   */
  async cardAction(
    appId: string,
    o: {
      messageId: string
      chatId: string
      operator: FakeUser
      value: unknown
      formValue?: Record<string, unknown>
    },
  ) {
    const sent = this.sent.find((s) => s.messageId === o.messageId)
    const cardId = (sent?.content.data as { card_id?: string } | undefined)?.card_id
    if (cardId && this.cards.get(cardId)?.streaming) throw new Error('a streaming card takes no clicks')
    if (cardId) this.interacting.add(cardId)
    try {
      return await this.callback(appId, o)
    } finally {
      if (cardId) this.interacting.delete(cardId)
    }
  }

  /** CardKit cards whose click is being handled: updates to them fail with 200810. */
  readonly interacting = new Set<string>()

  private callback(
    appId: string,
    o: {
      messageId: string
      chatId: string
      operator: FakeUser
      value: unknown
      formValue?: Record<string, unknown>
    },
  ) {
    return this.emit(appId, 'card.action.trigger', {
      operator: {
        open_id: o.operator.openId,
        union_id: o.operator.unionId,
        user_id: o.operator.userId ?? undefined,
      },
      action: { value: o.value, tag: 'button', form_value: o.formValue },
      context: { open_message_id: o.messageId, open_chat_id: o.chatId },
    })
  }

  recalled(appId: string, o: { messageId: string; chatId: string }) {
    return this.emit(appId, 'im.message.recalled_v1', {
      message_id: o.messageId,
      chat_id: o.chatId,
      recall_type: 'message_owner',
    })
  }

  /** Users join or leave `chatId` on Feishu (membership updated), announced to `appId`. */
  memberEvent(
    appId: string,
    type:
      | 'im.chat.member.user.added_v1'
      | 'im.chat.member.user.deleted_v1'
      | 'im.chat.member.user.withdrawn_v1',
    chatId: string,
    users: FakeUser[],
  ) {
    const ids = users.map((u) => u.unionId)
    const now = this.members.get(chatId) ?? []
    this.members.set(
      chatId,
      type === 'im.chat.member.user.added_v1' ? [...now, ...ids] : now.filter((id) => !ids.includes(id)),
    )
    return this.emit(appId, type, {
      chat_id: chatId,
      users: users.map((u) => ({
        name: u.name,
        user_id: { union_id: u.unionId, open_id: u.openId, user_id: u.userId ?? undefined },
      })),
    })
  }

  /** Someone adds the app's bot to a chat (im.chat.member.bot.added_v1). */
  botAdded(appId: string, chatId: string, name: string) {
    this.chats.set(appId, [...(this.chats.get(appId) ?? []), { chatId, name, avatar: null }])
    return this.emit(appId, 'im.chat.member.bot.added_v1', { chat_id: chatId, name })
  }

  private conn(appId: string) {
    const c = this.conns.get(appId)
    if (!c?.open) throw new Error(`no open Feishu connection for ${appId}`)
    return c
  }

  /** Text the card's `elementId` shows now: the last streamed text, else its content in the card JSON. */
  cardText(cardId: string, elementId: string) {
    const streamed = this.cardOps.findLast(
      (o) => o.cardId === cardId && o.op === 'text' && o.elementId === elementId,
    )
    const last = this.cardOps.findLast((o) => o.cardId === cardId && o.op !== 'settings')
    if (streamed && last === streamed) return streamed.text
    const elements = (
      this.cards.get(cardId)?.card.body as { elements?: { element_id?: string; content?: string }[] }
    )?.elements
    return elements?.find((e) => e.element_id === elementId)?.content
  }

  /** CardKit requires the creating app and a strictly growing sequence per card. */
  private cardOp(app: FeishuCreds, cardId: string, sequence: number) {
    this.check(app.appId)
    const entity = this.cards.get(cardId)
    if (!entity || entity.appId !== app.appId) throw new FeishuError(300301, 'card not found')
    if (this.interacting.has(cardId)) throw new FeishuError(200810, 'card is in an ongoing interaction')
    const last = this.cardOps.findLast((o) => o.cardId === cardId)
    if (last && sequence <= last.sequence) throw new FeishuError(300317, 'sequence did not increase')
    return entity
  }

  private check(appId: string) {
    if (this.invalid.has(appId)) throw new FeishuError(10014, 'app secret invalid')
  }

  private userOf(token: string) {
    const user = this.tokens.get(token)
    if (!user) throw new FeishuError(99991668, 'user access token invalid')
    return user
  }

  private grant(user: FakeUser): FeishuTokens {
    const accessToken = this.next('u')
    const refreshToken = this.next('ur')
    this.tokens.set(accessToken, user)
    this.tokens.set(refreshToken, user)
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(Date.now() + 7200_000),
      refreshExpiresAt: new Date(Date.now() + 30 * 86400_000),
    }
  }

  readonly connector: FeishuConnector = {
    connect: (app, hooks) => {
      const c = { hooks, open: true }
      this.conns.set(app.appId, c)
      if (this.invalid.has(app.appId)) hooks.onStatus('error', 'app secret invalid')
      else hooks.onStatus('connected', null)
      return {
        close: () => {
          c.open = false
        },
      }
    },
  }

  readonly api: FeishuApi = {
    verify: async (app) => this.check(app.appId),
    verifyBot: async (app) => {
      this.check(app.appId)
      if (this.verifyBotError) throw new FeishuError(this.verifyBotErrorCode, this.verifyBotError)
    },
    send: async (app, chatId, body, opts = {}) => {
      if (this.sendDelayMs) await new Promise((r) => setTimeout(r, this.sendDelayMs))
      this.check(app.appId)
      if (this.strictChats && !(this.chats.get(app.appId) ?? []).some((c) => c.chatId === chatId))
        throw new FeishuError(230002, 'Bot/User can NOT be out of the chat.')
      const refused = this.sendErrors.get(app.appId)
      if (refused) throw new FeishuError(refused.code, refused.message)
      if (opts.userToken) this.userOf(opts.userToken)
      const messageId = this.next('om')
      this.sent.push({
        appId: app.appId,
        chatId,
        messageId,
        msgType: body.msgType,
        content: JSON.parse(body.content),
        ...(opts.replyTo && { replyTo: opts.replyTo }),
        ...(opts.replyTo && opts.replyInThread && { replyInThread: true }),
        ...(opts.userToken && { userToken: opts.userToken }),
        ...(opts.receiveIdType && opts.receiveIdType !== 'chat_id' && { receiveIdType: opts.receiveIdType }),
      })
      return { messageId }
    },
    updateCard: async (app, messageId, card) => {
      this.check(app.appId)
      this.cardUpdates.push({ appId: app.appId, messageId, card: JSON.parse(card) })
    },
    edit: async (app, messageId, body, userToken) => {
      this.check(app.appId)
      this.edits.push({ appId: app.appId, messageId, body, ...(userToken && { userToken }) })
    },
    recall: async (app, messageId, userToken) => {
      this.check(app.appId)
      this.recalls.push({ appId: app.appId, messageId, ...(userToken && { userToken }) })
    },
    uploadImage: async (app, data) => {
      this.check(app.appId)
      const err = this.uploadErrors.get(app.appId)
      if (err) throw new FeishuError(err.code, err.message)
      const key = `img_${this.images.length + 1}`
      this.images.push({ appId: app.appId, key, data })
      return key
    },
    uploadFile: async (app, name, type, data) => {
      this.check(app.appId)
      const err = this.uploadErrors.get(app.appId)
      if (err) throw new FeishuError(err.code, err.message)
      const key = `file_${this.uploads.length + 1}`
      this.uploads.push({ appId: app.appId, key, name, type, data })
      return key
    },
    addReaction: async (app, messageId, emoji) => {
      this.check(app.appId)
      const reactionId = this.next('rc')
      this.reactions.push({ appId: app.appId, messageId, emoji, reactionId, removed: false })
      return reactionId
    },
    removeReaction: async (app, messageId, reactionId) => {
      this.check(app.appId)
      const r = this.reactions.find((x) => x.reactionId === reactionId && x.messageId === messageId)
      if (!r || r.removed) throw new FeishuError(231003, 'reaction not found')
      r.removed = true
    },
    createCard: async (app, card) => {
      this.check(app.appId)
      if (this.cardkitError) throw new FeishuError(99991672, this.cardkitError)
      const json = JSON.parse(card) as { config?: { streaming_mode?: boolean } }
      const cardId = this.next('card')
      this.cards.set(cardId, { appId: app.appId, card: json, streaming: !!json.config?.streaming_mode })
      return cardId
    },
    updateCardEntity: async (app, cardId, card, sequence) => {
      this.cardOp(app, cardId, sequence)
      const entity = this.cards.get(cardId)!
      entity.card = JSON.parse(card)
      this.cardOps.push({ cardId, op: 'update', sequence, data: entity.card })
    },
    streamText: async (app, cardId, elementId, text, sequence) => {
      const entity = this.cardOp(app, cardId, sequence)
      if (!entity.streaming) throw new FeishuError(300309, 'streaming mode is closed')
      this.cardOps.push({ cardId, op: 'text', sequence, elementId, text })
    },
    cardSettings: async (app, cardId, settings, sequence) => {
      const entity = this.cardOp(app, cardId, sequence)
      const data = JSON.parse(settings) as { config?: { streaming_mode?: boolean } }
      if (data.config?.streaming_mode !== undefined) entity.streaming = data.config.streaming_mode
      this.cardOps.push({ cardId, op: 'settings', sequence, data })
    },
    download: async (app, _messageId, fileKey) => {
      this.check(app.appId)
      const file = this.files.get(fileKey)
      if (!file) throw new FeishuError(234003, 'file not found')
      return file
    },
    authorizeUrl: (appId, redirectUri, state) =>
      `https://feishu.test/authorize?${new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, state })}`,
    exchangeCode: async (app, code) => {
      this.check(app.appId)
      const user = this.codes.get(code)
      if (!user) throw new FeishuError(20003, 'invalid code')
      this.codes.delete(code)
      return this.grant(user)
    },
    refresh: async (app, refreshToken) => {
      this.check(app.appId)
      const user = this.userOf(refreshToken)
      this.tokens.delete(refreshToken)
      return this.grant(user)
    },
    userInfo: async (app, userToken) => {
      this.check(app.appId)
      return this.userOf(userToken)
    },
    appName: async (app) => {
      this.check(app.appId)
      const name = this.appNames.get(app.appId)
      if (!name) throw new FeishuError(99991672, 'Access denied')
      return name
    },
    isInChat: async (app, chatId) => {
      this.check(app.appId)
      return [...(this.chats.get(app.appId) ?? []), ...(this.directChats.get(app.appId) ?? [])].some(
        (c) => c.chatId === chatId,
      )
    },
    getChat: async (app, chatId) => {
      this.check(app.appId)
      return (
        [...(this.chats.get(app.appId) ?? []), ...(this.directChats.get(app.appId) ?? [])].find(
          (c) => c.chatId === chatId,
        ) ?? null
      )
    },
    listChats: async (app) => {
      this.check(app.appId)
      return this.chats.get(app.appId) ?? []
    },
    chatMembers: async (app, chatId) => {
      this.check(app.appId)
      return this.members.get(chatId) ?? []
    },
    chatMemberNames: async (app, chatId) => {
      this.check(app.appId)
      return new Map((this.members.get(chatId) ?? []).map((id) => [id, this.names.get(id) ?? '']))
    },
    listMessages: async (app, chatId, userToken, { before, limit, thread }) => {
      this.check(app.appId)
      this.userOf(userToken)
      const items = (this.history.get(thread ?? chatId) ?? []).filter((m) => !before || m.createdAt < before)
      return items.slice(-limit)
    },
    addBot: async (app, chatId, botAppId) => {
      this.check(app.appId)
      if (this.addBotError) throw new FeishuError(this.addBotErrorCode, this.addBotError)
      this.botsAdded.push({ appId: app.appId, chatId, botAppId })
    },
    createChat: async (app, o) => {
      this.check(app.appId)
      if (this.createChatError) throw new FeishuError(this.createChatError, 'Access denied')
      const chatId = this.next('oc')
      this.chatsCreated.push({ appId: app.appId, chatId, ...o })
      this.chats.set(app.appId, [
        ...(this.chats.get(app.appId) ?? []),
        { chatId, name: o.name, avatar: null },
      ])
      this.members.set(chatId, [o.ownerUnionId, ...o.unionIds])
      return chatId
    },
    addUsers: async (app, chatId, unionIds) => {
      this.check(app.appId)
      if (this.addUsersError) throw new FeishuError(232017, this.addUsersError)
      this.usersAdded.push({ appId: app.appId, chatId, unionIds })
      this.members.set(chatId, [...(this.members.get(chatId) ?? []), ...unionIds])
    },
    listTabs: async (app, chatId) => {
      this.tabCall(app.appId, chatId, 'list')
      return [...(this.tabs.get(chatId) ?? [])]
    },
    addTab: async (app, chatId, tab) => {
      this.tabCall(app.appId, chatId, 'add')
      this.tabs.set(chatId, [...(this.tabs.get(chatId) ?? []), { tabId: this.next('tab'), ...tab }])
    },
    deleteTabs: async (app, chatId, tabIds) => {
      this.tabCall(app.appId, chatId, 'delete')
      this.tabs.set(
        chatId,
        (this.tabs.get(chatId) ?? []).filter((x) => !tabIds.includes(x.tabId)),
      )
    },
    register: (reg) =>
      new Promise<FeishuCreds>((resolve, reject) => {
        const url = `https://feishu.test/register/${this.next('reg')}`
        const entry = {
          ...reg,
          url,
          settle: (r: FeishuCreds | Error) => {
            this.registrations.splice(this.registrations.indexOf(entry), 1)
            if (r instanceof Error) reject(r)
            else resolve(r)
          },
        }
        this.registrations.push(entry)
        reg.signal.addEventListener(
          'abort',
          () => entry.settle(new FeishuRegisterError('abort', 'aborted')),
          {
            once: true,
          },
        )
        reg.onUrl(url, 600)
      }),
    configure: async (app, config) => {
      this.check(app.appId)
      if (this.configureError) throw new FeishuError(this.configureErrorCode, this.configureError)
      this.configs.push({ appId: app.appId, config })
    },
    enableWebApp: async (app, url) => {
      this.check(app.appId)
      if (this.webAppError) throw new FeishuError(this.webAppError.code, this.webAppError.message)
      this.webApps.push({ appId: app.appId, url })
    },
  }
}
