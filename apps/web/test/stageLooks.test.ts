import { AGENT_KINDS, AGENT_META } from '@gonggong/protocol'
import { describe, expect, it } from 'vitest'
import { ROLES } from '../src/features/bots/avatars'
import {
  chestPaths,
  FIGURE_KINDS,
  figureOfFace,
  LOOKS,
  perchHands,
  stageIdleMotion,
} from '../src/features/home/stage/looks'

const PERSONAS = FIGURE_KINDS.filter((k) => k !== 'gong' && !(AGENT_KINDS as string[]).includes(k))

describe('stage looks (IP 2.0)', () => {
  it('has a figure for every face a bot can wear: 12 agents, 共字君 and 12 personalities', () => {
    expect(FIGURE_KINDS).toHaveLength(25)
    for (const face of Object.keys(ROLES)) {
      const kind = figureOfFace(face as keyof typeof ROLES)
      expect(LOOKS[kind], face).toBeDefined()
    }
    expect(figureOfFace('agent-claude')).toBe('claude')
    expect(figureOfFace('role-gong')).toBe('gong')
    expect(figureOfFace('role-hammock')).toBe('hammock')
  })

  it('wears the official agent mark on the chest, and no Claude spark on a personality', () => {
    for (const k of AGENT_KINDS) expect(chestPaths(k)).toEqual(AGENT_META[k].mark)
    const spark = AGENT_META.claude.mark.join()
    expect(PERSONAS).toHaveLength(12)
    for (const k of PERSONAS) expect(chestPaths(k).join()).not.toContain(spark)
  })

  it('dresses 共字君 in brand blue with a white 共 and an amber orb', () => {
    expect(LOOKS.gong.body).toBe('#3b7bff')
    expect(LOOKS.gong.wear).toContain('orb')
    expect(LOOKS.gong.cheeks).toBe(true)
    expect(chestPaths('gong').length).toBeGreaterThan(0)
  })

  it('keeps the red antenna on 哨兵 only', () => {
    expect(LOOKS.sentry.wear).toContain('antenna')
    expect(LOOKS.pi.wear).not.toContain('antenna')
  })

  it('perches each character its own way, with a rest pose under reduced motion', () => {
    const rests = new Set(FIGURE_KINDS.map((k) => JSON.stringify(LOOKS[k].perch)))
    expect(rests.size).toBe(25)
    for (const k of FIGURE_KINDS) {
      const rest = perchHands(k, null)
      // Both gloves stay over the composer's edge or above it, never hidden below it.
      expect(rest[1], k).toBeLessThanOrEqual(-0.3)
      expect(rest[3], k).toBeLessThanOrEqual(-0.3)
      expect(perchHands(k, null)).toEqual(rest)
      const moved = Array.from({ length: 200 }, (_, i) => perchHands(k, i * 0.05)).some(
        (h) => JSON.stringify(h) !== JSON.stringify(rest),
      )
      expect(moved, k).toBe(true)
    }
  })
  it('never covers the eyes with a glove, and keeps a glove on the head outside it', () => {
    for (const k of FIGURE_KINDS)
      for (let i = 0; i < 400; i++) {
        const [lx, ly, rx, ry] = perchHands(k, i * 0.03)
        for (const [x, y] of [
          [lx, ly],
          [rx, ry],
        ] as const) {
          const onEye = Math.abs(Math.abs(x) - 0.15) < 0.14 && Math.abs(y + 0.73) < 0.14
          expect(onEye, `${k} at ${i * 0.03}s`).toBe(false)
          if (y < -0.85) expect(Math.abs(x), `${k} glove on the crown`).toBeGreaterThanOrEqual(0.44)
        }
      }
  })

  it('leans 灰度 over the composer', () => {
    expect(LOOKS.compass.perch.tilt).toBeLessThan(0)
  })

  it('gives all 25 figures coherent motion temperament with calm reduced-motion fallback', () => {
    const idleTypes = new Set<string>()
    for (const k of FIGURE_KINDS) {
      const { temperament } = LOOKS[k]
      idleTypes.add(temperament.idle)
      expect(temperament.tempo, k).toBeGreaterThanOrEqual(0.75)
      expect(temperament.tempo, k).toBeLessThanOrEqual(1.5)
      expect(temperament.elasticity, k).toBeGreaterThanOrEqual(0.5)
      expect(temperament.elasticity, k).toBeLessThanOrEqual(1.5)
      expect(temperament.restHands, k).toHaveLength(4)
      const rest = stageIdleMotion(k, null, 0)
      expect(rest.bob, k).toBe(0)
      expect(rest.squash, k).toBe(1)
      expect(rest.arm, k).toBe(0)
    }
    expect(idleTypes.size).toBeGreaterThanOrEqual(6)
    expect(stageIdleMotion('gong', 600, 0).bob).not.toBe(0)
  })
})
