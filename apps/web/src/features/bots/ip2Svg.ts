import { chestPaths, type FigureKind, LOOKS, type Look, type WearKey } from '../home/stage/looks'
import type { Face } from './personaModel'

/*
 * IP 2.0 SVG renderer (docs/brand/ip-v2): single vector source for all 25 matte gumdrop characters across avatars,
 * bot role pickers, 14-action mascot scenes, and the website. Shares colors, wear lists and chest marks with
 * `home/stage/looks.ts` so canvas stage and SVG characters never drift.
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

/** Mixes hex color `a` toward white (`t` in 0..1) for soft pastel avatar backdrops. */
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

const strokeAttr = (c: string, sw: number) =>
  `fill="none" stroke="${c}" stroke-width="${f(sw)}" stroke-linecap="round" stroke-linejoin="round"`

const fillEdgeAttr = (fill: string, w: number) =>
  `fill="${fill}" stroke="${EDGE}" stroke-width="${f(Math.max(0.45, w * 0.016))}" stroke-linecap="round" stroke-linejoin="round"`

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
  `<g ${attrs}><circle cx="${f(x - r)}" cy="${f(y)}" r="${f(r * 0.75)}"/><circle cx="${f(x)}" cy="${f(y - r * 0.35)}" r="${f(r)}"/><circle cx="${f(x + r)}" cy="${f(y)}" r="${f(r * 0.75)}"/></g>`

const badgeSvg = (w: number, h: number, inner: (x: number, y: number, r: number) => string) => {
  const x = 0.25 * w
  const y = -0.52 * h
  const r = 0.095 * w
  return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" ${fillEdgeAttr(WHITE, w)}/>${inner(x, y, r)}`
}

const bandSvg = (w: number, h: number, fill: string, y = -0.5 * h) =>
  roundRect(0, y, 0.98 * w, 0.13 * h, 0.065 * h, fillEdgeAttr(fill, w))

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
  const lw = (k: number) => Math.max(0.55, w * k)
  switch (key) {
    case 'led':
      return `<circle class="ip2-pulse" cx="${f(0.24 * w)}" cy="${f(-0.62 * h)}" r="${f(0.032 * w)}" fill="#4ade80"/>`
    case 'statusDot':
      return `<circle class="ip2-pulse" cx="${f(0.36 * w)}" cy="${f(-1.0 * h)}" r="${f(0.045 * w)}" fill="#5eead4"/>`
    case 'tuft':
      return (
        `<g class="ip2-sway" fill="#f7a23b">` +
        `<circle cx="${f(-0.1 * w)}" cy="${f(-0.98 * h)}" r="${f(0.072 * w)}"/>` +
        `<circle cx="0" cy="${f(-1.05 * h)}" r="${f(0.082 * w)}"/>` +
        `<circle cx="${f(0.1 * w)}" cy="${f(-0.98 * h)}" r="${f(0.072 * w)}"/></g>`
      )
    case 'earPods':
      return [-1, 1]
        .map(
          (s) =>
            roundRect(s * 0.47 * w, -0.74 * h, 0.11 * w, 0.22 * w, 0.055 * w, fillEdgeAttr('#cbc2ff', w)) +
            roundRect(s * 0.47 * w, -0.74 * h, 0.04 * w, 0.11 * w, 0.02 * w, 'fill="#9b8cff"'),
        )
        .join('')
    case 'sparkles':
      return (
        `<g class="ip2-twinkle" fill="#8fb4ff">` +
        `<path d="${starPath(0.5 * w, -1.06 * h, 0.105 * w)}"/>` +
        `<path d="${starPath(0.64 * w, -0.88 * h, 0.055 * w)}"/></g>`
      )
    case 'hood':
      return (
        `<path d="M${f(-0.52 * w)} ${f(-0.42 * h)}C${f(-0.6 * w)} ${f(-0.92 * h)} ${f(-0.34 * w)} ${f(-1.12 * h)} 0 ${f(-1.12 * h)}C${f(0.34 * w)} ${f(-1.12 * h)} ${f(0.6 * w)} ${f(-0.92 * h)} ${f(0.52 * w)} ${f(-0.42 * h)}Q0 ${f(-0.54 * h)} ${f(-0.52 * w)} ${f(-0.42 * h)}Z" fill="#f6f7fa" stroke="#cbd5e1" stroke-width="${f(lw(0.03))}"/>` +
        `<ellipse cx="0" cy="${f(-0.71 * h)}" rx="${f(0.37 * w)}" ry="${f(0.26 * h)}" fill="#36b6a8" stroke="#dce3f0" stroke-width="${f(lw(0.055))}"/>` +
        [-1, 1]
          .map(
            (s) =>
              `<path d="M${f(s * 0.27 * w)} ${f(-0.47 * h)}L${f(s * 0.28 * w)} ${f(-0.37 * h)}" ${strokeAttr(WHITE, lw(0.03))}/>` +
              `<circle cx="${f(s * 0.28 * w)}" cy="${f(-0.36 * h)}" r="${f(0.03 * w)}" fill="#6c4dff"/>`,
          )
          .join('')
      )
    case 'cube': {
      const x = 0.62 * w
      const y = -0.88 * h
      return (
        `<g class="ip2-float">` +
        roundRect(
          x,
          y,
          0.18 * w,
          0.18 * w,
          0.036 * w,
          `fill="${WHITE}" stroke="#7b8798" stroke-width="${f(lw(0.022))}"`,
        ) +
        `<circle cx="${f(x - 0.032 * w)}" cy="${f(y - 0.005 * w)}" r="${f(0.015 * w)}" fill="${INK}"/>` +
        `<circle cx="${f(x + 0.032 * w)}" cy="${f(y - 0.005 * w)}" r="${f(0.015 * w)}" fill="${INK}"/></g>`
      )
    }
    case 'wave':
      return (
        `<path d="M${f(-0.34 * w)} ${f(-0.9 * h)}Q${f(-0.1 * w)} ${f(-1.16 * h)} ${f(0.36 * w)} ${f(-0.94 * h)}Q${f(0.22 * w)} ${f(-0.9 * h)} ${f(0.12 * w)} ${f(-0.97 * h)}Q${f(-0.06 * w)} ${f(-0.86 * h)} ${f(-0.34 * w)} ${f(-0.9 * h)}Z" fill="#86c8ff"/>` +
        `<g class="ip2-float" ${strokeAttr('#86c8ff', lw(0.022))}>` +
        `<circle cx="${f(0.46 * w)}" cy="${f(-1.06 * h)}" r="${f(0.036 * w)}"/>` +
        `<circle cx="${f(0.56 * w)}" cy="${f(-1.18 * h)}" r="${f(0.05 * w)}"/></g>`
      )
    case 'halo':
      return `<ellipse class="ip2-float" cx="0" cy="${f(-1.13 * h)}" rx="${f(0.26 * w)}" ry="${f(0.072 * w)}" transform="rotate(-14 0 ${f(-1.13 * h)})" ${strokeAttr('#b9a8ff', lw(0.045))}/>`
    case 'crown':
      return `<path d="M${f(-0.21 * w)} ${f(-0.93 * h)}L${f(-0.17 * w)} ${f(-1.15 * h)}L${f(-0.07 * w)} ${f(-1.01 * h)}L0 ${f(-1.2 * h)}L${f(0.07 * w)} ${f(-1.01 * h)}L${f(0.17 * w)} ${f(-1.15 * h)}L${f(0.21 * w)} ${f(-0.93 * h)}Z" fill="#9cc8ff" stroke="#9cc8ff" stroke-width="${f(lw(0.025))}" stroke-linejoin="round"/>`
    case 'moon': {
      const x = 0.36 * w
      const y = -1.0 * h
      const r = 0.115 * w
      // Crescent moon: outer major arc (CCW) closed by inner minor arc (CW), no clip/mask IDs needed.
      return `<path class="ip2-float" d="M${f(x + r * 0.12)} ${f(y - r * 0.99)}A${f(r)} ${f(r)} 0 1 0 ${f(x + r * 0.96)} ${f(y + r * 0.28)}A${f(r * 0.82)} ${f(r * 0.82)} 0 0 1 ${f(x + r * 0.12)} ${f(y - r * 0.99)}Z" fill="#ffc93c"/>`
    }
    case 'feathers':
      return (
        `<g fill="${WHITE}" stroke="rgba(16,32,58,.28)" stroke-width="${f(lw(0.016))}">` +
        (
          [
            [-0.07, -1.03, -26],
            [0, -1.07, 0],
            [0.07, -1.03, 26],
          ] as const
        )
          .map(
            ([x, y, deg]) =>
              `<ellipse cx="${f(x * w)}" cy="${f(y * h)}" rx="${f(0.034 * w)}" ry="${f(0.088 * w)}" transform="rotate(${deg} ${f(x * w)} ${f(y * h)})"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'goggles':
      return (
        `<path d="M${f(-0.4 * w)} ${f(-0.88 * h)}Q0 ${f(-0.98 * h)} ${f(0.4 * w)} ${f(-0.88 * h)}" ${strokeAttr('#4ea8e0', lw(0.048))}/>` +
        [-1, 1]
          .map(
            (s) =>
              `<circle cx="${f(s * 0.13 * w)}" cy="${f(-0.94 * h)}" r="${f(0.095 * w)}" fill="#c9ecff" stroke="#4ea8e0" stroke-width="${f(lw(0.035))}"/>`,
          )
          .join('')
      )
    case 'scarf':
      return (
        `<path d="M${f(0.3 * w)} ${f(-0.5 * h)}Q${f(0.5 * w)} ${f(-0.48 * h)} ${f(0.62 * w)} ${f(-0.4 * h)}L${f(0.52 * w)} ${f(-0.34 * h)}Q${f(0.44 * w)} ${f(-0.4 * h)} ${f(0.28 * w)} ${f(-0.42 * h)}Z" ${fillEdgeAttr('#6cbcec', w)}/>` +
        bandSvg(w, h, '#7cc8f2')
      )
    case 'orb': {
      const y = -1.16 * h
      return (
        `<g class="ip2-float">` +
        `<circle cx="0" cy="${f(y)}" r="${f(0.13 * w)}" fill="rgba(255,178,36,.24)"/>` +
        `<circle cx="0" cy="${f(y)}" r="${f(0.078 * w)}" fill="#ffb224"/></g>`
      )
    }
    case 'cloudScarf':
      return (
        `<path d="M${f(-0.32 * w)} ${f(-0.5 * h)}Q${f(-0.56 * w)} ${f(-0.46 * h)} ${f(-0.64 * w)} ${f(-0.36 * h)}L${f(-0.5 * w)} ${f(-0.34 * h)}Q${f(-0.44 * w)} ${f(-0.42 * h)} ${f(-0.28 * w)} ${f(-0.43 * h)}Z" ${fillEdgeAttr('#b4bcff', w)}/>` +
        bandSvg(w, h, '#c3c9ff') +
        [-0.26, 0.04, 0.3].map((x) => cloudSvg(x * w, -0.5 * h, 0.04 * w, `fill="${WHITE}"`)).join('')
      )
    case 'thought':
      return (
        `<g class="ip2-float" fill="${WHITE}" stroke="#7a8bff" stroke-width="${f(lw(0.025))}">` +
        `<circle cx="${f(0.32 * w)}" cy="${f(-1.02 * h)}" r="${f(0.026 * w)}"/>` +
        `<circle cx="${f(0.4 * w)}" cy="${f(-1.1 * h)}" r="${f(0.036 * w)}"/>` +
        cloudSvg(0.52 * w, -1.22 * h, 0.072 * w, '') +
        '</g>'
      )
    case 'braces':
      return [-1, 1]
        .map((s) => {
          const x = s * 0.56 * w
          const k = -s * 0.07 * w
          const d =
            `M${f(x + k)} ${f(-0.94 * h)}Q${f(x)} ${f(-0.94 * h)} ${f(x)} ${f(-0.86 * h)}` +
            `L${f(x)} ${f(-0.8 * h)}Q${f(x)} ${f(-0.76 * h)} ${f(x - k * 0.7)} ${f(-0.76 * h)}` +
            `Q${f(x)} ${f(-0.76 * h)} ${f(x)} ${f(-0.72 * h)}L${f(x)} ${f(-0.66 * h)}` +
            `Q${f(x)} ${f(-0.58 * h)} ${f(x + k)} ${f(-0.58 * h)}`
          return (
            `<path d="${d}" ${strokeAttr('#5b6678', lw(0.085))}/>` +
            `<path d="${d}" ${strokeAttr(WHITE, lw(0.05))}/>`
          )
        })
        .join('')
    case 'headphones':
      return (
        `<path d="M${f(-0.5 * w)} ${f(-0.72 * h)}A${f(0.5 * w)} ${f(0.4 * h)} 0 0 1 ${f(0.5 * w)} ${f(-0.72 * h)}" ${strokeAttr('rgba(16,32,58,.24)', lw(0.095))}/>` +
        `<path d="M${f(-0.5 * w)} ${f(-0.72 * h)}A${f(0.5 * w)} ${f(0.4 * h)} 0 0 1 ${f(0.5 * w)} ${f(-0.72 * h)}" ${strokeAttr(WHITE, lw(0.065))}/>` +
        [-1, 1]
          .map(
            (s) =>
              roundRect(
                s * 0.5 * w,
                -0.7 * h,
                0.15 * w,
                0.26 * w,
                0.07 * w,
                `fill="${WHITE}" stroke="rgba(16,32,58,.24)" stroke-width="${f(lw(0.022))}"`,
              ) + roundRect(s * 0.52 * w, -0.7 * h, 0.05 * w, 0.16 * w, 0.025 * w, 'fill="#e3e7ef"'),
          )
          .join('')
      )
    case 'flame':
      return badgeSvg(
        w,
        h,
        (x, y, r) =>
          `<path d="M${f(x)} ${f(y - r * 0.7)}Q${f(x + r * 0.65)} ${f(y - r * 0.05)} ${f(x + r * 0.35)} ${f(y + r * 0.5)}Q${f(x)} ${f(y + r * 0.8)} ${f(x - r * 0.35)} ${f(y + r * 0.5)}Q${f(x - r * 0.6)} ${f(y)} ${f(x)} ${f(y - r * 0.7)}Z" fill="#ff6a2a"/>`,
      )
    case 'sprout':
      return (
        `<g class="ip2-sway" fill="#6be34a" stroke="#2f8a1f" stroke-width="${f(lw(0.022))}">` +
        (
          [
            [-52, 0.11],
            [0, 0.12],
            [52, 0.11],
          ] as const
        )
          .map(
            ([deg, len]) =>
              `<ellipse cx="0" cy="${f(-0.99 * h - len * w)}" rx="${f(0.05 * w)}" ry="${f(len * w)}" transform="rotate(${deg} 0 ${f(-0.99 * h)})"/>`,
          )
          .join('') +
        '</g>'
      )
    case 'sakura': {
      const x = -0.24 * w
      const y = -0.97 * h
      const leaves = [-2.5, 2.6]
        .map((a) => {
          const lx = x + Math.cos(a) * 0.09 * w
          const ly = y + Math.sin(a) * 0.06 * w
          return `<ellipse cx="${f(lx)}" cy="${f(ly)}" rx="${f(0.045 * w)}" ry="${f(0.022 * w)}" transform="rotate(${f((a * 180) / Math.PI)} ${f(lx)} ${f(ly)})" fill="#7fd36a"/>`
        })
        .join('')
      const petals = Array.from({ length: 5 }, (_, i) => {
        const a = (i / 5) * Math.PI * 2 - Math.PI / 2
        return `<circle cx="${f(x + Math.cos(a) * 0.05 * w)}" cy="${f(y + Math.sin(a) * 0.05 * w)}" r="${f(0.042 * w)}" fill="#ffd3e2" stroke="#f39abd" stroke-width="${f(lw(0.012))}"/>`
      }).join('')
      return (
        leaves +
        `<circle cx="${f(0.3 * w)}" cy="${f(-0.6 * h)}" r="${f(0.014 * w)}" fill="#b8456f"/>` +
        petals +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(0.023 * w)}" fill="#ffc93c"/>`
      )
    }
    case 'collar':
      return [-1, 1]
        .map(
          (s) =>
            `<ellipse cx="${f(s * 0.1 * w)}" cy="${f(-0.42 * h)}" rx="${f(0.11 * w)}" ry="${f(0.045 * w)}" transform="rotate(${s * 14} ${f(s * 0.1 * w)} ${f(-0.42 * h)})" ${fillEdgeAttr(WHITE, w)}/>`,
        )
        .join('')
    case 'clipboard': {
      const x = 0.26 * w
      const y = -0.52 * h
      return (
        roundRect(x, y, 0.18 * w, 0.22 * w, 0.03 * w, fillEdgeAttr('#ffd27a', w)) +
        roundRect(x, y + 0.01 * w, 0.13 * w, 0.16 * w, 0.015 * w, `fill="${WHITE}"`) +
        roundRect(x, y - 0.1 * w, 0.07 * w, 0.035 * w, 0.015 * w, 'fill="#e0861a"') +
        [-0.025, 0.04]
          .map(
            (dy) =>
              `<path d="M${f(x - 0.04 * w)} ${f(y + dy * w)}L${f(x - 0.02 * w)} ${f(y + (dy + 0.02) * w)}L${f(x + 0.04 * w)} ${f(y + (dy - 0.02) * w)}" ${strokeAttr('#2bb673', lw(0.018))}/>`,
          )
          .join('')
      )
    }
    case 'glasses':
      return (
        [
          ['#0b6475', 0.058],
          ['#62e2f5', 0.036],
        ] as const
      )
        .map(
          ([c, k]) =>
            [-1, 1]
              .map(
                (s) =>
                  `<circle cx="${f(s * 0.16 * w)}" cy="${f(-0.72 * h)}" r="${f(0.11 * w)}" ${strokeAttr(c, lw(k))}/>`,
              )
              .join('') +
            `<path d="M${f(-0.05 * w)} ${f(-0.73 * h)}Q0 ${f(-0.76 * h)} ${f(0.05 * w)} ${f(-0.73 * h)}" ${strokeAttr(c, lw(k))}/>`,
        )
        .join('')
    case 'beads':
      return (
        `<path d="M${f(-0.28 * w)} ${f(-0.86 * h)}L${f(-0.28 * w)} ${f(-1.1 * h)}L${f(0.28 * w)} ${f(-1.1 * h)}L${f(0.28 * w)} ${f(-0.86 * h)}" ${strokeAttr('#b7713a', lw(0.025))}/>` +
        Array.from(
          { length: 5 },
          (_, i) =>
            `<circle cx="${f((-0.18 + i * 0.09) * w)}" cy="${f(-1.1 * h)}" r="${f(0.046 * w)}" ${fillEdgeAttr(i % 2 ? WHITE : '#3fd6ea', w)}/>`,
        ).join('')
      )
    case 'hourglass': {
      const x = 0.26 * w
      const y = -0.52 * h
      const a = 0.072 * w
      const b = 0.105 * w
      return (
        `<path d="M${f(x - a)} ${f(y - b)}L${f(x + a)} ${f(y - b)}L${f(x)} ${f(y)}L${f(x + a)} ${f(y + b)}L${f(x - a)} ${f(y + b)}L${f(x)} ${f(y)}Z" ${fillEdgeAttr('#e9fff8', w)}/>` +
        `<path d="M${f(x - a * 0.6)} ${f(y + b)}L${f(x)} ${f(y + b * 0.4)}L${f(x + a * 0.6)} ${f(y + b)}Z" fill="#2bb673"/>` +
        [-b, b].map((dy) => roundRect(x, y + dy, a * 2.6, 0.032 * w, 0.015 * w, 'fill="#ffc24a"')).join('')
      )
    }
    case 'helmet':
      return (
        roundRect(0, -0.72 * h, 0.74 * w, 0.34 * h, 0.15 * w, fillEdgeAttr('#e8edf5', w)) +
        [-1, 1]
          .map(
            (s) =>
              `<circle cx="${f(s * 0.48 * w)}" cy="${f(-0.72 * h)}" r="${f(0.1 * w)}" ${fillEdgeAttr(WHITE, w)}/>` +
              `<circle cx="${f(s * 0.48 * w)}" cy="${f(-0.72 * h)}" r="${f(0.045 * w)}" fill="#56688a"/>`,
          )
          .join('')
      )
    case 'antenna':
      return (
        `<path d="M0 ${f(-0.98 * h)}L0 ${f(-1.18 * h)}" ${strokeAttr('#9aa6b8', lw(0.03))}/>` +
        `<circle class="ip2-pulse" cx="0" cy="${f(-1.2 * h)}" r="${f(0.058 * w)}" fill="#ff4d4d"/>`
      )
    case 'bandage': {
      const x = 0.14 * w
      const y = -0.93 * h
      return (
        `<g transform="translate(${f(x)} ${f(y)}) rotate(-23)">` +
        roundRect(0, 0, 0.32 * w, 0.1 * w, 0.05 * w, fillEdgeAttr('#ffc89a', w)) +
        roundRect(0, 0, 0.1 * w, 0.08 * w, 0.015 * w, 'fill="#f2a477"') +
        '</g>'
      )
    }
    case 'coil':
      return [-0.44, -0.36, -0.28]
        .map(
          (dy) =>
            `<ellipse cx="0" cy="${f(dy * h)}" rx="${f(0.14 * w)}" ry="${f(0.035 * w)}" transform="rotate(-7 0 ${f(dy * h)})" ${strokeAttr(WHITE, lw(0.04))}/>`,
        )
        .join('')
    case 'compass': {
      const x = 0.04 * w
      const y = -1.14 * h
      const r = 0.102 * w
      return (
        `<g class="ip2-sway">` +
        `<path d="M${f(x - r * 0.5)} ${f(y + r * 0.8)}L${f(x)} ${f(y + r * 1.6)}L${f(x + r * 0.5)} ${f(y + r * 0.8)}Z" fill="#f2a623"/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" ${fillEdgeAttr('#f2a623', w)}/>` +
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.72)}" fill="${WHITE}"/>` +
        `<path d="M${f(x)} ${f(y - r * 0.62)}L${f(x + r * 0.16)} ${f(y)}L${f(x - r * 0.16)} ${f(y)}Z" fill="#ff4d4d"/>` +
        `<path d="M${f(x)} ${f(y + r * 0.62)}L${f(x + r * 0.16)} ${f(y)}L${f(x - r * 0.16)} ${f(y)}Z" fill="#9aa6b8"/></g>`
      )
    }
    case 'heart': {
      const x = 0.32 * w
      const y = -0.98 * h
      const s = 0.105 * w
      return `<path class="ip2-float" d="M${f(x)} ${f(y + s * 0.8)}C${f(x - s * 1.3)} ${f(y - s * 0.1)} ${f(x - s * 0.6)} ${f(y - s * 1.1)} ${f(x)} ${f(y - s * 0.35)}C${f(x + s * 0.6)} ${f(y - s * 1.1)} ${f(x + s * 1.3)} ${f(y - s * 0.1)} ${f(x)} ${f(y + s * 0.8)}Z" fill="${WHITE}" stroke="#e0392b" stroke-width="${f(lw(0.03))}" stroke-linejoin="round"/>`
    }
    case 'cycle':
      return badgeSvg(
        w,
        h,
        (x, y, r) =>
          `<path d="M${f(x + r * 0.45)} ${f(y - r * 0.15)}A${f(r * 0.48)} ${f(r * 0.48)} 0 0 1 ${f(x - r * 0.4)} ${f(y + r * 0.25)}" ${strokeAttr('#e0392b', lw(0.02))}/>` +
          `<path d="M${f(x - r * 0.45)} ${f(y + r * 0.15)}A${f(r * 0.48)} ${f(r * 0.48)} 0 0 1 ${f(x + r * 0.4)} ${f(y - r * 0.25)}" ${strokeAttr('#e0392b', lw(0.02))}/>`,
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

function renderFace(look: Look, face: Face, w: number, h: number): string {
  const plate = look.plate
    ? `<rect x="${f(-0.33 * w)}" y="${f(-0.86 * h)}" width="${f(0.66 * w)}" height="${f(0.3 * h)}" rx="${f(0.13 * w)}" fill="${look.plate.fill}"/>`
    : ''
  const ink = look.plate?.ink ?? look.ink ?? INK
  const ey = -0.72 * h
  const ex = 0.15 * w
  const r = 0.046 * w
  const sw = Math.max(0.85, w * 0.032)

  const cheeks =
    look.cheeks && face !== 'closed'
      ? [-1, 1]
          .map(
            (s) =>
              `<ellipse cx="${f(s * 0.27 * w)}" cy="${f(-0.65 * h)}" rx="${f(0.062 * w)}" ry="${f(0.042 * w)}" fill="rgba(255,128,150,.55)"/>`,
          )
          .join('')
      : ''

  let eyes: string
  if (face === 'happy') {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex - r * 1.15)} ${f(ey + r * 0.2)}Q${f(s * ex)} ${f(ey - r * 1.35)} ${f(s * ex + r * 1.15)} ${f(ey + r * 0.2)}" ${strokeAttr(ink, sw)}/>`,
      )
      .join('')
  } else if (face === 'closed') {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex - r * 1.15)} ${f(ey - r * 0.1)}Q${f(s * ex)} ${f(ey + r * 1.05)} ${f(s * ex + r * 1.15)} ${f(ey - r * 0.1)}" ${strokeAttr(ink, sw)}/>`,
      )
      .join('')
  } else if (face === 'x') {
    const d = r * 1.05
    eyes = [-1, 1]
      .map(
        (s) =>
          `<path d="M${f(s * ex - d)} ${f(ey - d)}l${f(2 * d)} ${f(2 * d)}m0 ${f(-2 * d)}l${f(-2 * d)} ${f(2 * d)}" ${strokeAttr(ink, sw * 0.95)}/>`,
      )
      .join('')
  } else if (face === 'wink') {
    eyes =
      `<ellipse cx="${f(-ex)}" cy="${f(ey)}" rx="${f(r * 0.95)}" ry="${f(r * 1.12)}" fill="${ink}"/>` +
      `<path d="M${f(ex - r * 1.15)} ${f(ey - r * 0.1)}Q${f(ex)} ${f(ey + r * 1.05)} ${f(ex + r * 1.15)} ${f(ey - r * 0.1)}" ${strokeAttr(ink, sw)}/>`
  } else {
    eyes = [-1, 1]
      .map(
        (s) =>
          `<ellipse class="ip2-eye" cx="${f(s * ex)}" cy="${f(ey)}" rx="${f(r)}" ry="${f(r)}" fill="${ink}"/>`,
      )
      .join('')
  }

  const brows = look.brow
    ? [-1, 1]
        .map((s) => {
          const k = look.brow === 'stern' ? 1 : -1
          return `<path d="M${f(s * (ex + r * 1.5))} ${f(ey - r * (2.0 + 0.4 * k))}L${f(s * (ex - r * 0.75))} ${f(ey - r * (2.0 - 0.4 * k))}" ${strokeAttr(ink, sw * 0.9)}/>`
        })
        .join('')
    : ''

  const my = -0.625 * h
  let mouth: string
  if (look.mouth === 'beak') {
    mouth = `<path d="M${f(-0.065 * w)} ${f(my - r * 1.0)}L${f(0.065 * w)} ${f(my - r * 1.0)}L0 ${f(my + r * 0.55)}Z" fill="#f5a524"/>`
  } else if (face === 'happy') {
    mouth = `<path d="M${f(-0.068 * w)} ${f(my - r * 0.25)}Q0 ${f(my + r * 2.1)} ${f(0.068 * w)} ${f(my - r * 0.25)}Z" fill="${ink}"/>`
  } else if (face === 'x') {
    mouth = `<path d="M${f(-0.07 * w)} ${f(my)}q${f(0.023 * w)} ${f(-r * 0.9)} ${f(0.046 * w)} 0t${f(0.046 * w)} 0t${f(0.046 * w)} 0" ${strokeAttr(ink, sw * 0.85)}/>`
  } else if (face === 'closed') {
    mouth = `<ellipse cx="0" cy="${f(my + r * 0.25)}" rx="${f(r * 0.52)}" ry="${f(r * 0.65)}" fill="${ink}"/>`
  } else if (look.mouth === 'wavy') {
    mouth = `<path d="M${f(-0.06 * w)} ${f(my - r * 0.35)}Q${f(-0.03 * w)} ${f(my - r * 1.25)} 0 ${f(my - r * 0.35)}Q${f(0.03 * w)} ${f(my + r * 0.5)} ${f(0.06 * w)} ${f(my - r * 0.35)}" ${strokeAttr(ink, sw * 0.85)}/>`
  } else {
    mouth = `<path d="M${f(-0.052 * w)} ${f(my - r * 0.2)}Q0 ${f(my + r * 1.15)} ${f(0.052 * w)} ${f(my - r * 0.2)}" ${strokeAttr(ink, sw * 0.9)}/>`
  }

  return plate + cheeks + eyes + brows + mouth
}

function renderChestMark(kind: FigureKind, w: number, h: number): string {
  const paths = chestPaths(kind)
  if (!paths.length) return ''
  const m = (0.38 * w) / 24
  return (
    `<g transform="translate(${f(-12 * m)} ${f(-0.34 * h - 12 * m)}) scale(${f(m)})" fill="${WHITE}" fill-rule="evenodd">` +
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
): { defs: string; svg: string } {
  const look = LOOKS[kind]
  const dark = luma(look.body) < 88
  const rim = dark ? 'rgba(255,255,255,.18)' : 'rgba(16,32,58,.1)'
  const path = gumdropPath(w, h)
  const clipId = `${idPrefix}clip`
  const shadeId = `${idPrefix}sh`
  const bodyGradId = `${idPrefix}bg`

  const defs =
    `<clipPath id="${clipId}"><path d="${path}"/></clipPath>` +
    `<linearGradient id="${shadeId}" x1="-10%" y1="40%" x2="105%" y2="80%"><stop offset="0" stop-color="#10203a" stop-opacity="0"/><stop offset="1" stop-color="#10203a" stop-opacity=".13"/></linearGradient>` +
    (look.gradient
      ? `<linearGradient id="${bodyGradId}" x1="0" y1="0" x2="0" y2="1"><stop offset=".3" stop-color="${look.gradient[0]}"/><stop offset="1" stop-color="${look.gradient[1]}"/></linearGradient>`
      : '')

  const bodyFill = look.gradient ? `url(#${bodyGradId})` : look.body
  const svg =
    renderWearLayer(look.wear, 'back', w, h) +
    `<path d="${path}" fill="${bodyFill}" stroke="${rim}" stroke-width="${f(Math.max(0.55, w * 0.02))}"/>` +
    `<rect x="${f(-w)}" y="${f(-h * 1.1)}" width="${f(w * 2)}" height="${f(h * 1.2)}" fill="url(#${shadeId})" clip-path="url(#${clipId})"/>` +
    renderWearLayer(look.wear, 'over', w, h) +
    renderChestMark(kind, w, h) +
    renderFace(look, face, w, h) +
    renderWearLayer(look.wear, 'front', w, h)

  return { defs, svg }
}

/** White mitten glove with thumb nub, drawn around `(x, y)`. */
function mittenSvg(x: number, y: number, r: number, side: -1 | 1): string {
  const sw = f(Math.max(0.55, r * 0.16))
  return (
    `<g fill="${WHITE}" stroke="${EDGE}" stroke-width="${sw}">` +
    `<circle cx="${f(x - side * r * 0.68)}" cy="${f(y - r * 0.42)}" r="${f(r * 0.42)}"/>` +
    `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}"/></g>`
  )
}

const AVATAR_LIVE_CSS =
  '.ip2-char{transform-origin:20px 36px;animation:ip2-bob 1.5s ease-in-out infinite}' +
  '@keyframes ip2-bob{0%,100%{transform:translateY(0) scale(1,1)}50%{transform:translateY(-1.4px) scale(.98,1.03)}}' +
  '.ip2-float{transform-box:fill-box;transform-origin:center;animation:ip2-fl 1.8s ease-in-out infinite}' +
  '@keyframes ip2-fl{50%{transform:translateY(-1.3px)}}' +
  '.ip2-sway{transform-box:fill-box;transform-origin:50% 100%;animation:ip2-sw 2s ease-in-out infinite}' +
  '@keyframes ip2-sw{25%{transform:rotate(6deg)}75%{transform:rotate(-6deg)}}' +
  '.ip2-twinkle{transform-box:fill-box;transform-origin:center;animation:ip2-tw 1.6s ease-in-out infinite}' +
  '@keyframes ip2-tw{50%{transform:scale(.76);opacity:.65}}' +
  '.ip2-pulse{animation:ip2-pl 1.4s ease-in-out infinite}@keyframes ip2-pl{50%{opacity:.4}}' +
  '@media (prefers-reduced-motion:reduce){*{animation:none!important}}'

/** 40×40 IP 2.0 avatar SVG data URI; `live` adds gentle breathing and accessory motion. */
export function renderIp2AvatarSvg(kind: FigureKind, live = false): string {
  const look = LOOKS[kind]
  const w = 22.5
  const h = w * 1.02
  const cx = 20
  const cy = 36
  const dark = luma(look.body) < 88
  const bgTop = dark ? tintHex(look.body, 0.84) : tintHex(look.body, 0.9)
  const bgBot = dark ? tintHex(look.body, 0.72) : tintHex(look.body, 0.8)
  const { defs, svg } = renderGumdropCore(kind, 'open', w, h, 'a-')
  const armW = f(w * 0.16)
  const arms =
    `<g stroke="${look.body}" stroke-width="${armW}" stroke-linecap="round">` +
    `<line x1="${f(-0.38 * w)}" y1="${f(-0.46 * h)}" x2="${f(-0.56 * w)}" y2="${f(-0.34 * h)}"/>` +
    `<line x1="${f(0.38 * w)}" y1="${f(-0.46 * h)}" x2="${f(0.56 * w)}" y2="${f(-0.34 * h)}"/></g>`
  const feet =
    `<g fill="${WHITE}" stroke="${EDGE}" stroke-width=".55">` +
    `<ellipse cx="${f(-0.2 * w)}" cy="${f(0.02 * w)}" rx="${f(0.17 * w)}" ry="${f(0.085 * w)}"/>` +
    `<ellipse cx="${f(0.2 * w)}" cy="${f(0.02 * w)}" rx="${f(0.17 * w)}" ry="${f(0.085 * w)}"/></g>`
  const gloves = mittenSvg(-0.56 * w, -0.34 * h, w * 0.11, -1) + mittenSvg(0.56 * w, -0.34 * h, w * 0.11, 1)

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">` +
    (live ? `<style>${AVATAR_LIVE_CSS}</style>` : '') +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bgTop}"/><stop offset="1" stop-color="${bgBot}"/></linearGradient>${defs}</defs>` +
    `<rect width="40" height="40" fill="url(#g)"/>` +
    `<g class="ip2-char" transform="translate(${cx} ${cy})">${arms}${svg}${feet}${gloves}</g></svg>`
  )
}

export const RIG_WEAR_MOTION_CSS =
  '.ip2-float{transform-box:fill-box;transform-origin:center;animation:ip2-rfl calc(var(--t)*2.2s) ease-in-out infinite}' +
  '@keyframes ip2-rfl{50%{transform:translateY(-1.4px)}}' +
  '.ip2-sway{transform-box:fill-box;transform-origin:50% 100%;animation:ip2-rsw calc(var(--t)*2.4s) ease-in-out infinite}' +
  '@keyframes ip2-rsw{25%{transform:rotate(5deg)}75%{transform:rotate(-5deg)}}' +
  '.ip2-twinkle{transform-box:fill-box;transform-origin:center;animation:ip2-rtw calc(var(--t)*2s) ease-in-out infinite}' +
  '@keyframes ip2-rtw{50%{transform:scale(.78);opacity:.65}}' +
  '.ip2-pulse{animation:ip2-rpl calc(var(--t)*1.8s) ease-in-out infinite}@keyframes ip2-rpl{50%{opacity:.45}}'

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
  const armL =
    `<g class="r-la"><path d="M7.5 25L-1.5 27.2" stroke="${look.body}" stroke-width="5.2" stroke-linecap="round"/>` +
    `${mittenSvg(-2.2, 27.2, 3.6, -1)}</g>`
  const armR =
    `<g class="r-ra"><path d="M32.5 25L41.5 27.2" stroke="${look.body}" stroke-width="5.2" stroke-linecap="round"/>` +
    `${mittenSvg(42.2, 27.2, 3.6, 1)}</g>`
  const footL = `<g class="r-lf"><ellipse cx="13.5" cy="41.4" rx="5.2" ry="2.7" ${fillEdgeAttr(WHITE, w)}/></g>`
  const footR = `<g class="r-rf"><ellipse cx="26.5" cy="41.4" rx="5.2" ry="2.7" ${fillEdgeAttr(WHITE, w)}/></g>`
  return { defs, body, armL, armR, footL, footR }
}
