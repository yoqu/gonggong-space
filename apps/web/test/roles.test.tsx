import { AGENT_META, AgentKind, BOT_AVATARS, type BotDto } from '@gonggong/protocol'
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import {
  avatarSrc,
  BotAvatar,
  botFace,
  ROLES,
  RolePicker,
  roleCostume,
  roleFace,
  useBotCostume,
} from '../src/features/bots/avatars'
import { MASCOT_SCENES, Mascot } from '../src/ui'

const PERSONAS = ['role-hammock', 'role-steps'] as const

const bot = (
  presence: BotDto['presence'],
  avatar: BotDto['avatar'] = 'role-invert',
  more: Partial<BotDto> = {},
) =>
  ({ id: 'b1', name: '反推', agentKind: 'claude', avatar, followAgent: false, presence, ...more }) as BotDto

describe('bot characters', () => {
  it('maps every stored avatar to a supported face without changing custom uploads', () => {
    const faces = BOT_AVATARS.map((k) => roleFace(k, 'claude'))
    expect(new Set(faces)).toEqual(new Set(['role-gong', ...PERSONAS]))
    for (const k of faces) {
      expect(ROLES[k].line.length).toBeGreaterThan(8)
      expect(avatarSrc(k)).toBeTruthy()
    }
    expect(botFace(bot('online', 'role-invert', { avatarUrl: '/custom' }))).toBe('/custom')
  })

  it('keeps the live rig mounted for a legacy role as presence changes', () => {
    useWorkspace.setState({ bots: [bot('running')] })
    const { container, rerender } = render(<BotAvatar id="b1" name="反推" />)
    const actor = container.querySelector('canvas[data-kind=hammock]')
    expect(actor?.getAttribute('data-action')).toBe('type')
    useWorkspace.setState({ bots: [bot('online')] })
    rerender(<BotAvatar id="b1" name="反推" />)
    expect(actor?.getAttribute('data-action')).toBe('idle')
  })

  it('renders Gong and each personality in all fourteen rig scenes', () => {
    useWorkspace.setState({ bots: [bot('running', 'role-gong')] })
    expect(renderHook(() => useBotCostume('b1')).result.current?.figure).toBe('gong')
    for (const k of ['role-gong', ...PERSONAS] as const) {
      const c = roleCostume(k)
      for (const action of MASCOT_SCENES) {
        const view = render(<Mascot action={action} costume={c} />)
        expect(view.container.querySelector('canvas')?.dataset).toMatchObject({ kind: c.figure, action })
        expect(c.scene(action, false)).toContain(`/${c.figure}-`)
        view.unmount()
      }
    }
  })
})

const AGENTS = AgentKind.options

describe('agent figures', () => {
  it('keeps each agent distinct even in compact, still or captioned scenes', () => {
    const tiles = new Set(AGENTS.map((k) => avatarSrc(`agent-${k}`)))
    expect(tiles.size).toBe(AGENTS.length)
    for (const k of AGENTS) {
      const c = roleCostume(`agent-${k}`)
      for (const a of MASCOT_SCENES) {
        expect(c.scene(a, true)).toBe(c.scene(a, false, true))
        expect(c.scene(a, false)).toContain(`/${k}-`)
      }
    }
  })

  it('dress a bot that follows its agent in that agent, and change with it', () => {
    const follows = bot('online', 'role-gong', { followAgent: true, avatarUrl: null })
    expect(botFace(follows)).toBe(avatarSrc('agent-claude'))
    expect(botFace({ ...follows, agentKind: 'deepseek' })).toBe(avatarSrc('agent-deepseek'))
    expect(botFace({ ...follows, avatarUrl: '/api/avatars/x' })).toBe('/api/avatars/x')
    useWorkspace.setState({ bots: [{ ...follows, agentKind: 'codex' }] })
    expect(renderHook(() => useBotCostume('b1')).result.current?.role).toBe('agent-codex')
  })

  it('lead the picker with 跟随 Agent, drawn as the current agent', () => {
    let picked = ''
    const { container, rerender } = render(
      <RolePicker value="role-agent" agent="gemini" onChange={(v) => (picked = v)} />,
    )
    const first = screen.getAllByRole('radio')[0] as HTMLInputElement
    expect(first.checked).toBe(true)
    expect(first.getAttribute('aria-label')).toBe('跟随 Agent · Gemini CLI')
    expect(container.querySelector('.role-card__art canvas.ip2-fig')?.getAttribute('data-kind')).toBe(
      'gemini',
    )
    rerender(<RolePicker value="role-gong" agent="pi" onChange={(v) => (picked = v)} />)
    expect(container.querySelector('.role-card__art canvas.ip2-fig')?.getAttribute('data-kind')).toBe('pi')
    fireEvent.click(screen.getByRole('radio', { name: /跟随 Agent/ }))
    expect(picked).toBe('role-agent')
  })

  it('keeps the personality avatars and explicit 共字君 role separate from agent portraits', () => {
    const claudeSpark = AGENT_META.claude.mark[0]
    for (const k of ['role-gong', ...PERSONAS] as const) {
      expect(avatarSrc(k)).toContain('-idle.webp')
      expect(avatarSrc(k, true)).toContain('-work.webp')
      expect(avatarSrc(k)).not.toContain(claudeSpark)
    }
    const { container } = render(<Mascot action="idle" size={120} />)
    expect(container.querySelector('canvas[data-kind=gong]')).toBeTruthy()
  })
})

it('offers three personalities plus agent following and resolves retired selections', () => {
  const { container } = render(<RolePicker value="role-invert" agent="claude" onChange={() => {}} />)
  const radios = screen.getAllByRole('radio')
  expect(radios).toHaveLength(4)
  expect(radios.map((r) => r.getAttribute('aria-label')?.split(' · ')[0])).toEqual([
    '跟随 Agent',
    '共字君',
    '慢想',
    '小步',
  ])
  expect(screen.getByRole('radio', { name: /慢想/ }).matches(':checked')).toBe(true)
  expect(container.querySelector('canvas[data-kind="steps"]')).toBeTruthy()
  expect(container.querySelector('canvas[data-kind="hammock"]')).toBeTruthy()
})

it('shares the Gong water dragon rig between the picker, fallback mascot and bot tasks', () => {
  const { container } = render(
    <>
      <RolePicker value="role-gong" agent="claude" onChange={() => {}} />
      <Mascot action="type" />
    </>,
  )
  expect(container.querySelectorAll('canvas[data-kind="gong"]')).toHaveLength(2)
  useWorkspace.setState({ bots: [bot('running', 'role-gong')] })
  expect(renderHook(() => useBotCostume('b1')).result.current?.figure).toBe('gong')
})
