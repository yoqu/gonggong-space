import { AGENT_KINDS, type BotDto } from '@gonggong/protocol'
import { act, fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { avatarSrc, BotAvatar, roleCostume } from '../src/features/bots/avatars'
import { IpFigure, IpPerch } from '../src/features/bots/IpFigure'
import { ComposerPerch } from '../src/features/chat/ComposerPerch'
import { FirstDmIntro } from '../src/features/chat/FirstDmIntro'
import { MASCOT_SCENES, Mascot } from '../src/ui'

describe('articulated agents', () => {
  it('listens while drafting without interrupting working or sleeping companions', () => {
    const bots = ['online', 'running'].map(
      (presence, i) =>
        ({
          id: String(i),
          name: 'A',
          presence,
          agentKind: 'deepseek',
          followAgent: true,
        }) as BotDto,
    )
    const { container, rerender } = render(<ComposerPerch bots={bots} drafting />)
    const poses = () => Array.from(container.querySelectorAll('canvas'), (canvas) => canvas.dataset.action)
    expect(poses()[0]).toBe('ask')
    expect(poses()[1]).toBe('type')
    rerender(<ComposerPerch bots={bots} />)
    expect(poses()[0]).toBe('idle')
    rerender(<ComposerPerch bots={[{ ...bots[0]!, presence: 'offline' }]} drafting />)
    expect(poses()[0]).toBe('sleep')
  })

  it('shows a bot that cannot start in the same state in its greeting and portrait', () => {
    const bot = {
      id: 'k',
      name: 'A',
      presence: 'agent_missing',
      agentKind: 'kimi',
      followAgent: true,
    } as BotDto
    const { container } = render(<FirstDmIntro groupId="dm" bot={bot} />)
    expect(container.querySelector('canvas[data-kind=kimi]')?.getAttribute('data-action')).toBe('error')
  })
  it('keeps every agent identifiable in portraits, at the composer and across work states', () => {
    for (const kind of AGENT_KINDS) {
      const role = `agent-${kind}` as const
      const costume = roleCostume(role)
      const portrait = avatarSrc(role)
      expect(portrait).toContain(`/${kind}-idle.webp`)
      const poses = MASCOT_SCENES.map((action) => costume.scene(action, false))
      expect(new Set(poses).size).toBeGreaterThanOrEqual(6)
      for (const url of poses) expect(url).toContain(`/${kind}-`)
      expect(costume.scene('type', true)).toBe(avatarSrc(role, true))
      expect(costume.scene('sleep', false)).toContain('-sleep.webp')
      expect(costume.scene('error', false)).toContain('-error.webp')
      expect(costume.scene('ask', true)).toContain('-ask.webp')
      const view = render(
        <>
          <IpFigure kind={kind} size={24} />
          <IpPerch kind={kind} />
          <Mascot costume={costume} action="done" still />
        </>,
      )
      expect(view.container.querySelectorAll(`canvas[data-kind="${kind}"]`)).toHaveLength(3)
      expect(view.container.querySelector('.ui-mascot--still canvas')?.getAttribute('data-action')).toBe(
        'done',
      )
      expect(view.container.querySelector('img,image')).toBeNull()
      view.unmount()
    }
  })

  it('honors uploads and explicit roles, and switches the painted pose with presence', () => {
    const bot = {
      id: 'art',
      presence: 'online',
      name: 'A',
      followAgent: true,
      agentKind: 'codex',
      avatar: 'role-steps',
    } as BotDto
    const { container, rerender } = render(<BotAvatar name="A" id="art" />)
    function update(change: Partial<BotDto>) {
      act(() => useWorkspace.setState({ bots: [{ ...bot, ...change }] }))
      rerender(<BotAvatar name="A" id="art" />)
    }
    update({ presence: 'running' })
    expect(container.querySelector('canvas[data-kind=codex]')?.getAttribute('data-action')).toBe('type')
    update({ presence: 'offline' })
    expect(container.querySelector('canvas[data-kind=codex]')?.getAttribute('data-action')).toBe('sleep')
    update({ avatarUrl: '/custom.png' })
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/custom.png')
    update({ followAgent: false })
    expect(container.querySelector('[data-kind="steps"]')).toBeTruthy()
  })

  it('uses the finished drawing on a positive reaction and keeps the real state when still', () => {
    const { container, rerender } = render(<IpFigure kind="claude" size={96} interactive />)
    fireEvent.click(container.querySelector('canvas')!)
    expect(container.querySelector('canvas[data-kind=claude]')?.getAttribute('data-action')).toBe('done')
    rerender(<IpFigure kind="claude" size={96} mood="error" still />)
    expect(container.querySelector('canvas[data-kind=claude]')?.getAttribute('data-action')).toBe('error')
  })
})

it('keeps all four mentioned bots together above the group composer', () => {
  const bots = ['codex', 'gemini', 'qwen', 'copilot'].map(
    (agentKind, i) =>
      ({ id: String(i), name: agentKind, agentKind, followAgent: true, presence: 'online' }) as BotDto,
  )
  const { container } = render(<ComposerPerch bots={bots} drafting />)
  expect(Array.from(container.querySelectorAll('canvas'), (el) => el.dataset.kind)).toEqual(
    bots.map((b) => b.agentKind),
  )
})
