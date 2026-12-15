import { beforeEach, describe, expect, it, vi } from 'vitest'

const { list, reply, chatGet, isInChat } = vi.hoisted(() => ({
  list: vi.fn(),
  reply: vi.fn(),
  chatGet: vi.fn(),
  isInChat: vi.fn(),
}))

vi.mock('@larksuiteoapi/node-sdk', () => ({
  Client: vi.fn(
    class {
      im = {
        v1: {
          message: { list, reply },
          chat: { get: chatGet },
          chatMembers: { isInChat },
        },
      }
    },
  ),
  LoggerLevel: { warn: 'warn' },
  withUserAccessToken: vi.fn(() => ({ userToken: true })),
}))

import { FeishuError, larkApi } from '../src/modules/feishu/client.js'

const app = { appId: 'cli_app', appSecret: 'secret' }
const body = { msgType: 'text' as const, content: JSON.stringify({ text: '回复' }) }

describe('Feishu message reply', () => {
  beforeEach(() => {
    list.mockReset()
    reply.mockReset()
  })

  it('quote-replies without opening a topic', async () => {
    reply.mockResolvedValue({ data: { message_id: 'om_reply' } })

    await expect(larkApi().send(app, 'oc_chat', body, { replyTo: 'om_root' })).resolves.toEqual({
      messageId: 'om_reply',
    })
    expect(reply).toHaveBeenCalledWith(
      { path: { message_id: 'om_root' }, data: { msg_type: 'text', content: body.content } },
      undefined,
    )
  })

  it('opens a topic only when asked', async () => {
    reply.mockResolvedValue({ data: { message_id: 'om_reply' } })

    await larkApi().send(app, 'oc_chat', body, { replyTo: 'om_root', replyInThread: true })
    expect(reply).toHaveBeenCalledWith(
      {
        path: { message_id: 'om_root' },
        data: { msg_type: 'text', content: body.content, reply_in_thread: true },
      },
      undefined,
    )
  })

  it('falls back to a quote reply when Feishu refuses a topic reply', async () => {
    reply
      .mockRejectedValueOnce(new FeishuError(230071, 'topic reply unsupported'))
      .mockResolvedValueOnce({ data: { message_id: 'om_fallback' } })

    await expect(
      larkApi().send(app, 'oc_chat', body, { replyTo: 'om_root', replyInThread: true }),
    ).resolves.toEqual({ messageId: 'om_fallback' })
    expect(reply).toHaveBeenLastCalledWith(
      { path: { message_id: 'om_root' }, data: { msg_type: 'text', content: body.content } },
      undefined,
    )
  })

  it('does not retry other refusals', async () => {
    reply.mockRejectedValueOnce(new FeishuError(230002, 'out of chat'))
    await expect(
      larkApi().send(app, 'oc_chat', body, { replyTo: 'om_root', replyInThread: true }),
    ).rejects.toMatchObject({ code: 230002 })
    expect(reply).toHaveBeenCalledTimes(1)
  })
})

describe('Feishu message history', () => {
  beforeEach(() => list.mockReset())

  it('uses the Feishu thread id and returns both topic and root ids', async () => {
    list.mockResolvedValue({
      data: {
        items: [
          {
            message_id: 'om_reply',
            root_id: 'om_root',
            thread_id: 'omt_topic',
            create_time: '1764561600',
          },
          {
            message_id: 'om_thread_only',
            thread_id: 'omt_topic',
            create_time: '1764561601',
          },
        ],
      },
    })

    await expect(
      larkApi().listMessages(app, 'oc_chat', 'user_token', { limit: 20, thread: 'omt_topic' }),
    ).resolves.toMatchObject([
      { messageId: 'om_thread_only', rootId: undefined, threadId: 'omt_topic' },
      { messageId: 'om_reply', rootId: 'om_root', threadId: 'omt_topic' },
    ])
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ container_id_type: 'thread', container_id: 'omt_topic' }),
      }),
      expect.anything(),
    )
  })

  it('reads a requested topic through the thread container', async () => {
    list.mockResolvedValue({ data: { items: [] } })
    await larkApi().listMessages(app, 'oc_chat', 'user_token', { limit: 20, thread: 'omt_topic' })
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ container_id_type: 'thread', container_id: 'omt_topic' }),
      }),
      expect.anything(),
    )
  })
})

describe('Feishu single-chat lookup', () => {
  beforeEach(() => {
    chatGet.mockReset()
    isInChat.mockReset()
  })

  it('checks membership directly and handles out-of-chat error codes', async () => {
    isInChat.mockResolvedValueOnce({ code: 0, data: { is_in_chat: true } })
    await expect(larkApi().isInChat(app, 'oc_1')).resolves.toBe(true)
    expect(isInChat).toHaveBeenCalledWith({ path: { chat_id: 'oc_1' } })

    isInChat.mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } })
    await expect(larkApi().isInChat(app, 'oc_2')).resolves.toBe(false)

    isInChat.mockRejectedValueOnce(new FeishuError(232006, 'invalid chat_id'))
    await expect(larkApi().isInChat(app, 'oc_3')).resolves.toBe(false)

    isInChat.mockRejectedValueOnce(new FeishuError(232011, 'Operator can NOT be out of the chat.'))
    await expect(larkApi().isInChat(app, 'oc_4')).resolves.toBe(false)

    isInChat.mockRejectedValueOnce(new FeishuError(99991672, 'Access denied'))
    await expect(larkApi().isInChat(app, 'oc_5')).rejects.toMatchObject({ code: 99991672 })
  })

  it('skips chat.get when not in chat, and reads union_id owner when in chat', async () => {
    isInChat.mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } })
    await expect(larkApi().getChat(app, 'oc_out')).resolves.toBeNull()
    expect(chatGet).not.toHaveBeenCalled()

    isInChat.mockResolvedValueOnce({ code: 0, data: { is_in_chat: true } })
    chatGet.mockResolvedValueOnce({
      code: 0,
      data: {
        name: '需求群',
        avatar: 'https://img.test/a.png',
        owner_id_type: 'union_id',
        owner_id: 'on_owner',
      },
    })
    await expect(larkApi().getChat(app, 'oc_in')).resolves.toEqual({
      chatId: 'oc_in',
      name: '需求群',
      avatar: 'https://img.test/a.png',
      ownerUnionId: 'on_owner',
    })
    expect(chatGet).toHaveBeenCalledWith({
      path: { chat_id: 'oc_in' },
      params: { user_id_type: 'union_id' },
    })
  })
})
