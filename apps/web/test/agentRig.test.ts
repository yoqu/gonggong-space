import { AGENT_KINDS } from '@gonggong/protocol'
import { expect, it } from 'vitest'
import { Rig, solveArm } from '../src/features/bots/rig/motion'
import { PERSONA_KINDS } from '../src/features/home/stage/looks'
import { MASCOT_SCENES } from '../src/ui'

it('keeps both arm segments connected even when the target is out of reach or coincident', () => {
  for (const side of [-1, 1] as const) {
    for (const [x, y] of [
      [0, 0],
      [2, 9],
      [60, -30],
      [-14, 0],
    ] as const) {
      const arm = solveArm(0, 0, x, y, side, 16)
      expect(Math.hypot(arm.elbow.x, arm.elbow.y)).toBeCloseTo(16)
      expect(Math.hypot(arm.hand.x - arm.elbow.x, arm.hand.y - arm.elbow.y)).toBeCloseTo(16)
      expect(Math.hypot(arm.hand.x - x, arm.hand.y - y)).toBeCloseTo(Math.max(0, Math.hypot(x, y) - 32))
    }
  }
})

it('animates eyelids, gaze and independent wrists, then settles in a deterministic still pose', () => {
  for (const kind of ['gong', ...AGENT_KINDS, ...PERSONA_KINDS] as const) {
    const rig = new Rig(kind)
    const poses = Array.from({ length: 280 }, (_, i) => rig.step('idle', 1 / 30, false, Math.sin(i / 20), 0))
    expect(poses.some((p) => p.lid < 0.15)).toBe(true)
    expect(poses.some((p) => p.lid > 0.95)).toBe(true)
    expect(Math.max(...poses.map((p) => p.lookX))).toBeGreaterThan(0.5)
    expect(new Set(poses.map((p) => Math.round(p.right.hand.y))).size).toBeGreaterThan(6)
    const moving = rig.step('type', 1 / 60, false)
    expect(moving.work).toBeGreaterThan(0)
    expect(moving.work).toBeLessThan(1)
    for (const action of MASCOT_SCENES) {
      const p = rig.step(action, 1 / 30, true)
      expect(JSON.stringify(p)).not.toContain('null')
      expect(rig.step(action, 1, true)).toEqual(p)
    }
    expect(rig.step('sleep', 0, true).lid).toBe(0)
    expect(rig.step('done', 0, true).joy).toBe(1)
  }
})

it('gives each idle character a timed habit, released during work and reduced motion', () => {
  for (const kind of ['gong', ...AGENT_KINDS, ...PERSONA_KINDS] as const) {
    const rig = new Rig(kind)
    const cycle = Array.from({ length: 390 }, () => rig.step('idle', 1 / 30, false))
    expect(cycle.some((p) => p.habit > 0.9)).toBe(true)
    expect(cycle.some((p) => p.habit === 0)).toBe(true)
    expect(rig.step('idle', 0, true).habit).toBe(0)
    expect(rig.step('type', 0, true).habit).toBe(0)
  }
})

it('travels reversibly and keeps both hands pinned to the ledge while looking around', () => {
  for (const kind of ['gong', ...AGENT_KINDS, ...PERSONA_KINDS] as const) {
    const rig = new Rig(kind)
    rig.step('idle', 0, false)
    const halfway = rig.step('perch', 0.1, false)
    expect(halfway.travel).toBeGreaterThan(0)
    expect(rig.step('idle', 0.05, false).travel).toBeCloseTo(halfway.travel / 2)
    for (let i = 0; i < 50; i++) rig.step('perch', 1 / 60, false)
    for (const gaze of [-1, 1]) {
      const p = rig.step('perch', 0.1, false, gaze, 0.7)
      expect(p.travel).toBe(1)
      for (const { hand } of [p.left, p.right]) {
        expect(
          p.bodyY +
            Math.cos(p.turn) * hand.y * p.stretch +
            (Math.sin(p.turn) * hand.x) / Math.sqrt(p.stretch),
        ).toBeCloseTo(10)
      }
    }
    expect(rig.step('idle', 0, true).travel).toBe(0)
  }
})

it('loads the legs, clears the title, then catches the ledge before settling', async () => {
  const { vault } = await import('../src/features/bots/rig/vault')
  const at = (t: number) => vault(t, 240, 160)
  expect(at(0.12).x).toBeLessThan(0)
  expect(at(0.12).y).toBeGreaterThan(0)
  expect(at(0.44).y).toBeLessThan(-25)
  expect(at(0.6).x).toBeGreaterThan(200)
  for (const t of [0.82, 0.9, 1]) {
    expect(at(t).x).toBeCloseTo(240)
    expect(at(t).y).toBeCloseTo(160)
  }
  const rig = new Rig('claude')
  rig.step('idle', 0, false)
  const frames = Array.from({ length: 95 }, () => rig.step('perch', 1 / 120, false))
  expect(frames[10]!.stretch).toBeLessThan(0.93)
  expect(frames.some((f) => f.stretch > 1.07)).toBe(true)
  expect(frames.at(-1)!.grip).toBe(1)
})

it('brakes through a mid-air reversal without snapping velocity', () => {
  const rig = new Rig('codex')
  for (let i = 0; i < 20; i++) rig.step('perch', 1 / 60, false)
  const a = rig.step('perch', 1 / 60, false).travel
  const b = rig.step('idle', 1 / 60, false).travel
  expect(b).toBeGreaterThan(a)
  expect(b - a).toBeLessThan(1 / 60 / 0.76)
  for (let i = 0; i < 40; i++) rig.step('idle', 1 / 60, false)
  expect(rig.step('idle', 1 / 60, false).travel).toBe(0)
})

it('blends hand targets between inspection, construction and alternating keystrokes', () => {
  for (const kind of ['gong', ...AGENT_KINDS, ...PERSONA_KINDS] as const) {
    const rig = new Rig(kind)
    const inspect = rig.step('inspect', 0, false)
    expect(inspect.scan).toBe(1)
    const next = rig.step('build', 1 / 60, false)
    expect(next.scan).toBeGreaterThan(0)
    expect(next.build).toBeGreaterThan(0)
    expect(next.build).toBeLessThan(1)
    const frames = Array.from({ length: 150 }, () => rig.step('type', 1 / 60, false))
    const offsets = frames.slice(45).map((f) => f.left.hand.y - f.right.hand.y)
    expect(Math.min(...offsets)).toBeLessThan(-4)
    expect(Math.max(...offsets)).toBeGreaterThan(4)
    for (const action of ['inspect', 'build', 'coordinate', 'type', 'wait', 'raise', 'ask'] as const) {
      const fixed = rig.step(action, 0, true)
      expect(rig.step(action, 0.1, true)).toEqual(fixed)
    }
  }
})

it('keeps the wrist continuous when leaving the queue or returning from approval', () => {
  for (const kind of ['gong', ...AGENT_KINDS, ...PERSONA_KINDS] as const) {
    for (const action of ['wait', 'raise'] as const) {
      const rig = new Rig(kind)
      const before = rig.step(action, 0, false).right.hand
      const after = rig.step('inspect', 1 / 120, false).right.hand
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(3)
    }
  }
})
