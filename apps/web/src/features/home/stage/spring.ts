/** A damped spring toward `to`, stepped by the stage's clock (semi-implicit Euler, stable at the clamped dt). */
export interface Spring {
  x: number
  v: number
  to: number
  k: number
  c: number
}

/** Stiffness and damping matching the motion tokens: snappy and smooth settle without overshoot, bouncy overshoots once. */
export const TUNE = {
  snappy: [320, 36],
  smooth: [210, 29],
  interactive: [520, 46],
  bouncy: [300, 17],
  soft: [90, 14],
} as const satisfies Record<string, readonly [number, number]>

export const spring = (x: number, tune: readonly [number, number] = TUNE.snappy): Spring => ({
  x,
  v: 0,
  to: x,
  k: tune[0],
  c: tune[1],
})

export function step(s: Spring, dt: number) {
  s.v += (-s.k * (s.x - s.to) - s.c * s.v) * dt
  s.x += s.v * dt
}

export const settled = (s: Spring) => Math.abs(s.x - s.to) < 0.002 && Math.abs(s.v) < 0.002

export function snap(s: Spring, x = s.to) {
  s.x = x
  s.to = x
  s.v = 0
}
