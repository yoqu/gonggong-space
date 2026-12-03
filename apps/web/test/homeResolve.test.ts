import type { BotDto, GroupDto } from '@gonggong/protocol'
import { describe, expect, it } from 'vitest'
import { type HomeMemory, remember } from '../src/features/home/memory'
import { availableBots, botFor, resolveTarget, stageBots, targetForBot } from '../src/features/home/resolve'

const bot = (id: string, o: Partial<BotDto> = {}) =>
  ({ id, name: id, ownerId: 'me', sharedWith: [], presence: 'online', ...o }) as BotDto
const group = (id: string, botIds: string[], o: Partial<GroupDto> = {}) =>
  ({ id, name: id, kind: 'group', botIds, ...o }) as GroupDto
const mem = (o: Partial<HomeMemory> = {}): HomeMemory => ({ byGroup: {}, main: [], recent: [], ...o })

describe('主页 stage cast', () => {
  const ids = (bs: BotDto[]) => bs.map((b) => b.id)

  it('puts the asked bot first, then the chat’s bots, then those used here, then the best of the rest', () => {
    const bots = [
      bot('m1'),
      bot('m2'),
      bot('m3'),
      bot('used', { ownerId: 'x', sharedWith: ['me'], presence: 'offline' }),
      bot('c1', { ownerId: 'x' }),
      bot('c2', { ownerId: 'x', presence: 'offline' }),
      bot('asked', { ownerId: 'x', sharedWith: ['me'] }),
    ]
    const g = group('g', ['c1', 'c2'])
    const memory = mem({ byGroup: { other: 'used' } })
    const cast = stageBots(bots, { group: g, bot: bots[6] ?? null }, memory, 'me', 6)
    expect(ids(cast)).toEqual(['asked', 'c1', 'c2', 'used', 'm1', 'm2'])
  })

  it('keeps the asked bot on the stage however far down it ranks', () => {
    const bots = [...'abcdefg'].map((id) => bot(id))
    const far = bot('far', { ownerId: 'x', sharedWith: ['me'], presence: 'offline' })
    const cast = stageBots([...bots, far], { group: null, bot: far }, mem(), 'me', 6)
    expect(cast).toHaveLength(6)
    expect(cast[0]?.id).toBe('far')
  })
})

describe('主页 target', () => {
  it('counts my bots, those shared with me and those in my chats, not others', () => {
    const bots = [
      bot('mine'),
      bot('shared', { ownerId: 'x', sharedWith: ['me'] }),
      bot('inChat', { ownerId: 'x' }),
      bot('stranger', { ownerId: 'x' }),
    ]
    expect(availableBots(bots, [group('g', ['inChat'])], 'me').map((b) => b.id)).toEqual([
      'mine',
      'shared',
      'inChat',
    ])
  })

  it('resumes the remembered chat, else the first one with a live bot', () => {
    const bots = [bot('a', { presence: 'offline' }), bot('b')]
    const groups = [group('g1', ['a']), group('g2', ['b'])]
    expect(resolveTarget(groups, bots, mem(), 'me').group?.id).toBe('g2')
    expect(resolveTarget(groups, bots, mem({ groupId: 'g1' }), 'me').group?.id).toBe('g1')
    expect(resolveTarget(groups, bots, mem({ groupId: 'gone' }), 'me').group?.id).toBe('g2')
  })

  it('asks the bot last asked in the chat, then the default agent, then the chat’s best', () => {
    const bots = [bot('a', { ownerId: 'x' }), bot('b'), bot('c', { presence: 'offline' })]
    const g = group('g', ['a', 'b', 'c'])
    expect(botFor(g, bots, mem(), 'me')?.id).toBe('b')
    expect(botFor(g, bots, mem({ bot: { id: 'a', pinned: true } }), 'me')?.id).toBe('a')
    expect(botFor(g, bots, mem({ byGroup: { g: 'c' } }), 'me')?.id).toBe('c')
    expect(botFor(g, bots, mem({ byGroup: { g: 'none' } }), 'me')).toBeNull()
  })

  it('keeps an offline remembered bot instead of quietly asking another', () => {
    const bots = [bot('off', { presence: 'offline' }), bot('on')]
    const g = group('g', ['off', 'on'])
    expect(botFor(g, bots, mem({ byGroup: { g: 'off' } }), 'me')?.id).toBe('off')
  })

  it('without chats targets a DM with the default agent, made on send', () => {
    const t = resolveTarget([], [bot('a', { presence: 'offline' }), bot('b')], mem(), 'me')
    expect(t).toEqual({ group: null, bot: expect.objectContaining({ id: 'b' }) })
  })

  it('resumes a DM not made yet, and the DM once it exists', () => {
    const memory = mem({ groupId: 'dm:b' })
    const g = group('g', ['a'])
    expect(resolveTarget([g], [bot('a'), bot('b')], memory, 'me')).toMatchObject({
      group: null,
      bot: { id: 'b' },
    })
    const dm = group('dm', ['b'], { kind: 'dm' })
    expect(resolveTarget([g, dm], [bot('a'), bot('b')], memory, 'me').group?.id).toBe('dm')
  })

  it('picking a bot outside the chat switches to my DM with it', () => {
    const dm = group('dm', ['b'], { kind: 'dm' })
    const g = group('g', ['a'])
    expect(targetForBot([g, dm], g, bot('a')).group?.id).toBe('g')
    expect(targetForBot([g, dm], g, bot('b')).group?.id).toBe('dm')
    expect(targetForBot([g], g, bot('b')).group).toBeNull()
  })

  it('remembers a send, keeping a starred default agent and the three latest threads', () => {
    let m = mem({ bot: { id: 'star', pinned: true } })
    for (const r of ['r1', 'r2', 'r3', 'r4'])
      m = remember(m, { groupId: 'g', botId: 'b', recent: { groupId: 'g', rootId: r, title: r } })
    expect(m.groupId).toBe('g')
    expect(m.bot).toEqual({ id: 'star', pinned: true })
    expect(m.byGroup).toEqual({ g: 'b' })
    expect(m.recent.map((r) => r.rootId)).toEqual(['r4', 'r3', 'r2'])
    expect(remember(mem(), { groupId: 'g', botId: 'b' }).bot).toEqual({ id: 'b', pinned: false })
  })
})
