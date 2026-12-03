import type { BotDto, GroupDto } from '@gonggong/protocol'
import type { HomeMemory } from './memory'

/**
 * Where 主页 sends: a chat (or, with none yet, a DM with `bot` made on the first send) and the bot it addresses,
 * null for a plain chat message.
 */
export interface HomeTarget {
  group: GroupDto | null
  bot: BotDto | null
}

export const DM = 'dm:'

/** What 主页 remembers for a target: the chat, or `dm:<bot>` for a DM not made yet. */
export const targetKey = (t: HomeTarget) => t.group?.id ?? (t.bot ? `${DM}${t.bot.id}` : undefined)

const live = (b: BotDto) => b.presence === 'online' || b.presence === 'running'

/** Bots I can ask from 主页: mine, shared with me, and those in my chats. */
export function availableBots(bots: BotDto[], groups: GroupDto[], meId: string): BotDto[] {
  const inChats = new Set(groups.flatMap((g) => g.botIds))
  return bots.filter((b) => b.ownerId === meId || b.sharedWith.includes(meId) || inChats.has(b.id))
}

/** Best first: mine online, then online, then mine, then the rest; ties keep the given order. */
export function rankBots(bots: BotDto[], meId: string): BotDto[] {
  const score = (b: BotDto) => (live(b) ? 2 : 0) + (b.ownerId === meId ? 1 : 0)
  return bots
    .map((b, i) => ({ b, i }))
    .sort((x, y) => score(y.b) - score(x.b) || x.i - y.i)
    .map((x) => x.b)
}

/** My only DM with `bot`, if there is one. */
export const dmOf = (groups: GroupDto[], botId: string) =>
  groups.find((g) => g.kind === 'dm' && g.botIds.length === 1 && g.botIds[0] === botId) ?? null

/**
 * The bot asked in `group`: the one last asked there, else the default agent if it is in the chat, else the chat's
 * best. An offline remembered bot stays: switching to another one would run on a different computer and repo.
 */
export function botFor(group: GroupDto, bots: BotDto[], memory: HomeMemory, meId: string): BotDto | null {
  const inGroup = bots.filter((b) => group.botIds.includes(b.id))
  const last = memory.byGroup[group.id]
  if (last === 'none') return null
  const named = (id: string | undefined) => inGroup.find((b) => b.id === id)
  return named(last) ?? named(memory.bot?.id) ?? rankBots(inGroup, meId)[0] ?? null
}

/** The default agent: the remembered one while I can still ask it, else my best bot. */
export function defaultBot(available: BotDto[], memory: HomeMemory, meId: string): BotDto | null {
  return available.find((b) => b.id === memory.bot?.id) ?? rankBots(available, meId)[0] ?? null
}

export function resolveTarget(
  groups: GroupDto[],
  bots: BotDto[],
  memory: HomeMemory,
  meId: string,
): HomeTarget {
  const available = availableBots(bots, groups, meId)
  // `dm:<bot>`: a DM with that bot, made on the first send when there is none yet.
  const dmBot = memory.groupId?.startsWith(DM)
    ? available.find((b) => `${DM}${b.id}` === memory.groupId)
    : null
  if (dmBot) return { group: dmOf(groups, dmBot.id), bot: dmBot }
  const remembered = groups.find((g) => g.id === memory.groupId)
  const withBot = groups.find((g) => g.botIds.some((id) => available.some((b) => b.id === id && live(b))))
  const group = remembered ?? withBot ?? groups[0]
  if (group) return { group, bot: botFor(group, bots, memory, meId) }
  return { group: null, bot: defaultBot(available, memory, meId) }
}

/** Picking `bot` while `group` is the target: it stays if the bot is in it, else my DM with the bot. */
export function targetForBot(groups: GroupDto[], group: GroupDto | null, bot: BotDto): HomeTarget {
  if (group?.botIds.includes(bot.id)) return { group, bot }
  return { group: dmOf(groups, bot.id), bot }
}

/**
 * Who stands on the stage, best first: the asked bot, the other bots of the chat being asked, those asked from 主页
 * before, then the best of the rest.
 */
export function stageBots(
  available: BotDto[],
  target: HomeTarget,
  memory: HomeMemory,
  meId: string,
  max: number,
) {
  const ranked = rankBots(available, meId)
  const used = new Set([memory.bot?.id, ...Object.values(memory.byGroup)])
  const tier = (b: BotDto) =>
    b.id === target.bot?.id ? 0 : target.group?.botIds.includes(b.id) ? 1 : used.has(b.id) ? 2 : 3
  return ranked
    .map((b, i) => ({ b, i }))
    .sort((x, y) => tier(x.b) - tier(y.b) || x.i - y.i)
    .slice(0, max)
    .map((x) => x.b)
}
