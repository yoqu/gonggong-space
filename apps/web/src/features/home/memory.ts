import { storedTeam } from '../../lib/team'

/** One conversation started from 主页: the thread it opened, listed under the composer to pick back up. */
export interface Recent {
  groupId: string
  rootId: string
  title: string
}

/** What 主页 remembers, per account and team. Only 主页 writes it: opening a chat from the sidebar does not. */
export interface HomeMemory {
  groupId?: string
  /** The default agent; `pinned` once starred, else the one last used here. */
  bot?: { id: string; pinned: boolean }
  /** Per chat: the bot last asked there, or 'none' for plain chat messages. */
  byGroup: Record<string, string>
  /** Chats where messages go to the main timeline instead of a thread of their own. */
  main: string[]
  recent: Recent[]
}

export const RECENT_MAX = 3
const empty = (): HomeMemory => ({ byGroup: {}, main: [], recent: [] })
const key = (userId: string) => `gg.home:${userId}:${storedTeam() ?? ''}`

export function loadMemory(userId: string): HomeMemory {
  try {
    const raw = localStorage.getItem(key(userId))
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<HomeMemory>) } : empty()
  } catch {
    return empty()
  }
}

export function saveMemory(userId: string, m: HomeMemory) {
  try {
    localStorage.setItem(key(userId), JSON.stringify(m))
  } catch {
    // storage unavailable (private mode): 主页 then starts from its defaults each time
  }
}

/** After a send from 主页: this chat and bot become the defaults, the thread joins the recent ones. */
export function remember(
  m: HomeMemory,
  sent: { groupId: string; botId: string | null; recent?: Recent },
): HomeMemory {
  const recent = sent.recent
    ? [sent.recent, ...m.recent.filter((r) => r.rootId !== sent.recent?.rootId)].slice(0, RECENT_MAX)
    : m.recent
  return {
    ...m,
    groupId: sent.groupId,
    bot: sent.botId && !m.bot?.pinned ? { id: sent.botId, pinned: false } : m.bot,
    byGroup: { ...m.byGroup, [sent.groupId]: sent.botId ?? 'none' },
    recent,
  }
}
