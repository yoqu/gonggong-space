import type { WearKey } from '../home/stage/looks'

export const INK = '#10203a'
export const WHITE = '#fff'
export const EDGE = 'rgba(16,32,58,.15)'

export const f = (n: number) => Number(n.toFixed(2))

export const strokeAttr = (c: string, sw: number) =>
  `fill="none" stroke="${c}" stroke-width="${f(sw)}" stroke-linecap="round" stroke-linejoin="round"`

export const fillEdgeAttr = (fill: string, w: number) =>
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

export function renderWearLayer(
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
