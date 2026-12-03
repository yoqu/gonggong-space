import type { GroupFeishuView } from '@gonggong/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { feishuChats, feishuIdentities, systemParams } from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { forgetSysParams } from '../src/modules/admin/params.js'
import { syncChatTabs } from '../src/modules/feishu/tabs.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const MAIN = 'cli_main'
const CHAT = 'oc_chat1'
const BASE = 'https://gg.example.com'

async function setup({ publicUrl = BASE }: { publicUrl?: string } = {}) {
  const admin = await t.seed.user({ role: 'sysadmin' })
  const owner = await t.seed.user({ name: '王磊' })
  const group = await t.seed.group({ createdBy: owner.id })
  const ownerHttp = client(t, await t.seed.cookie(owner.id))
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '研发群', avatar: null }])
  if (publicUrl) {
    await t.db.insert(systemParams).values({ key: 'publicUrl', value: publicUrl })
    forgetSysParams(t.db)
  }
  const adminHttp = client(t, await t.seed.cookie(admin.id))
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  const fu = t.feishu.user()
  await t.db.insert(feishuIdentities).values({
    userId: owner.id,
    unionId: fu.unionId,
    openId: fu.openId,
    name: fu.name,
    accessToken: seal('u'),
  })
  t.feishu.members.set(CHAT, [fu.unionId])
  const bind = () => ownerHttp.put<GroupFeishuView>(`/api/groups/${group.id}/feishu`, { chatId: CHAT })
  const unbind = () => ownerHttp.del(`/api/groups/${group.id}/feishu`)
  return { owner, group, ownerHttp, bind, unbind }
}

const urlTabs = (chatId: string) => (t.feishu.tabs.get(chatId) ?? []).filter((x) => x.url)

describe('飞书群标签页「共工」', () => {
  it('binding adds a tab to the 共工 group through the main app; unbinding removes it', async () => {
    const s = await setup()
    t.feishu.tabs.set(CHAT, [{ tabId: 'tab_other', name: '周报', url: 'https://example.com/weekly' }])
    expect((await s.bind()).status).toBe(200)
    expect(urlTabs(CHAT)).toEqual([
      { tabId: 'tab_other', name: '周报', url: 'https://example.com/weekly' },
      { tabId: expect.any(String), name: '共工', url: `${BASE}/g/${s.group.id}` },
    ])
    expect(t.feishu.tabCalls.every((c) => c.appId === MAIN)).toBe(true)

    expect((await s.unbind()).status).toBe(204)
    expect(urlTabs(CHAT)).toEqual([{ tabId: 'tab_other', name: '周报', url: 'https://example.com/weekly' }])
  })

  it('binding still succeeds when Feishu refuses the tab', async () => {
    const s = await setup()
    t.feishu.tabError = { code: 99991672, message: 'Access denied' }
    const res = await s.bind()
    expect(res.status).toBe(200)
    expect(res.body.chat?.chatId).toBe(CHAT)
    expect(urlTabs(CHAT)).toEqual([])
  })

  it('adds no tab without 对外地址', async () => {
    const s = await setup({ publicUrl: '' })
    expect((await s.bind()).status).toBe(200)
    expect(urlTabs(CHAT)).toEqual([])
  })

  it('creating a Feishu chat for the group adds the tab too', async () => {
    const s = await setup()
    expect((await s.ownerHttp.post(`/api/groups/${s.group.id}/feishu/chat`, {})).status).toBe(200)
    const chatId = t.feishu.chatsCreated[0]?.chatId as string
    expect(urlTabs(chatId)).toEqual([
      { tabId: expect.any(String), name: '共工', url: `${BASE}/g/${s.group.id}` },
    ])
  })

  it('the sweep adds the tab to bound chats missing it, once', async () => {
    const s = await setup()
    await t.db
      .insert(feishuChats)
      .values({ groupId: s.group.id, chatId: CHAT, name: '研发群', boundBy: s.owner.id })
    const other = await t.seed.group({ createdBy: s.owner.id })
    await t.db
      .insert(feishuChats)
      .values({ groupId: other.id, chatId: 'oc_gone', name: '已退出', boundBy: s.owner.id })
    t.feishu.tabs.set('oc_gone', [])
    t.feishu.tabErrorChats.add('oc_gone')

    expect(await syncChatTabs(t.ctx)).toEqual({ added: 1, failed: 1 })
    expect(await syncChatTabs(t.ctx)).toEqual({ added: 0, failed: 1 })
    expect(urlTabs(CHAT)).toEqual([
      { tabId: expect.any(String), name: '共工', url: `${BASE}/g/${s.group.id}` },
    ])
  })
})
