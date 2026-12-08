import { chestPaths, type FigureKind, LOOKS, type Look } from '../home/stage/looks'
import { EDGE, f, fillEdgeAttr, INK, renderWearLayer, strokeAttr, WHITE } from './ip2Wear'
import type { Face } from './personaModel'

/*
 * IP 2.0 SVG renderer (docs/brand/ip-v2): single high-craft vector engine for all 25 matte gumdrop characters
 * across avatars, bot role pickers, 14-action mascot scenes, and the website. Shares colors, wear lists, chest
 * marks and character temperaments with `home/stage/looks.ts` so canvas, SVG, and 3D never drift.
 */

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
