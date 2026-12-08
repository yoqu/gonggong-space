import { chestPaths, type FigureKind, LOOKS, type Look, type WearKey } from '../home/stage/looks'
import type { Face } from './personaModel'

/*
 * IP 2.0 SVG renderer (docs/brand/ip-v2): single high-craft vector engine for all 25 matte gumdrop characters
 * across avatars, bot role pickers, 14-action mascot scenes, and the website. Shares colors, wear lists, chest
 * marks and character temperaments with `home/stage/looks.ts` so canvas, SVG, and 3D never drift.
 */

const INK = '#10203a'
const WHITE = '#fff'
const EDGE = 'rgba(16,32,58,.15)'

const f = (n: number) => Number(n.toFixed(2))

/** Soft gumdrop silhouette around bottom-centre `(0, 0)` (y grows down). */
export function gumdropPath(w: number, h: number): string {
  return (
    `M${f(-0.4 * w)} 0L${f(0.4 * w)} 0` +
    `Q${f(0.5 * w)} 0 ${f(0.5 * w)} ${f(-0.14 * h)}` +
    `C${f(0.52 * w)} ${f(-0.6 * h)} ${f(0.36 * w)} ${f(-h)} 0 ${f(-h)}` +
    `C${f(-0.36 * w)} ${f(-h)} ${f(-0.52 * w)} ${f(-0.6 * h)} ${f(-0.5 * w)} ${f(-0.14 * h)}` +
    `Q${f(-0.5 * w)} 0 ${f(-0.4 * w)} 0Z`
  )
}

function luma(hex: string): number {
  const h = hex.replace('#', '')
  if (h.length !== 6) return 180
  return (
    0.299 * Number.parseInt(h.slice(0, 2), 16) +
    0.587 * Number.parseInt(h.slice(2, 4), 16) +
    0.114 * Number.parseInt(h.slice(4, 6), 16)
  )
}

/** Mixes hex color `a` toward white (`mixWhite` in 0..1) for soft pastel avatar backdrops. */
function tintHex(hex: string, mixWhite: number): string {
  const h = hex.replace('#', '')
  if (h.length !== 6) return '#eef3ff'
  const ch = (i: number) => {
    const v = Number.parseInt(h.slice(i, i + 2), 16)
    return Math.round(v * (1 - mixWhite) + 255 * mixWhite)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(0)}${ch(2)}${ch(4)}`
}

/** Darkens a hex color slightly (`factor` in 0..1) for secondary tones. */
export function shadeHex(hex: string, factor: number): string {
  const h = hex.replace('#', '')
  if (h.length !== 6) return hex
  const ch = (i: number) => {
    const v = Number.parseInt(h.slice(i, i + 2), 16)
    return Math.max(0, Math.round(v * (1 - factor)))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(0)}${ch(2)}${ch(4)}`
}

/**
 * Hue-matched deeper shadow tone: darkens while slightly boosting saturation so warm gumdrops
 * (coral, amber, pink) shade into rich caramel/berry instead of muddy cold grey.
 */
export function deepenHex(hex: string, factor = 0.42): string {
  const h = hex.replace('#', '')
  if (h.length !== 6) return '#10203a'
  const r = Number.parseInt(h.slice(0, 2), 16)
  const g = Number.parseInt(h.slice(2, 4), 16)
  const b = Number.parseInt(h.slice(4, 6), 16)
  const avg = (r + g + b) / 3
  const sat = (c: number) => Math.min(255, Math.max(0, Math.round((c + (c - avg) * 0.22) * (1 - factor))))
  return `#${[sat(r), sat(g), sat(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** Softly brightens a hex color toward warm white for lower-edge subsurface bounce light. */
export function brightenHex(hex: string, factor = 0.34): string {
  const h = hex.replace('#', '')
  if (h.length !== 6) return '#ffffff'
  const ch = (i: number, target: number) => {
    const v = Number.parseInt(h.slice(i, i + 2), 16)
    return Math.min(255, Math.round(v + (target - v) * factor))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(0, 255)}${ch(2, 250)}${ch(4, 245)}`
}

export type IpLod = 'auto' | 'micro' | 'bust' | 'full' | 'stage'
export type ResolvedIpLod = Exclude<IpLod, 'auto'>
export type IpMood = 'online' | 'running' | 'offline' | 'error' | 'awaiting'

/** Maps rendered CSS pixel size to semantic detail tier so tiny avatars stay crisp and heroes stay rich. */
export function resolveIpLod(size: number, lod: IpLod = 'auto'): ResolvedIpLod {
  if (lod !== 'auto') return lod
  if (size <= 22) return 'micro'
  if (size <= 36) return 'bust'
  if (size <= 64) return 'full'
  return 'stage'
}

/** Deterministic negative animation phase offset (0..3.6s) so parallel bots never blink or breathe in unison. */
export function phaseDelaySec(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Number((((h >>> 0) % 360) / 100).toFixed(2))
}

const strokeAttr = (c: string, sw: number) =>
  `fill="none" stroke="${c}" stroke-width="${f(sw)}" stroke-linecap="round" stroke-linejoin="round"`

const fillEdgeAttr = (fill: string, w: number) =>
  `fill="${fill}" stroke="${EDGE}" stroke-width="${f(Math.max(0.42, w * 0.015))}" stroke-linecap="round" stroke-linejoin="round"`

const roundRect = (x: number, y: number, rw: number, rh: number, r: number, attrs: string) =>
  `<rect x="${f(x - rw / 2)}" y="${f(y - rh / 2)}" width="${f(rw)}" height="${f(rh)}" rx="${f(r)}" ${attrs}/>`

const starPath = (x: number, y: number, r: number) => {
  const k = r * 0.28
  return (
    `M${f(x)} ${f(y - r)}Q${f(x + k)} ${f(y - k)} ${f(x + r)} ${f(y)}` +
    `Q${f(x + k)} ${f(y + k)} ${f(x)} ${f(y + r)}` +
    `Q${f(x - k)} ${f(y + k)} ${f(x - r)} ${f(y)}` +
    `Q${f(x - k)} ${f(y - k)} ${f(x)} ${f(y - r)}Z`
  )
}

const cloudSvg = (x: number, y: number, r: number, attrs: string) =>
  `<g ${attrs}><circle cx="${f(x - r * 0.92)}" cy="${f(y)}" r="${f(r * 0.74)}"/><circle cx="${f(x)}" cy="${f(y - r * 0.34)}" r="${f(r)}"/><circle cx="${f(x + r * 0.92)}" cy="${f(y)}" r="${f(r * 0.74)}"/></g>`

const badgeSvg = (w: number, h: number, inner: (x: number, y: number, r: number) => string) => {
  const x = 0.25 * w
  const y = -0.5 * h
  const r = 0.1 * w
  return (
    `<circle cx="${f(x)}" cy="${f(y + 0.01 * w)}" r="${f(r)}" fill="rgba(16,32,58,.12)"/>` +
    `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" ${fillEdgeAttr(WHITE, w)}/>` +
    inner(x, y, r)
  )
}

const bandSvg = (w: number, h: number, fill: string, y = -0.49 * h) =>
  roundRect(0, y + 0.012 * h, 0.98 * w, 0.125 * h, 0.062 * h, 'fill="rgba(16,32,58,.1)"') +
  roundRect(0, y, 0.98 * w, 0.13 * h, 0.065 * h, fillEdgeAttr(fill, w)) +
  `<path d="M${f(-0.34 * w)} ${f(y - 0.025 * h)}Q0 ${f(y + 0.01 * h)} ${f(0.34 * w)} ${f(y - 0.025 * h)}" ${strokeAttr('rgba(255,255,255,.32)', Math.max(0.45, w * 0.015))}/>`

const LAYER: Partial<Record<WearKey, 'back' | 'over'>> = {
  tuft: 'back',
  crown: 'back',
  feathers: 'back',
  sprout: 'back',
  beads: 'back',
  antenna: 'back',
  compass: 'back',
  hood: 'over',
  helmet: 'over',
  earPods: 'over',
  goggles: 'over',
  scarf: 'over',
  cloudScarf: 'over',
  collar: 'over',
  coil: 'over',
  headphones: 'over',
}

function renderWearItem(key: WearKey, w: number, h: number): string {
  const lw = (k: number) => Math.max(0.5, w * k)
  switch (key) {
    case 'led':
      return (
        `<g class="ip2-w-led ip2-pulse">` +
        `<circle cx="${f(0.24 * w)}" cy="${f(-0.62 * h)}" r="${f(0.056 * w)}" fill="rgba(74,222,128,.28)"/>` +
        `<circle cx="${f(0.24 * w)}" cy="${f(-0.62 * h)}" r="${f(0.032 * w)}" fill="#4ade80"/></g>`
      )
    case 'statusDot':
      return (
        `<g class="ip2-w-dot ip2-pulse">` +
        `<circle cx="${f(0.35 * w)}" cy="${f(-1.0 * h)}" r="${f(0.075 * w)}" fill="rgba(94,234,212,.25)"/>` +
        `<circle cx="${f(0.35 * w)}" cy="${f(-1.0 * h)}" r="${f(0.044 * w)}" fill="#5eead4"/>` +
        `<circle cx="${f(0.338 * w)}" cy="${f(-1.015 * h)}" r="${f(0.015 * w)}" fill="#d8fff9"/></g>`
      )
    case 'tuft':
      return (
        `<g class="ip2-w-tuft ip2-sway">` +
        `<path d="M${f(-0.15 * w)} ${f(-0.94 * h)}Q${f(-0.18 * w)} ${f(-1.08 * h)} ${f(-0.07 * w)} ${f(-1.06 * h)}Q0 ${f(-1.17 * h)} ${f(0.08 * w)} ${f(-1.06 * h)}Q${f(0.18 * w)} ${f(-1.08 * h)} ${f(0.15 * w)} ${f(-0.94 * h)}Z" fill="#f59a32" stroke="rgba(16,32,58,.1)" stroke-width="${f(lw(0.014))}"/>` +
        `<path d="M${f(-0.06 * w)} ${f(-0.97 * h)}Q0 ${f(-1.11 * h)} ${f(0.06 * w)} ${f(-0.97 * h)}Z" fill="#ffbe62" opacity=".75"/></g>`
      )
    case 'earPods':
      return (
        '<g class="ip2-w-earpods">' +
        [-1, 1]
          .map(
            (s) =>
              roundRect(s * 0.47 * w, -0.73 * h, 0.12 * w, 0.23 * w, 0.06 * w, fillEdgeAttr('#cbc2ff', w)) +
              roundRect(s * 0.47 * w, -0.73 * h, 0.048 * w, 0.125 * w, 0.024 * w, 'fill="#8f7eff"') +
              `<circle cx="${f(s * 0.47 * w)}" cy="${f(-0.77 * h)}" r="${f(0.016 * w)}" fill="#5eead4"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'sparkles':
      return (
        `<g class="ip2-w-sparkles ip2-twinkle">` +
        `<path d="${starPath(0.47 * w, -1.04 * h, 0.11 * w)}" fill="#7ea9ff"/>` +
        `<path d="${starPath(0.47 * w, -1.04 * h, 0.055 * w)}" fill="#dce9ff"/>` +
        `<path d="${starPath(0.6 * w, -0.87 * h, 0.058 * w)}" fill="#9bbdff"/></g>`
      )
    case 'hood':
      return (
        '<g class="ip2-w-hood">' +
        `<path d="M${f(-0.52 * w)} ${f(-0.42 * h)}C${f(-0.6 * w)} ${f(-0.92 * h)} ${f(-0.34 * w)} ${f(-1.12 * h)} 0 ${f(-1.12 * h)}C${f(0.34 * w)} ${f(-1.12 * h)} ${f(0.6 * w)} ${f(-0.92 * h)} ${f(0.52 * w)} ${f(-0.42 * h)}Q0 ${f(-0.52 * h)} ${f(-0.52 * w)} ${f(-0.42 * h)}Z" fill="#f5f7fb" stroke="#c7d2e2" stroke-width="${f(lw(0.026))}"/>` +
        `<path d="M${f(-0.44 * w)} ${f(-0.48 * h)}C${f(-0.48 * w)} ${f(-0.88 * h)} ${f(-0.26 * w)} ${f(-1.05 * h)} 0 ${f(-1.05 * h)}C${f(0.26 * w)} ${f(-1.05 * h)} ${f(0.48 * w)} ${f(-0.88 * h)} ${f(0.44 * w)} ${f(-0.48 * h)}" ${strokeAttr('rgba(148,163,184,.28)', lw(0.018))}/>` +
        `<ellipse cx="0" cy="${f(-0.71 * h)}" rx="${f(0.37 * w)}" ry="${f(0.255 * h)}" fill="#33b4a6" stroke="#dce4f0" stroke-width="${f(lw(0.052))}"/>` +
        `<path d="M${f(-0.32 * w)} ${f(-0.77 * h)}A${f(0.35 * w)} ${f(0.24 * h)} 0 0 1 ${f(0.32 * w)} ${f(-0.77 * h)}A${f(0.35 * w)} ${f(0.18 * h)} 0 0 0 ${f(-0.32 * w)} ${f(-0.77 * h)}Z" fill="rgba(16,32,58,.14)"/>` +
        [-1, 1]
          .map(
            (s) =>
              `<path d="M${f(s * 0.25 * w)} ${f(-0.47 * h)}Q${f(s * 0.27 * w)} ${f(-0.42 * h)} ${f(s * 0.27 * w)} ${f(-0.36 * h)}" ${strokeAttr(WHITE, lw(0.028))}/>` +
              `<ellipse cx="${f(s * 0.27 * w)}" cy="${f(-0.35 * h)}" rx="${f(0.028 * w)}" ry="${f(0.034 * w)}" fill="#6c4dff"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'cube': {
      const x = 0.58 * w
      const y = -0.88 * h
      const sz = 0.19 * w
      return (
        `<g class="ip2-w-cube ip2-float">` +
        roundRect(x + 0.012 * w, y + 0.016 * w, sz, sz, 0.04 * w, 'fill="rgba(16,32,58,.12)"') +
        roundRect(x, y, sz, sz, 0.04 * w, `fill="${WHITE}" stroke="#7b8798" stroke-width="${f(lw(0.022))}"`) +
        `<path d="M${f(x - sz * 0.36)} ${f(y - sz * 0.34)}H${f(x + sz * 0.36)}" ${strokeAttr('rgba(148,163,184,.35)', lw(0.014))}/>` +
        `<circle cx="${f(x - 0.034 * w)}" cy="${f(y - 0.01 * w)}" r="${f(0.015 * w)}" fill="${INK}"/>` +
        `<circle cx="${f(x + 0.034 * w)}" cy="${f(y - 0.01 * w)}" r="${f(0.015 * w)}" fill="${INK}"/>` +
        `<path d="M${f(x - 0.022 * w)} ${f(y + 0.025 * w)}Q${f(x)} ${f(y + 0.045 * w)} ${f(x + 0.022 * w)} ${f(y + 0.025 * w)}" ${strokeAttr(INK, lw(0.013))}/></g>`
      )
    }
    case 'wave':
      return (
        `<g class="ip2-w-wave">` +
        `<path d="M${f(-0.34 * w)} ${f(-0.89 * h)}Q${f(-0.08 * w)} ${f(-1.17 * h)} ${f(0.35 * w)} ${f(-0.94 * h)}Q${f(0.22 * w)} ${f(-0.9 * h)} ${f(0.11 * w)} ${f(-0.97 * h)}Q${f(-0.06 * w)} ${f(-0.86 * h)} ${f(-0.34 * w)} ${f(-0.89 * h)}Z" fill="#7fc3ff"/>` +
        `<path d="M${f(-0.22 * w)} ${f(-0.94 * h)}Q${f(-0.02 * w)} ${f(-1.08 * h)} ${f(0.22 * w)} ${f(-0.98 * h)}" ${strokeAttr('#d5eeff', lw(0.022))}/>` +
        `<g class="ip2-w-bubbles ip2-float">` +
        `<circle cx="${f(0.43 * w)}" cy="${f(-1.03 * h)}" r="${f(0.036 * w)}" fill="rgba(186,225,255,.35)" stroke="#7fc3ff" stroke-width="${f(lw(0.02))}"/>` +
        `<circle cx="${f(0.51 * w)}" cy="${f(-1.14 * h)}" r="${f(0.05 * w)}" fill="rgba(186,225,255,.3)" stroke="#7fc3ff" stroke-width="${f(lw(0.02))}"/></g></g>`
      )
    case 'halo':
      return (
        `<g class="ip2-w-halo ip2-float">` +
        `<ellipse cx="0" cy="${f(-1.12 * h)}" rx="${f(0.27 * w)}" ry="${f(0.075 * w)}" transform="rotate(-13 0 ${f(-1.12 * h)})" ${strokeAttr('rgba(185,168,255,.32)', lw(0.082))}/>` +
        `<ellipse cx="0" cy="${f(-1.12 * h)}" rx="${f(0.27 * w)}" ry="${f(0.075 * w)}" transform="rotate(-13 0 ${f(-1.12 * h)})" ${strokeAttr('#b9a8ff', lw(0.044))}/>` +
        `<ellipse cx="0" cy="${f(-1.12 * h)}" rx="${f(0.27 * w)}" ry="${f(0.075 * w)}" transform="rotate(-13 0 ${f(-1.12 * h)})" ${strokeAttr('#e5dcff', lw(0.016))}/></g>`
      )
    case 'crown':
      return (
        `<g class="ip2-w-crown ip2-sway">` +
        `<path d="M${f(-0.22 * w)} ${f(-0.93 * h)}L${f(-0.2 * w)} ${f(-1.12 * h)}Q${f(-0.18 * w)} ${f(-1.14 * h)} ${f(-0.14 * w)} ${f(-1.1 * h)}L${f(-0.07 * w)} ${f(-1.01 * h)}L0 ${f(-1.17 * h)}L${f(0.07 * w)} ${f(-1.01 * h)}L${f(0.14 * w)} ${f(-1.1 * h)}Q${f(0.18 * w)} ${f(-1.14 * h)} ${f(0.2 * w)} ${f(-1.12 * h)}L${f(0.22 * w)} ${f(-0.93 * h)}Z" fill="#95c4ff" stroke="#6aa5f5" stroke-width="${f(lw(0.018))}" stroke-linejoin="round"/>` +
        `<path d="M${f(-0.2 * w)} ${f(-0.95 * h)}Q0 ${f(-0.99 * h)} ${f(0.2 * w)} ${f(-0.95 * h)}" ${strokeAttr('#dcebff', lw(0.024))}/>` +
        `<circle cx="${f(-0.19 * w)}" cy="${f(-1.13 * h)}" r="${f(0.022 * w)}" fill="#dcebff"/>` +
        `<circle cx="0" cy="${f(-1.18 * h)}" r="${f(0.026 * w)}" fill="#dcebff"/>` +
        `<circle cx="${f(0.19 * w)}" cy="${f(-1.13 * h)}" r="${f(0.022 * w)}" fill="#dcebff"/></g>`
      )
    case 'moon': {
      const x = 0.35 * w
      const y = -1.01 * h
      const r = 0.115 * w
      return (
        `<g class="ip2-w-moon ip2-float">` +
        `<circle cx="${f(x - 0.01 * w)}" cy="${f(y)}" r="${f(r * 1.28)}" fill="rgba(255,201,60,.16)"/>` +
        `<path d="M${f(x + r * 0.12)} ${f(y - r * 0.99)}A${f(r)} ${f(r)} 0 1 0 ${f(x + r * 0.96)} ${f(y + r * 0.28)}A${f(r * 0.82)} ${f(r * 0.82)} 0 0 1 ${f(x + r * 0.12)} ${f(y - r * 0.99)}Z" fill="#ffc93c"/>` +
        `<path d="${starPath(x + 0.08 * w, y - 0.06 * w, 0.036 * w)}" fill="#ffe89e"/></g>`
      )
    }
    case 'feathers':
      return (
        `<g class="ip2-w-feathers ip2-sway" fill="${WHITE}" stroke="rgba(16,32,58,.24)" stroke-width="${f(lw(0.015))}">` +
        (
          [
            [-0.075, -1.02, -28],
            [0, -1.07, 0],
            [0.075, -1.02, 28],
          ] as const
        )
          .map(
            ([x, y, deg]) =>
              `<ellipse cx="${f(x * w)}" cy="${f(y * h)}" rx="${f(0.036 * w)}" ry="${f(0.092 * w)}" transform="rotate(${deg} ${f(x * w)} ${f(y * h)})"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'goggles':
      return (
        '<g class="ip2-w-goggles">' +
        `<path d="M${f(-0.42 * w)} ${f(-0.88 * h)}Q0 ${f(-0.99 * h)} ${f(0.42 * w)} ${f(-0.88 * h)}" ${strokeAttr('#3c95cc', lw(0.052))}/>` +
        [-1, 1]
          .map(
            (s) =>
              `<circle cx="${f(s * 0.14 * w)}" cy="${f(-0.93 * h)}" r="${f(0.102 * w)}" fill="#b9e6ff" stroke="#469fd6" stroke-width="${f(lw(0.036))}"/>` +
              `<path d="M${f(s * 0.14 * w - 0.045 * w)} ${f(-0.96 * h)}L${f(s * 0.14 * w + 0.025 * w)} ${f(-0.905 * h)}" ${strokeAttr('rgba(255,255,255,.72)', lw(0.02))}/>`,
          )
          .join('') +
        '</g>'
      )
    case 'scarf':
      return (
        '<g class="ip2-w-scarf">' +
        `<path class="ip2-w-scarf-tail" d="M${f(0.3 * w)} ${f(-0.49 * h)}Q${f(0.5 * w)} ${f(-0.47 * h)} ${f(0.62 * w)} ${f(-0.39 * h)}L${f(0.54 * w)} ${f(-0.37 * h)}L${f(0.56 * w)} ${f(-0.32 * h)}Q${f(0.44 * w)} ${f(-0.39 * h)} ${f(0.28 * w)} ${f(-0.41 * h)}Z" ${fillEdgeAttr('#5eb2e6', w)}/>` +
        bandSvg(w, h, '#7cc8f2') +
        roundRect(0.28 * w, -0.49 * h, 0.11 * w, 0.135 * h, 0.045 * w, fillEdgeAttr('#65b8ea', w)) +
        '</g>'
      )
    case 'orb': {
      const y = -1.14 * h
      return (
        `<g class="ip2-w-orb ip2-float">` +
        `<circle cx="0" cy="${f(y)}" r="${f(0.155 * w)}" fill="rgba(255,178,36,.16)"/>` +
        `<circle cx="0" cy="${f(y)}" r="${f(0.115 * w)}" fill="rgba(255,178,36,.28)"/>` +
        `<circle cx="0" cy="${f(y)}" r="${f(0.08 * w)}" fill="#ffb224"/>` +
        `<circle cx="${f(-0.024 * w)}" cy="${f(y - 0.024 * w)}" r="${f(0.026 * w)}" fill="#ffe49c" opacity=".82"/></g>`
      )
    }
    case 'cloudScarf':
      return (
        '<g class="ip2-w-cloudScarf">' +
        `<path class="ip2-w-scarf-tail" d="M${f(-0.31 * w)} ${f(-0.49 * h)}Q${f(-0.54 * w)} ${f(-0.46 * h)} ${f(-0.62 * w)} ${f(-0.36 * h)}L${f(-0.48 * w)} ${f(-0.34 * h)}Q${f(-0.43 * w)} ${f(-0.41 * h)} ${f(-0.27 * w)} ${f(-0.42 * h)}Z" ${fillEdgeAttr('#9fa9ff', w)}/>` +
        bandSvg(w, h, '#b5beff') +
        [-0.25, 0.03, 0.28].map((x) => cloudSvg(x * w, -0.49 * h, 0.044 * w, `fill="${WHITE}"`)).join('') +
        '</g>'
      )
    case 'thought':
      return (
        `<g class="ip2-w-thought ip2-float" fill="${WHITE}" stroke="#7a8bff" stroke-width="${f(lw(0.024))}">` +
        `<circle cx="${f(0.28 * w)}" cy="${f(-1.01 * h)}" r="${f(0.026 * w)}"/>` +
        `<circle cx="${f(0.35 * w)}" cy="${f(-1.08 * h)}" r="${f(0.036 * w)}"/>` +
        cloudSvg(0.45 * w, -1.17 * h, 0.068 * w, '') +
        '</g>'
      )
    case 'braces':
      return (
        '<g class="ip2-w-braces">' +
        [-1, 1]
          .map((s) => {
            const x = s * 0.54 * w
            const k = -s * 0.072 * w
            const d =
              `M${f(x + k)} ${f(-0.92 * h)}Q${f(x)} ${f(-0.92 * h)} ${f(x)} ${f(-0.85 * h)}` +
              `L${f(x)} ${f(-0.79 * h)}Q${f(x)} ${f(-0.75 * h)} ${f(x - k * 0.72)} ${f(-0.75 * h)}` +
              `Q${f(x)} ${f(-0.75 * h)} ${f(x)} ${f(-0.71 * h)}L${f(x)} ${f(-0.65 * h)}` +
              `Q${f(x)} ${f(-0.58 * h)} ${f(x + k)} ${f(-0.58 * h)}`
            return (
              `<path d="${d}" ${strokeAttr('#4d5768', lw(0.082))}/>` +
              `<path d="${d}" ${strokeAttr(WHITE, lw(0.048))}/>`
            )
          })
          .join('') +
        '</g>'
      )
    case 'headphones':
      return (
        '<g class="ip2-w-headphones">' +
        `<path d="M${f(-0.5 * w)} ${f(-0.72 * h)}A${f(0.5 * w)} ${f(0.4 * h)} 0 0 1 ${f(0.5 * w)} ${f(-0.72 * h)}" ${strokeAttr('rgba(16,32,58,.24)', lw(0.095))}/>` +
        `<path d="M${f(-0.5 * w)} ${f(-0.72 * h)}A${f(0.5 * w)} ${f(0.4 * h)} 0 0 1 ${f(0.5 * w)} ${f(-0.72 * h)}" ${strokeAttr(WHITE, lw(0.065))}/>` +
        `<path d="M${f(-0.22 * w)} ${f(-1.07 * h)}A${f(0.42 * w)} ${f(0.34 * h)} 0 0 1 ${f(0.22 * w)} ${f(-1.07 * h)}" ${strokeAttr('#d5dce8', lw(0.04))}/>` +
        [-1, 1]
          .map(
            (s) =>
              roundRect(
                s * 0.5 * w,
                -0.7 * h,
                0.155 * w,
                0.265 * w,
                0.072 * w,
                `fill="${WHITE}" stroke="rgba(16,32,58,.22)" stroke-width="${f(lw(0.02))}"`,
              ) +
              roundRect(s * 0.45 * w, -0.7 * h, 0.055 * w, 0.19 * w, 0.028 * w, 'fill="#d8dfe9"') +
              roundRect(s * 0.535 * w, -0.7 * h, 0.032 * w, 0.13 * w, 0.016 * w, 'fill="#eef2f8"'),
          )
          .join('') +
        '</g>'
      )
    case 'flame':
      return (
        '<g class="ip2-w-flame">' +
        badgeSvg(
          w,
          h,
          (x, y, r) =>
            `<path d="M${f(x)} ${f(y - r * 0.72)}Q${f(x + r * 0.65)} ${f(y - r * 0.05)} ${f(x + r * 0.36)} ${f(y + r * 0.52)}Q${f(x)} ${f(y + r * 0.8)} ${f(x - r * 0.36)} ${f(y + r * 0.52)}Q${f(x - r * 0.62)} ${f(y)} ${f(x)} ${f(y - r * 0.72)}Z" fill="#ff6a2a"/>` +
            `<path d="M${f(x)} ${f(y - r * 0.24)}Q${f(x + r * 0.3)} ${f(y + r * 0.15)} ${f(x)} ${f(y + r * 0.52)}Q${f(x - r * 0.3)} ${f(y + r * 0.15)} ${f(x)} ${f(y - r * 0.24)}Z" fill="#ffd25a"/>`,
        ) +
        '</g>'
      )
    case 'sprout':
      return (
        `<g class="ip2-w-sprout ip2-sway">` +
        `<path d="M0 ${f(-0.96 * h)}L0 ${f(-1.04 * h)}" ${strokeAttr('#2f8a1f', lw(0.032))}/>` +
        (
          [
            [-48, 0.125],
            [0, 0.138],
            [48, 0.125],
          ] as const
        )
          .map(([deg, len]) => {
            const by = -1.01 * h
            const tipY = by - len * 1.9 * w
            const midY = by - len * 0.95 * w
            return (
              `<g transform="rotate(${deg} 0 ${f(by)})">` +
              `<path d="M0 ${f(by)}C${f(-0.08 * w)} ${f(midY)} ${f(-0.045 * w)} ${f(tipY + 0.04 * w)} 0 ${f(tipY)}C${f(0.045 * w)} ${f(tipY + 0.04 * w)} ${f(0.08 * w)} ${f(midY)} 0 ${f(by)}Z" fill="#6be34a" stroke="#2f8a1f" stroke-width="${f(lw(0.02))}" stroke-linejoin="round"/>` +
              `<path d="M0 ${f(by - 0.015 * w)}L0 ${f(tipY + 0.045 * w)}" ${strokeAttr('#2f8a1f', lw(0.012))} opacity=".55"/></g>`
            )
          })
          .join('') +
        '</g>'
      )
    case 'sakura': {
      const x = -0.24 * w
      const y = -0.96 * h
      const leaves = [-2.5, 2.55]
        .map((a) => {
          const lx = x + Math.cos(a) * 0.095 * w
          const ly = y + Math.sin(a) * 0.065 * w
          return `<ellipse cx="${f(lx)}" cy="${f(ly)}" rx="${f(0.048 * w)}" ry="${f(0.024 * w)}" transform="rotate(${f((a * 180) / Math.PI)} ${f(lx)} ${f(ly)})" fill="#77cf62"/>`
        })
        .join('')
      const petals = Array.from({ length: 5 }, (_, i) => {
        const a = (i / 5) * Math.PI * 2 - Math.PI / 2
        const px = x + Math.cos(a) * 0.052 * w
        const py = y + Math.sin(a) * 0.052 * w
        return `<ellipse cx="${f(px)}" cy="${f(py)}" rx="${f(0.045 * w)}" ry="${f(0.036 * w)}" transform="rotate(${f((a * 180) / Math.PI)} ${f(px)} ${f(py)})" fill="#ffd6e5" stroke="#f092b8" stroke-width="${f(lw(0.012))}"/>`
      }).join('')
      return (
        `<circle cx="${f(0.29 * w)}" cy="${f(-0.6 * h)}" r="${f(0.014 * w)}" fill="#b8456f"/>` +
        `<g class="ip2-w-sakura ip2-sway">${leaves}${petals}` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(0.026 * w)}" fill="#ffc93c"/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(0.011 * w)}" fill="#fff2b2"/></g>`
      )
    }
    case 'collar':
      // Delicate Peter Pan scalloped neckline collar hugging beneath the chin with a tiny pastel ribbon knot.
      return (
        '<g class="ip2-w-collar">' +
        `<path d="M0 ${f(-0.5 * h)}C${f(-0.07 * w)} ${f(-0.39 * h)} ${f(-0.27 * w)} ${f(-0.39 * h)} ${f(-0.35 * w)} ${f(-0.48 * h)}Q${f(-0.18 * w)} ${f(-0.52 * h)} 0 ${f(-0.5 * h)}Z" ${fillEdgeAttr(WHITE, w)}/>` +
        `<path d="M0 ${f(-0.5 * h)}C${f(0.07 * w)} ${f(-0.39 * h)} ${f(0.27 * w)} ${f(-0.39 * h)} ${f(0.35 * w)} ${f(-0.48 * h)}Q${f(0.18 * w)} ${f(-0.52 * h)} 0 ${f(-0.5 * h)}Z" ${fillEdgeAttr(WHITE, w)}/>` +
        `<path d="M${f(-0.06 * w)} ${f(-0.47 * h)}L0 ${f(-0.49 * h)}L${f(0.06 * w)} ${f(-0.47 * h)}" ${strokeAttr('#f08cb6', lw(0.022))}/>` +
        `<circle cx="0" cy="${f(-0.49 * h)}" r="${f(0.03 * w)}" fill="#f6a8c6" stroke="rgba(16,32,58,.12)" stroke-width="${f(lw(0.012))}"/></g>`
      )
    case 'clipboard': {
      const x = 0.25 * w
      const y = -0.5 * h
      return (
        '<g class="ip2-w-clipboard">' +
        roundRect(x, y + 0.01 * w, 0.19 * w, 0.23 * w, 0.032 * w, 'fill="rgba(16,32,58,.12)"') +
        roundRect(x, y, 0.19 * w, 0.23 * w, 0.032 * w, fillEdgeAttr('#ffd27a', w)) +
        roundRect(x, y + 0.012 * w, 0.14 * w, 0.168 * w, 0.018 * w, `fill="${WHITE}"`) +
        roundRect(x, y - 0.098 * w, 0.08 * w, 0.038 * w, 0.016 * w, 'fill="#d97b14"') +
        [-0.024, 0.042]
          .map(
            (dy) =>
              `<path d="M${f(x - 0.042 * w)} ${f(y + dy * w)}L${f(x - 0.02 * w)} ${f(y + (dy + 0.02) * w)}L${f(x + 0.042 * w)} ${f(y + (dy - 0.022) * w)}" ${strokeAttr('#2bb673', lw(0.02))}/>`,
          )
          .join('') +
        '</g>'
      )
    }
    case 'glasses':
      return (
        '<g class="ip2-w-glasses">' +
        [-1, 1]
          .map(
            (s) =>
              `<circle cx="${f(s * 0.16 * w)}" cy="${f(-0.72 * h)}" r="${f(0.112 * w)}" fill="rgba(220,250,255,.22)"/>`,
          )
          .join('') +
        (
          [
            ['#0b6475', 0.056],
            ['#62e2f5', 0.034],
          ] as const
        )
          .map(
            ([c, k]) =>
              [-1, 1]
                .map(
                  (s) =>
                    `<circle cx="${f(s * 0.16 * w)}" cy="${f(-0.72 * h)}" r="${f(0.112 * w)}" ${strokeAttr(c, lw(k))}/>`,
                )
                .join('') +
              `<path d="M${f(-0.048 * w)} ${f(-0.73 * h)}Q0 ${f(-0.76 * h)} ${f(0.048 * w)} ${f(-0.73 * h)}" ${strokeAttr(c, lw(k))}/>`,
          )
          .join('') +
        '</g>'
      )
    case 'beads':
      return (
        `<g class="ip2-w-beads">` +
        `<path d="M${f(-0.27 * w)} ${f(-0.87 * h)}L${f(-0.27 * w)} ${f(-1.11 * h)}L${f(0.27 * w)} ${f(-1.11 * h)}L${f(0.27 * w)} ${f(-0.87 * h)}" ${strokeAttr('#9e5f2e', lw(0.032))}/>` +
        `<path d="M${f(-0.27 * w)} ${f(-1.05 * h)}L${f(0.27 * w)} ${f(-1.05 * h)}" ${strokeAttr('#c9864c', lw(0.018))}/>` +
        Array.from({ length: 5 }, (_, i) => {
          const bx = (-0.18 + i * 0.09) * w
          return (
            `<circle cx="${f(bx)}" cy="${f(-1.11 * h)}" r="${f(0.046 * w)}" ${fillEdgeAttr(i % 2 ? WHITE : '#3fd6ea', w)}/>` +
            `<circle cx="${f(bx - 0.012 * w)}" cy="${f(-1.125 * h)}" r="${f(0.013 * w)}" fill="rgba(255,255,255,.7)"/>`
          )
        }).join('') +
        '</g>'
      )
    case 'hourglass': {
      const x = 0.25 * w
      const y = -0.5 * h
      const a = 0.074 * w
      const b = 0.108 * w
      return (
        '<g class="ip2-w-hourglass">' +
        `<path d="M${f(x - a)} ${f(y - b)}L${f(x + a)} ${f(y - b)}L${f(x)} ${f(y)}L${f(x + a)} ${f(y + b)}L${f(x - a)} ${f(y + b)}L${f(x)} ${f(y)}Z" ${fillEdgeAttr('#e6fff7', w)}/>` +
        `<path d="M${f(x - a * 0.48)} ${f(y - b * 0.72)}L${f(x + a * 0.48)} ${f(y - b * 0.72)}L${f(x)} ${f(y - b * 0.18)}Z" fill="#7be0b2"/>` +
        `<path d="M${f(x - a * 0.65)} ${f(y + b)}L${f(x)} ${f(y + b * 0.36)}L${f(x + a * 0.65)} ${f(y + b)}Z" fill="#2bb673"/>` +
        `<line x1="${f(x)}" y1="${f(y)}" x2="${f(x)}" y2="${f(y + b * 0.45)}" stroke="#2bb673" stroke-width="${f(lw(0.012))}"/>` +
        [-b, b].map((dy) => roundRect(x, y + dy, a * 2.65, 0.032 * w, 0.015 * w, 'fill="#f7b93e"')).join('') +
        '</g>'
      )
    }
    case 'helmet':
      return (
        '<g class="ip2-w-helmet">' +
        roundRect(0, -0.715 * h, 0.75 * w, 0.35 * h, 0.155 * w, fillEdgeAttr('#e8edf5', w)) +
        [-1, 1]
          .map(
            (s) =>
              `<circle cx="${f(s * 0.48 * w)}" cy="${f(-0.715 * h)}" r="${f(0.105 * w)}" ${fillEdgeAttr(WHITE, w)}/>` +
              `<circle cx="${f(s * 0.48 * w)}" cy="${f(-0.715 * h)}" r="${f(0.048 * w)}" fill="#56688a"/>` +
              `<circle cx="${f(s * 0.47 * w)}" cy="${f(-0.728 * h)}" r="${f(0.015 * w)}" fill="#9bb0d4"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'antenna':
      return (
        `<g class="ip2-w-antenna">` +
        `<path d="M0 ${f(-0.97 * h)}L0 ${f(-1.16 * h)}" ${strokeAttr('#9aa6b8', lw(0.032))}/>` +
        `<g class="ip2-w-beacon ip2-pulse">` +
        `<circle cx="0" cy="${f(-1.19 * h)}" r="${f(0.102 * w)}" fill="rgba(255,77,77,.24)"/>` +
        `<circle cx="0" cy="${f(-1.19 * h)}" r="${f(0.058 * w)}" fill="#ff4d4d"/>` +
        `<circle cx="${f(-0.016 * w)}" cy="${f(-1.208 * h)}" r="${f(0.018 * w)}" fill="#ffb5b5"/></g></g>`
      )
    case 'bandage': {
      const x = 0.14 * w
      const y = -0.92 * h
      return (
        `<g class="ip2-w-bandage" transform="translate(${f(x)} ${f(y)}) rotate(-23)">` +
        roundRect(0, 0, 0.32 * w, 0.104 * w, 0.052 * w, fillEdgeAttr('#ffc89a', w)) +
        roundRect(0, 0, 0.105 * w, 0.08 * w, 0.016 * w, 'fill="#f0a070"') +
        [-0.095, 0.095]
          .map(
            (dx) =>
              `<circle cx="${f(dx * w)}" cy="${f(-0.016 * w)}" r="${f(0.009 * w)}" fill="#d88656"/>` +
              `<circle cx="${f(dx * w)}" cy="${f(0.016 * w)}" r="${f(0.009 * w)}" fill="#d88656"/>`,
          )
          .join('') +
        '</g>'
      )
    }
    case 'coil':
      return (
        '<g class="ip2-w-coil">' +
        [-0.43, -0.35, -0.27]
          .map(
            (dy) =>
              `<ellipse cx="0" cy="${f((dy + 0.012) * h)}" rx="${f(0.145 * w)}" ry="${f(0.036 * w)}" transform="rotate(-7 0 ${f(dy * h)})" ${strokeAttr('rgba(16,32,58,.14)', lw(0.048))}/>` +
              `<ellipse cx="0" cy="${f(dy * h)}" rx="${f(0.145 * w)}" ry="${f(0.036 * w)}" transform="rotate(-7 0 ${f(dy * h)})" ${strokeAttr(WHITE, lw(0.038))}/>`,
          )
          .join('') +
        '</g>'
      )
    case 'compass': {
      const x = 0.02 * w
      const y = -1.14 * h
      const r = 0.108 * w
      return (
        `<g class="ip2-w-compass ip2-sway">` +
        `<path d="M${f(x - r * 0.48)} ${f(y + r * 0.78)}L${f(x)} ${f(y + r * 1.55)}L${f(x + r * 0.48)} ${f(y + r * 0.78)}Z" fill="#e59a1c"/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" ${fillEdgeAttr('#f2a623', w)}/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.74)}" fill="${WHITE}"/>` +
        `<g class="ip2-w-needle">` +
        `<path d="M${f(x)} ${f(y - r * 0.62)}L${f(x + r * 0.19)} ${f(y)}L${f(x - r * 0.19)} ${f(y)}Z" fill="#ef4444"/>` +
        `<path d="M${f(x)} ${f(y + r * 0.62)}L${f(x + r * 0.19)} ${f(y)}L${f(x - r * 0.19)} ${f(y)}Z" fill="#94a3b8"/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.14)}" fill="#e59a1c"/></g></g>`
      )
    }
    case 'heart': {
      const x = 0.31 * w
      const y = -0.98 * h
      const s = 0.105 * w
      return (
        `<g class="ip2-w-heart ip2-float">` +
        `<path d="M${f(x)} ${f(y + s * 0.8)}C${f(x - s * 1.3)} ${f(y - s * 0.1)} ${f(x - s * 0.6)} ${f(y - s * 1.1)} ${f(x)} ${f(y - s * 0.35)}C${f(x + s * 0.6)} ${f(y - s * 1.1)} ${f(x + s * 1.3)} ${f(y - s * 0.1)} ${f(x)} ${f(y + s * 0.8)}Z" fill="#fff3f2" stroke="#e0392b" stroke-width="${f(lw(0.032))}" stroke-linejoin="round"/></g>`
      )
    }
    case 'cycle':
      return (
        '<g class="ip2-w-cycle">' +
        badgeSvg(
          w,
          h,
          (x, y, r) =>
            `<g class="ip2-w-cycle-spin">` +
            `<path d="M${f(x + r * 0.46)} ${f(y - r * 0.12)}A${f(r * 0.48)} ${f(r * 0.48)} 0 0 1 ${f(x - r * 0.36)} ${f(y + r * 0.32)}" ${strokeAttr('#e0392b', lw(0.022))}/>` +
            `<path d="M${f(x - r * 0.44)} ${f(y + r * 0.14)}L${f(x - r * 0.36)} ${f(y + r * 0.34)}L${f(x - r * 0.16)} ${f(y + r * 0.28)}" ${strokeAttr('#e0392b', lw(0.02))}/>` +
            `<path d="M${f(x - r * 0.46)} ${f(y + r * 0.12)}A${f(r * 0.48)} ${f(r * 0.48)} 0 0 1 ${f(x + r * 0.36)} ${f(y - r * 0.32)}" ${strokeAttr('#e0392b', lw(0.022))}/>` +
            `<path d="M${f(x + r * 0.44)} ${f(y - r * 0.14)}L${f(x + r * 0.36)} ${f(y - r * 0.34)}L${f(x + r * 0.16)} ${f(y - r * 0.28)}" ${strokeAttr('#e0392b', lw(0.02))}/></g>`,
        ) +
        '</g>'
      )
  }
}

function renderWearLayer(
  wear: readonly WearKey[],
  layer: 'back' | 'over' | 'front',
  w: number,
  h: number,
): string {
  return wear
    .filter((k) => (LAYER[k] ?? 'front') === layer)
    .map((k) => renderWearItem(k, w, h))
    .join('')
}

function renderFace(
  look: Look,
  face: Face,
  w: number,
  h: number,
  gaze?: [number, number],
  micro = false,
): string {
  const plateGlow =
    look.plate && luma(look.plate.fill) < 120 ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.32)'
  const plate = look.plate
    ? `<rect x="${f(-0.335 * w)}" y="${f(-0.865 * h)}" width="${f(0.67 * w)}" height="${f(0.305 * h)}" rx="${f(0.135 * w)}" fill="${look.plate.fill}" stroke="rgba(16,32,58,.15)" stroke-width="${f(Math.max(0.45, w * 0.016))}"/>` +
      `<path d="M${f(-0.18 * w)} ${f(-0.835 * h)}H${f(0.18 * w)}" ${strokeAttr(plateGlow, Math.max(0.45, w * 0.014))}/>`
    : ''
  const ink = look.plate?.ink ?? look.ink ?? INK
  const isDarkInk = ink === INK
  const gx = gaze ? Math.max(-1, Math.min(1, gaze[0])) * w * 0.045 : 0
  const gy = gaze ? Math.max(-1, Math.min(1, gaze[1])) * h * 0.032 : 0
  const ey = -0.72 * h + gy
  const ex = (micro ? 0.165 : 0.15) * w
  const rx = (micro ? 0.054 : 0.044) * w
  const ry = (micro ? 0.06 : 0.05) * w
  const sw = Math.max(micro ? 1.05 : 0.85, w * (micro ? 0.04 : 0.032))

  const cheeks =
    look.cheeks && face !== 'closed'
      ? [-1, 1]
          .map(
            (s) =>
              `<ellipse cx="${f(s * 0.265 * w)}" cy="${f(-0.65 * h)}" rx="${f(0.072 * w)}" ry="${f(0.048 * w)}" fill="rgba(255,122,148,.24)"/>` +
              `<ellipse cx="${f(s * 0.265 * w)}" cy="${f(-0.65 * h)}" rx="${f(0.048 * w)}" ry="${f(0.032 * w)}" fill="rgba(255,122,148,.42)"/>`,
          )
          .join('')
      : ''

  let eyes: string
  if (face === 'happy') {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex + gx - rx * 1.15)} ${f(ey + rx * 0.22)}Q${f(s * ex + gx)} ${f(ey - rx * 1.38)} ${f(s * ex + gx + rx * 1.15)} ${f(ey + rx * 0.22)}" ${strokeAttr(ink, sw)}/>`,
      )
      .join('')
  } else if (face === 'closed') {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex + gx - rx * 1.15)} ${f(ey - rx * 0.08)}Q${f(s * ex + gx)} ${f(ey + rx * 1.05)} ${f(s * ex + gx + rx * 1.15)} ${f(ey - rx * 0.08)}" ${strokeAttr(ink, sw)}/>`,
      )
      .join('')
  } else if (face === 'x') {
    const d = rx * 1.05
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex + gx - d)} ${f(ey - d)}l${f(2 * d)} ${f(2 * d)}m0 ${f(-2 * d)}l${f(-2 * d)} ${f(2 * d)}" ${strokeAttr(ink, sw * 0.95)}/>`,
      )
      .join('')
  } else if (face === 'wink') {
    eyes =
      `<g class="ip2-eye"><ellipse cx="${f(-ex + gx)}" cy="${f(ey)}" rx="${f(rx)}" ry="${f(ry * 1.06)}" fill="${ink}"/>` +
      (isDarkInk
        ? `<circle cx="${f(-ex + gx - rx * 0.28)}" cy="${f(ey - ry * 0.32)}" r="${f(rx * 0.27)}" fill="rgba(255,255,255,.78)"/>`
        : '') +
      `</g><path d="M${f(ex + gx - rx * 1.15)} ${f(ey - rx * 0.08)}Q${f(ex + gx)} ${f(ey + rx * 1.05)} ${f(ex + gx + rx * 1.15)} ${f(ey - rx * 0.08)}" ${strokeAttr(ink, sw)}/>`
  } else {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<g class="ip2-eye"><ellipse cx="${f(s * ex + gx)}" cy="${f(ey)}" rx="${f(rx)}" ry="${f(ry)}" fill="${ink}"/>` +
          (isDarkInk
            ? `<circle cx="${f(s * ex + gx - rx * 0.28)}" cy="${f(ey - ry * 0.32)}" r="${f(rx * 0.27)}" fill="rgba(255,255,255,.78)"/>`
            : '') +
          '</g>',
      )
      .join('')
  }

  const brows = look.brow
    ? [-1, 1]
        .map((s) => {
          const k = look.brow === 'stern' ? 1 : -1
          return `<path d="M${f(s * (ex + rx * 1.52))} ${f(ey - ry * (1.9 + 0.42 * k))}L${f(s * (ex - rx * 0.72))} ${f(ey - ry * (1.9 - 0.42 * k))}" ${strokeAttr(ink, sw * 0.92)}/>`
        })
        .join('')
    : ''

  const my = -0.625 * h
  let mouth: string
  if (look.mouth === 'beak') {
    mouth =
      `<path d="M${f(-0.068 * w)} ${f(my - rx * 0.95)}Q0 ${f(my - rx * 1.25)} ${f(0.068 * w)} ${f(my - rx * 0.95)}L0 ${f(my + rx * 0.65)}Z" fill="#f5a524"/>` +
      `<path d="M${f(-0.036 * w)} ${f(my - rx * 0.72)}Q0 ${f(my - rx * 0.9)} ${f(0.036 * w)} ${f(my - rx * 0.72)}" ${strokeAttr('#ffd97a', Math.max(0.45, w * 0.015))}/>`
  } else if (face === 'happy') {
    mouth = `<path d="M${f(-0.07 * w)} ${f(my - rx * 0.25)}Q0 ${f(my + rx * 2.15)} ${f(0.07 * w)} ${f(my - rx * 0.25)}Z" fill="${ink}"/>`
  } else if (face === 'x') {
    mouth = `<path d="M${f(-0.07 * w)} ${f(my)}q${f(0.023 * w)} ${f(-rx * 0.9)} ${f(0.046 * w)} 0t${f(0.046 * w)} 0t${f(0.046 * w)} 0" ${strokeAttr(ink, sw * 0.88)}/>`
  } else if (face === 'closed') {
    mouth = `<ellipse cx="0" cy="${f(my + rx * 0.25)}" rx="${f(rx * 0.52)}" ry="${f(rx * 0.66)}" fill="${ink}"/>`
  } else if (look.mouth === 'wavy') {
    mouth = `<path d="M${f(-0.062 * w)} ${f(my - rx * 0.32)}Q${f(-0.031 * w)} ${f(my - rx * 1.25)} 0 ${f(my - rx * 0.32)}Q${f(0.031 * w)} ${f(my + rx * 0.52)} ${f(0.062 * w)} ${f(my - rx * 0.32)}" ${strokeAttr(ink, sw * 0.88)}/>`
  } else {
    mouth = `<path d="M${f(-0.056 * w)} ${f(my - rx * 0.18)}Q0 ${f(my + rx * 1.25)} ${f(0.056 * w)} ${f(my - rx * 0.18)}" ${strokeAttr(ink, sw * 0.92)}/>`
  }

  return `${plate}${cheeks}<g class="ip2-face">${eyes}${brows}${mouth}</g>`
}

function renderChestMark(kind: FigureKind, w: number, h: number): string {
  const paths = chestPaths(kind)
  if (!paths.length) return ''
  const m = (0.37 * w) / 24
  const yCenter = kind === 'codebuddy' ? -0.3 * h : kind === 'copilot' ? -0.28 * h : -0.34 * h
  return (
    `<g transform="translate(${f(-12 * m)} ${f(yCenter - 12 * m)}) scale(${f(m)})" fill="${WHITE}" fill-rule="evenodd">` +
    paths.map((d) => `<path d="${d}"/>`).join('') +
    '</g>'
  )
}

function renderGumdropCore(
  kind: FigureKind,
  face: Face,
  w: number,
  h: number,
  idPrefix: string,
  opts: { gaze?: [number, number]; lod?: ResolvedIpLod } = {},
): { defs: string; svg: string } {
  const look = LOOKS[kind]
  const micro = opts.lod === 'micro'
  const dark = luma(look.body) < 88
  const baseHex = look.gradient ? look.gradient[1] : look.body
  const shadeColor = dark ? '#0b1426' : deepenHex(baseHex, 0.44)
  const bounceColor = dark ? '#9fb8ff' : brightenHex(baseHex, 0.42)
  const rim = dark ? 'rgba(255,255,255,.26)' : 'rgba(255,248,242,.32)'
  const outerRim = dark ? 'rgba(255,255,255,.16)' : 'rgba(16,32,58,.1)'
  const path = gumdropPath(w, h)
  const clipId = `${idPrefix}clip`
  const glowId = `${idPrefix}gl`
  const shadeId = `${idPrefix}sh`
  const bounceId = `${idPrefix}bn`
  const bodyGradId = `${idPrefix}bg`

  // Velvet Gumdrop 2.0 volume: soft crown skylight + hue-matched deep flank shade + lower subsurface bounce rim.
  const glowStop = dark ? '#d2e2ff' : '#fffaf5'
  const glowOp = dark ? '.18' : '.28'
  const defs =
    `<clipPath id="${clipId}"><path d="${path}"/></clipPath>` +
    `<radialGradient id="${glowId}" cx="34%" cy="20%" r="64%"><stop offset="0" stop-color="${glowStop}" stop-opacity="${glowOp}"/><stop offset="1" stop-color="${glowStop}" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="${shadeId}" x1="12%" y1="22%" x2="96%" y2="96%"><stop offset="0" stop-color="${shadeColor}" stop-opacity="0"/><stop offset=".6" stop-color="${shadeColor}" stop-opacity=".12"/><stop offset="1" stop-color="${shadeColor}" stop-opacity=".26"/></linearGradient>` +
    `<linearGradient id="${bounceId}" x1="50%" y1="100%" x2="50%" y2="58%"><stop offset="0" stop-color="${bounceColor}" stop-opacity="${dark ? '.18' : '.28'}"/><stop offset="1" stop-color="${bounceColor}" stop-opacity="0"/></linearGradient>` +
    (look.gradient
      ? `<linearGradient id="${bodyGradId}" x1="0" y1="0" x2="0" y2="1"><stop offset=".28" stop-color="${look.gradient[0]}"/><stop offset="1" stop-color="${look.gradient[1]}"/></linearGradient>`
      : '')

  const bodyFill = look.gradient ? `url(#${bodyGradId})` : look.body
  const svg =
    renderWearLayer(look.wear, 'back', w, h) +
    `<path d="${path}" fill="${bodyFill}"/>` +
    `<g clip-path="url(#${clipId})">` +
    `<rect x="${f(-w)}" y="${f(-h * 1.1)}" width="${f(w * 2)}" height="${f(h * 1.2)}" fill="url(#${glowId})"/>` +
    `<rect x="${f(-w)}" y="${f(-h * 1.1)}" width="${f(w * 2)}" height="${f(h * 1.2)}" fill="url(#${shadeId})"/>` +
    `<rect class="ip2-bounce" x="${f(-w)}" y="${f(-h * 0.45)}" width="${f(w * 2)}" height="${f(h * 0.5)}" fill="url(#${bounceId})"/>` +
    `<ellipse cx="0" cy="${f(0.02 * h)}" rx="${f(0.48 * w)}" ry="${f(0.08 * h)}" fill="rgba(16,32,58,.08)"/></g>` +
    `<path d="${path}" fill="none" stroke="${rim}" stroke-width="${f(Math.max(0.5, w * 0.024))}"/>` +
    `<path d="${path}" fill="none" stroke="${outerRim}" stroke-width="${f(Math.max(0.45, w * 0.015))}"/>` +
    renderWearLayer(look.wear, 'over', w, h) +
    (micro ? '' : renderChestMark(kind, w, h)) +
    renderFace(look, face, w, h, opts.gaze, micro) +
    renderWearLayer(look.wear, 'front', w, h)

  return { defs, svg }
}

/** Seamless pillowed white mitten glove with thumb nub (no internal stroke seam cutting across the thumb). */
export function mittenSvg(x: number, y: number, r: number, side: -1 | 1): string {
  const tx = f(x - side * r * 0.66)
  const ty = f(y - r * 0.42)
  const tr = f(r * 0.45)
  const cx = f(x)
  const cy = f(y)
  const cr = f(r)
  const sw = f(Math.max(1.05, r * 0.34))
  return (
    `<g>` +
    `<circle cx="${tx}" cy="${ty}" r="${tr}" fill="${WHITE}" stroke="${EDGE}" stroke-width="${sw}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${WHITE}" stroke="${EDGE}" stroke-width="${sw}"/>` +
    `<circle cx="${tx}" cy="${ty}" r="${tr}" fill="${WHITE}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${WHITE}"/>` +
    `<ellipse cx="${cx}" cy="${f(y + r * 0.38)}" rx="${f(r * 0.64)}" ry="${f(r * 0.28)}" fill="rgba(16,32,58,.07)"/></g>`
  )
}

/** Pillowed white oval foot with subtle ground-contact underside shading. */
function footSvg(cx: number, cy: number, rx: number, ry: number, w: number): string {
  return (
    `<g><ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" ${fillEdgeAttr(WHITE, w)}/>` +
    `<ellipse cx="${f(cx)}" cy="${f(cy + ry * 0.35)}" rx="${f(rx * 0.72)}" ry="${f(ry * 0.34)}" fill="rgba(16,32,58,.08)"/></g>`
  )
}

function avatarLiveCss(kind: FigureKind, cx: number, cy: number): string {
  const { idle, tempo, elasticity } = LOOKS[kind].temperament
  const d = (s: number) => `${f(s * tempo)}s`
  const origin = `${cx}px ${f(cy)}px`
  const sqX = f(1 + 0.032 * elasticity)
  const sqY = f(1 - 0.036 * elasticity)
  const stX = f(1 - 0.028 * elasticity)
  const stY = f(1 + 0.038 * elasticity)

  let charRule = ''
  if (idle === 'float') {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-flb ${d(2.4)} ease-in-out infinite}` +
      `@keyframes ip2-flb{0%,100%{transform:translateY(-1.2px) rotate(-1.2deg)}50%{transform:translateY(-3px) rotate(1.2deg)}}` +
      `.ip2-shadow{transform-box:fill-box;transform-origin:center;animation:ip2-shf ${d(2.4)} ease-in-out infinite}` +
      `@keyframes ip2-shf{0%,100%{transform:scale(.82);opacity:.72}50%{transform:scale(.66);opacity:.48}}`
  } else if (idle === 'bounce') {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-bnc ${d(1.15)} cubic-bezier(.34,.12,.4,1) infinite}` +
      `@keyframes ip2-bnc{0%,100%{transform:translateY(0) scale(${sqX},${sqY})}38%{transform:translateY(-2.4px) scale(${stX},${stY})}74%{transform:translateY(0) scale(${f(1 + 0.045 * elasticity)},${f(1 - 0.05 * elasticity)})}}` +
      `.ip2-shadow{transform-box:fill-box;transform-origin:center;animation:ip2-shb ${d(1.15)} ease-in-out infinite}` +
      `@keyframes ip2-shb{0%,100%{transform:scale(1.04);opacity:1}38%{transform:scale(.72);opacity:.55}}`
  } else if (idle === 'sway') {
    const deg = kind === 'hammock' ? 4.2 : 3.2
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-swb ${d(2.5)} ease-in-out infinite}` +
      `@keyframes ip2-swb{0%,100%{transform:rotate(0) scale(1,1)}25%{transform:rotate(-${deg}deg) translateY(-.5px) scale(${stX},${stY})}50%{transform:rotate(0) scale(${sqX},${sqY})}75%{transform:rotate(${deg}deg) translateY(-.5px) scale(${stX},${stY})}}` +
      (kind === 'compass'
        ? `.ip2-w-needle{transform-box:fill-box;transform-origin:center;animation:ip2-cnd ${d(2.5)} ease-in-out infinite}` +
          `@keyframes ip2-cnd{0%,50%,100%{transform:rotate(0)}25%{transform:rotate(${deg}deg)}75%{transform:rotate(-${deg}deg)}}`
        : '')
  } else if (idle === 'tick') {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-tkb ${d(1.5)} steps(2) infinite}` +
      `@keyframes ip2-tkb{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-.9px) rotate(1deg)}}`
  } else if (idle === 'scan') {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-scb ${d(2.8)} ease-in-out infinite}` +
      `@keyframes ip2-scb{0%,18%,100%{transform:rotate(0) translateY(0)}32%,46%{transform:rotate(-3.2deg) translateY(-.6px)}66%,80%{transform:rotate(3.2deg) translateY(-.6px)}}`
  } else if (idle === 'nod') {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-ndb ${d(0.75)} ease-in-out infinite}` +
      `@keyframes ip2-ndb{0%,100%{transform:translateY(0) scale(1,1)}50%{transform:translateY(.9px) rotate(2.4deg) scale(1.03,.96)}}`
  } else {
    charRule =
      `.ip2-char{transform-origin:${origin};animation:ip2-bob ${d(2.0)} ease-in-out infinite}` +
      `@keyframes ip2-bob{0%,100%{transform:translateY(0) scale(${sqX},${sqY})}50%{transform:translateY(-1.4px) scale(${stX},${stY})}}`
  }

  return (
    charRule +
    `.ip2-float{transform-box:fill-box;transform-origin:center;animation:ip2-fl ${d(1.9)} ease-in-out infinite}` +
    '@keyframes ip2-fl{50%{transform:translateY(-1.4px)}}' +
    `.ip2-sway{transform-box:fill-box;transform-origin:50% 100%;animation:ip2-sw ${d(2.1)} ease-in-out infinite}` +
    '@keyframes ip2-sw{25%{transform:rotate(6deg)}75%{transform:rotate(-6deg)}}' +
    `.ip2-twinkle{transform-box:fill-box;transform-origin:center;animation:ip2-tw ${d(1.7)} ease-in-out infinite}` +
    '@keyframes ip2-tw{50%{transform:scale(.76);opacity:.65}}' +
    `.ip2-pulse{animation:ip2-pl ${d(1.5)} ease-in-out infinite}@keyframes ip2-pl{50%{opacity:.42}}` +
    `.ip2-w-scarf-tail{transform-box:fill-box;transform-origin:0% 50%;animation:ip2-sf ${d(1.8)} ease-in-out infinite}` +
    '@keyframes ip2-sf{50%{transform:rotate(-7deg)}}' +
    `.ip2-w-cycle-spin{transform-box:fill-box;transform-origin:center;animation:ip2-cy ${d(4.2)} linear infinite}` +
    '@keyframes ip2-cy{to{transform:rotate(360deg)}}' +
    `.ip2-w-braces{transform-box:fill-box;transform-origin:center;animation:ip2-br ${d(1.8)} ease-in-out infinite}` +
    '@keyframes ip2-br{50%{transform:scaleX(.95)}}' +
    `.ip2-w-coil{transform-box:fill-box;transform-origin:center;animation:ip2-co ${d(1.15)} ease-in-out infinite}` +
    '@keyframes ip2-co{0%,100%{transform:scaleY(.9)}38%{transform:scaleY(1.1)}}' +
    `.ip2-eye{transform-box:fill-box;transform-origin:center;animation:ip2-bl ${d(4.1)} infinite}` +
    '@keyframes ip2-bl{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(.12)}}' +
    '@media (prefers-reduced-motion:reduce){*{animation:none!important}}'
  )
}

export interface Ip2AvatarOpts {
  lod?: ResolvedIpLod
  mood?: IpMood
  /** Overrides the mood-derived facial expression (e.g. `'happy'` during poke/hop). */
  face?: Face
  phaseSeed?: string
  gaze?: [number, number]
  idPrefix?: string
  backdrop?: 'pastel' | 'theme' | 'none'
}

export function faceForMood(mood: IpMood = 'online'): Face {
  if (mood === 'offline') return 'closed'
  if (mood === 'error') return 'x'
  return 'open'
}

export function lodViewBox(lod: ResolvedIpLod, cx: number, cy: number, w: number, h: number): string {
  if (lod === 'micro') {
    // Tight head-crop centered on eyes + signature headpiece so 16-22px avatars stay unmistakable.
    const boxW = w * 1.12
    const x = cx - boxW / 2
    const y = cy - h * 1.16
    return `${f(x)} ${f(y)} ${f(boxW)} ${f(boxW)}`
  }
  if (lod === 'bust') {
    // 75% upper-body portrait showing headpiece, face, and chest mark clearly at 24-36px.
    const boxW = w * 1.46
    const x = cx - boxW / 2
    const y = cy - h * 1.22
    return `${f(x)} ${f(y)} ${f(boxW)} ${f(boxW)}`
  }
  return '0 0 40 40'
}

/** Builds inner SVG markup + viewBox for inline `<IpFigure>` or data-URI avatars. */
export function renderIp2AvatarInner(kind: FigureKind, opts: Ip2AvatarOpts = {}) {
  const look = LOOKS[kind]
  const lod = opts.lod ?? 'full'
  const mood = opts.mood ?? 'online'
  const hr = look.temperament.headroom ?? 0.35
  const w = 22.8 - hr * 1.9
  const h = w * 1.02
  const cx = 20
  const cy = 35.1 + hr * 1.5
  const dark = luma(look.body) < 88
  const idPrefix = opts.idPrefix ?? 'a-'
  const face = opts.face ?? faceForMood(mood)
  const { defs, svg } = renderGumdropCore(kind, face, w, h, idPrefix, {
    gaze: opts.gaze,
    lod,
  })
  const viewBox = lodViewBox(lod, cx, cy, w, h)

  const [lx, ly, rx, ry] = look.temperament.restHands
  const armW = f(w * 0.165)
  const armColor = look.gradient ? look.gradient[1] : look.body
  const showLimbs = lod !== 'micro'
  const arms = showLimbs
    ? `<g stroke="${armColor}" stroke-width="${armW}" stroke-linecap="round">` +
      `<line x1="${f(-0.37 * w)}" y1="${f(-0.46 * h)}" x2="${f(lx * 0.92 * w)}" y2="${f(ly * h)}"/>` +
      `<line x1="${f(0.37 * w)}" y1="${f(-0.46 * h)}" x2="${f(rx * 0.92 * w)}" y2="${f(ry * h)}"/></g>`
    : ''
  const feet =
    lod === 'full' || lod === 'stage'
      ? footSvg(-0.2 * w, 0.025 * w, 0.175 * w, 0.088 * w, w) +
        footSvg(0.2 * w, 0.025 * w, 0.175 * w, 0.088 * w, w)
      : ''
  const gloves = showLimbs
    ? mittenSvg(lx * 0.92 * w, ly * h, w * 0.112, -1) + mittenSvg(rx * 0.92 * w, ry * h, w * 0.112, 1)
    : ''
  const shadow =
    lod === 'full' || lod === 'stage'
      ? `<ellipse class="ip2-pool" cx="${cx}" cy="${f(cy + 0.085 * w)}" rx="${f(0.54 * w)}" ry="${f(0.11 * w)}" fill="${look.body}" opacity=".22"/>` +
        `<ellipse class="ip2-shadow" cx="${cx}" cy="${f(cy + 0.08 * w)}" rx="${f(0.42 * w)}" ry="${f(0.075 * w)}" fill="rgba(16,32,58,.11)"/>`
      : ''

  const bgInner = dark ? tintHex(look.body, 0.89) : tintHex(look.body, 0.94)
  const bgOuter = dark ? tintHex(look.body, 0.72) : tintHex(look.body, 0.79)
  const bgGradId = `${idPrefix}g`
  const backdrop = opts.backdrop ?? 'pastel'
  const bgDefs =
    backdrop === 'pastel'
      ? `<radialGradient id="${bgGradId}" cx="50%" cy="42%" r="65%"><stop offset="0" stop-color="${bgInner}"/><stop offset="1" stop-color="${bgOuter}"/></radialGradient>`
      : ''
  const bgRect =
    backdrop === 'pastel'
      ? `<rect x="-20" y="-20" width="80" height="80" fill="url(#${bgGradId})"/>`
      : backdrop === 'theme'
        ? `<rect class="ip2-backdrop" x="-20" y="-20" width="80" height="80"/>`
        : ''

  return {
    viewBox,
    cx,
    cy,
    bodyColor: look.body,
    tempo: look.temperament.tempo,
    idle: look.temperament.idle,
    innerHtml:
      `<defs>${bgDefs}${defs}</defs>` +
      `${bgRect}${shadow}` +
      `<g class="ip2-char"><g transform="translate(${cx} ${f(cy)})">${arms}${svg}${feet}${gloves}</g></g>`,
  }
}

/** 40×40 IP 2.0 avatar SVG data URI; `live` adds personality-driven breathing, blinking, and accessory motion. */
export function renderIp2AvatarSvg(kind: FigureKind, live = false, opts: Ip2AvatarOpts = {}): string {
  const { viewBox, cx, cy, innerHtml } = renderIp2AvatarInner(kind, {
    ...opts,
    backdrop: opts.backdrop ?? 'pastel',
  })
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">` +
    (live ? `<style>${avatarLiveCss(kind, cx, cy)}</style>` : '') +
    `${innerHtml}</svg>`
  )
}

/** Builds upper-body perch SVG markup (clips bottom 1/3 behind composer edge, paws rest over top border). */
export function renderIp2PerchInner(
  kind: FigureKind,
  opts: { mood?: IpMood; gaze?: [number, number]; idPrefix?: string } = {},
) {
  const look = LOOKS[kind]
  const w = 26
  const h = w * 1.02
  const cx = 24
  const cy = 36
  const idPrefix = opts.idPrefix ?? 'p-'
  const { defs, svg } = renderGumdropCore(kind, faceForMood(opts.mood ?? 'online'), w, h, idPrefix, {
    gaze: opts.gaze,
    lod: 'bust',
  })
  const [plx, ply] = look.perch.l
  const [prx, pry] = look.perch.r
  // Clamp paws onto or slightly above the composer top border (y = 29 in perch viewBox).
  const clampPawY = (py: number) => Math.min(-0.22 * h, Math.max(-0.88 * h, py * w))
  const paws =
    `<g class="ip2-perch__paws" transform="translate(${cx} ${cy})">` +
    mittenSvg(plx * w, clampPawY(ply), w * 0.125, -1) +
    mittenSvg(prx * w, clampPawY(pry), w * 0.125, 1) +
    '</g>'
  const cropId = `${idPrefix}crop`
  return {
    viewBox: '0 0 48 32',
    bodyColor: look.body,
    tempo: look.temperament.tempo,
    innerHtml:
      `<defs><clipPath id="${cropId}"><rect x="0" y="0" width="48" height="29.5"/></clipPath>${defs}</defs>` +
      `<g clip-path="url(#${cropId})"><g class="ip2-char" transform="translate(${cx} ${cy})">${svg}</g></g>` +
      paws,
  }
}

export const RIG_WEAR_MOTION_CSS =
  '.ip2-float{transform-box:fill-box;transform-origin:center;animation:ip2-rfl calc(var(--t)*2.1s) ease-in-out infinite}' +
  '@keyframes ip2-rfl{50%{transform:translateY(-1.6px)}}' +
  '.ip2-sway{transform-box:fill-box;transform-origin:50% 100%;animation:ip2-rsw calc(var(--t)*2.3s) ease-in-out infinite}' +
  '@keyframes ip2-rsw{25%{transform:rotate(6deg)}75%{transform:rotate(-6deg)}}' +
  '.ip2-twinkle{transform-box:fill-box;transform-origin:center;animation:ip2-rtw calc(var(--t)*1.9s) ease-in-out infinite}' +
  '@keyframes ip2-rtw{50%{transform:scale(.76);opacity:.65}}' +
  '.ip2-pulse{animation:ip2-rpl calc(var(--t)*1.7s) ease-in-out infinite}@keyframes ip2-rpl{50%{opacity:.42}}' +
  '.ip2-w-scarf-tail{transform-box:fill-box;transform-origin:0% 50%;animation:ip2-rsf calc(var(--t)*1.8s) ease-in-out infinite}' +
  '@keyframes ip2-rsf{50%{transform:rotate(-8deg)}}' +
  '.ip2-w-cycle-spin{transform-box:fill-box;transform-origin:center;animation:ip2-rcy calc(var(--t)*4.4s) linear infinite}' +
  '@keyframes ip2-rcy{to{transform:rotate(360deg)}}' +
  '.ip2-w-braces{transform-box:fill-box;transform-origin:center;animation:ip2-rbr calc(var(--t)*2s) ease-in-out infinite}' +
  '@keyframes ip2-rbr{50%{transform:scaleX(.95)}}' +
  '.ip2-w-flame{transform-box:fill-box;transform-origin:center;animation:ip2-rfm calc(var(--t)*1.4s) ease-in-out infinite}' +
  '@keyframes ip2-rfm{50%{transform:scale(1.06)}}' +
  '.ip2-eye{transform-box:fill-box;transform-origin:center;animation:ip2-rbl 4.2s infinite}' +
  '@keyframes ip2-rbl{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(.1)}}'

export interface Ip2RigParts {
  defs: string
  body: string
  armL: string
  armR: string
  footL: string
  footR: string
}

/** Builds the IP 2.0 gumdrop character layers fitted to the unified 40×40 mascot rig skeleton. */
export function renderIp2RigParts(kind: FigureKind, face: Face): Ip2RigParts {
  const look = LOOKS[kind]
  const w = 32
  const h = w * 1.02
  const { defs, svg } = renderGumdropCore(kind, face, w, h, 'r-')
  const body = `<g transform="translate(20 40)">${svg}</g>`
  const armColor = look.gradient ? look.gradient[1] : look.body
  const armL =
    `<g class="r-la"><path d="M8.5 24.8L-1.5 27.2" stroke="${armColor}" stroke-width="5.4" stroke-linecap="round"/>` +
    `${mittenSvg(-2.2, 27.2, 3.7, -1)}</g>`
  const armR =
    `<g class="r-ra"><path d="M31.5 24.8L41.5 27.2" stroke="${armColor}" stroke-width="5.4" stroke-linecap="round"/>` +
    `${mittenSvg(42.2, 27.2, 3.7, 1)}</g>`
  const footL = `<g class="r-lf">${footSvg(13.5, 41.3, 5.4, 2.8, w)}</g>`
  const footR = `<g class="r-rf">${footSvg(26.5, 41.3, 5.4, 2.8, w)}</g>`
  return { defs, body, armL, armR, footL, footR }
}
