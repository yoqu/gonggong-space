import { isNull } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { feishuChats } from '../../db/schema.js'
import { mainApp } from './apps.js'
import { FeishuError } from './client.js'
import { credsOf } from './gateway.js'
import { publicUrl } from './identity.js'

const TAB_NAME = '共工'

const groupPath = (groupId: string) => `/g/${groupId}`

/** A refused tab call must not undo the binding it follows: it is logged and the next sweep retries. */
async function attempt(what: string, chatId: string, run: () => Promise<void>) {
  try {
    await run()
    return true
  } catch (err) {
    if (!(err instanceof FeishuError)) throw err
    console.warn(`feishu tab ${what} ${chatId}: ${err.code} ${err.message}`)
    return false
  }
}

/** The bound chat gets a 共工 tab opening its group, through the main app; one already pointing there is kept. */
export async function addChatTab(ctx: Ctx, groupId: string, chatId: string) {
  const [main, base] = await Promise.all([mainApp(ctx), publicUrl(ctx)])
  if (!main || !base) return 'skipped'
  let added = false
  const ok = await attempt('add', chatId, async () => {
    const tabs = await ctx.feishu.api.listTabs(credsOf(main), chatId)
    if (tabs.some((x) => x.url?.endsWith(groupPath(groupId)))) return
    await ctx.feishu.api.addTab(credsOf(main), chatId, {
      name: TAB_NAME,
      url: `${base}${groupPath(groupId)}`,
    })
    added = true
  })
  return !ok ? 'failed' : added ? 'added' : 'present'
}

export async function removeChatTab(ctx: Ctx, groupId: string, chatId: string) {
  const main = await mainApp(ctx)
  if (!main) return
  await attempt('delete', chatId, async () => {
    const ours = (await ctx.feishu.api.listTabs(credsOf(main), chatId)).filter((x) =>
      x.url?.endsWith(groupPath(groupId)),
    )
    if (ours.length)
      await ctx.feishu.api.deleteTabs(
        credsOf(main),
        chatId,
        ours.map((x) => x.tabId),
      )
  })
}

/** Gives every bound chat its tab (chats bound before tabs existed, or whose tab was refused then). */
export async function syncChatTabs(ctx: Ctx) {
  const bound = await ctx.db
    .select({ groupId: feishuChats.groupId, chatId: feishuChats.chatId })
    .from(feishuChats)
    .where(isNull(feishuChats.unboundAt))
  let added = 0
  let failed = 0
  for (const b of bound) {
    const r = await addChatTab(ctx, b.groupId, b.chatId)
    if (r === 'added') added++
    if (r === 'failed') failed++
  }
  return { added, failed }
}

/** Runs the sweep once after start, in the background; the closer waits for it. */
export function startChatTabSync(ctx: Ctx) {
  const run = syncChatTabs(ctx).then(
    (r) => (r.added || r.failed) && console.info(`feishu tab sync: ${r.added} added, ${r.failed} failed`),
    (err) => console.error('feishu tab sync:', err),
  )
  return async () => {
    await run
  }
}
