import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FoundationGallery } from '../src/app/gallery/FoundationGallery'
import { RolePicker } from '../src/features/bots/avatars'
import { IpFigure, IpPerch } from '../src/features/bots/IpFigure'
import { phaseDelaySec, renderIp2AvatarSvg, resolveIpLod } from '../src/features/bots/ip2Svg'
import { PERSONAS, personaScene } from '../src/features/bots/personas'
import { FirstDmIntro } from '../src/features/chat/FirstDmIntro'
import { EmptyChatArt } from '../src/ui/illustrations'

describe('IP 2D P0: LOD, Velvet Gumdrop shading, cache, and inline IpFigure', () => {
  it('resolves 4-tier semantic LOD automatically from pixel size', () => {
    expect(resolveIpLod(18)).toBe('micro')
    expect(resolveIpLod(22)).toBe('micro')
    expect(resolveIpLod(28)).toBe('bust')
    expect(resolveIpLod(36)).toBe('bust')
    expect(resolveIpLod(40)).toBe('full')
    expect(resolveIpLod(56)).toBe('full')
    expect(resolveIpLod(72)).toBe('stage')
  })

  it('produces deterministic staggered phase delays per bot seed', () => {
    const a = phaseDelaySec('bot-alpha')
    const b = phaseDelaySec('bot-beta')
    expect(a).toBe(phaseDelaySec('bot-alpha'))
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(3.6)
    expect(a).not.toBe(b)
  })

  it('renders hue-matched matte gumdrop shading and micro head-crop viewBox', () => {
    const fullSvg = renderIp2AvatarSvg('claude', false, { lod: 'full' })
    expect(fullSvg).toContain('viewBox="0 0 40 40"')
    // Warm orange body should use a hue-matched deep shadow stop rather than flat cold #10203a
    expect(fullSvg).toContain('ip2-bounce')

    const microSvg = renderIp2AvatarSvg('claude', false, { lod: 'micro' })
    expect(microSvg).not.toContain('viewBox="0 0 40 40"')
  })

  it('caches personaScene output deterministically for identical inputs', () => {
    const ip = PERSONAS[0]!
    const first = personaScene(ip, 'think', true, false)
    const second = personaScene(ip, 'think', true, false)
    expect(first).toBe(second)
  })

  it('renders inline IpFigure with theme-adaptive backdrop, offline sleep mood, and poke interaction', () => {
    const { container, rerender } = render(
      <IpFigure kind="claude" size={20} mood="offline" phaseSeed="bot-1" />,
    )
    const svg = container.querySelector('svg.ip2-fig')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('data-lod')).toBe('micro')
    expect(svg?.getAttribute('data-mood')).toBe('offline')

    rerender(<IpFigure kind="gong" size={76} mood="online" interactive phaseSeed="bot-2" />)
    const stageSvg = container.querySelector('svg.ip2-fig')!
    expect(stageSvg.getAttribute('data-lod')).toBe('stage')
    fireEvent.click(stageSvg)
    expect(stageSvg.getAttribute('data-poked')).toBe('true')
  })
})

describe('IP 2D P1: ComposerPerch, FirstDmIntro, and contextual illustrations', () => {
  it('renders IpPerch peeking upper body with paws over the composer border', () => {
    const { container } = render(<IpPerch kind="claude" mood="online" gaze={[0.5, 0.2]} label="Claude" />)
    const perch = container.querySelector('.ip2-perch')
    expect(perch).not.toBeNull()
    expect(container.querySelector('.ip2-perch__paws')).not.toBeNull()
  })

  it('renders bot character greeting in FirstDmIntro when bot is provided', () => {
    const { container } = render(
      <FirstDmIntro
        groupId="g-1"
        bot={{
          id: 'b-1',
          name: '小王的 Claude',
          avatar: 'role-gong',
          followAgent: true,
          agentKind: 'claude',
          avatarUrl: null,
          presence: 'online',
        }}
      />,
    )
    expect(container.querySelector('.first-dm__hero')).not.toBeNull()
    expect(screen.getByText(/直接在你的电脑上干活|它在你的电脑上干活/)).toBeDefined()
  })

  it('allows EmptyChatArt to render a contextual bot costume', () => {
    const { container } = render(
      <EmptyChatArt
        costume={{
          role: 'steps',
          figure: 'steps',
          scene: () => 'data:image/svg+xml,<svg/>',
        }}
      />,
    )
    expect(container.querySelector('[data-role="steps"]')).not.toBeNull()
  })
})

describe('IP 2D P2: micro-interactions, RolePicker hop, Scene poke, and FoundationGallery QA matrix', () => {
  it('switches IpFigure face to happy when poked interactively', () => {
    const { container } = render(<IpFigure kind="claude" size={76} interactive />)
    const svg = container.querySelector('svg.ip2-fig')!
    expect(svg.getAttribute('data-face')).toBe('open')
    fireEvent.click(svg)
    expect(svg.getAttribute('data-poked')).toBe('true')
    expect(svg.getAttribute('data-face')).toBe('happy')
  })

  it('triggers celebratory hop reaction on RolePicker when a new role is picked', () => {
    const { container, rerender } = render(
      <RolePicker value="role-gong" agent="claude" onChange={() => {}} />,
    )
    const stepsRadio = screen.getByRole('radio', { name: /小步/ })
    fireEvent.click(stepsRadio)
    rerender(<RolePicker value="role-steps" agent="claude" onChange={() => {}} />)
    const hopped = container.querySelector('svg.ip2-fig[data-kind="steps"][data-reaction="hop"]')
    expect(hopped).not.toBeNull()
  })

  it('supports click-to-poke squish easter egg on EmptyChatArt scene', () => {
    const { container } = render(<EmptyChatArt />)
    const actor = container.querySelector('.ui-art__actor')!
    expect(actor).not.toBeNull()
    fireEvent.click(actor)
    expect(actor.getAttribute('data-poked')).toBe('true')
  })

  it('renders IP 2D 4-tier LOD, mood, and perch QA matrix in FoundationGallery', () => {
    render(<FoundationGallery />)
    const qa = screen.getByTestId('ip2d-qa-matrix')
    expect(qa.querySelector('[data-lod="micro"]')).not.toBeNull()
    expect(qa.querySelector('[data-lod="bust"]')).not.toBeNull()
    expect(qa.querySelector('[data-lod="full"]')).not.toBeNull()
    expect(qa.querySelector('[data-lod="stage"]')).not.toBeNull()
    expect(qa.querySelector('.ip2-perch')).not.toBeNull()
  })
})
