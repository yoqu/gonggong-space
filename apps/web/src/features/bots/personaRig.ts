import type { MascotAction, MascotMove } from '../../ui'
import { AGENT_SPEC } from './agentActs'
import { RIG_WEAR_MOTION_CSS, renderIp2RigParts } from './ip2Svg'
import { PERSONA_SPEC } from './personaActs'
import type { Persona } from './personaModel'
import { HOPS, profileOf } from './rigHops'
import { ARMS, GAITS, IDLES, RIG_BASE, type RigActResult, type RigOpts } from './rigPrimitives'

const ALL_SPEC = { ...PERSONA_SPEC, ...AGENT_SPEC }
const rigCache = new Map<string, string>()

/** Renders one self-contained animated IP 2.0 SVG document for any persona/agent across all 14 states and moves. */
export function rigScene(ip: Persona, act: MascotAction | MascotMove, opts: RigOpts = {}): string {
  const key = `${ip.key}|${act}|${opts.compact ? 1 : 0}|${opts.still ? 1 : 0}`
  const cached = rigCache.get(key)
  if (cached) return cached
  const profile = profileOf(ip.key)
  const T = ip.tempo || 1
  let r: RigActResult
  if (act === 'walk') {
    r = GAITS[profile.gait](ip, T)
  } else if (act === 'hop') {
    r = HOPS[profile.hop](ip)
  } else {
    const specFn = ALL_SPEC[ip.key]?.[act]
    r = specFn ? specFn(ip, T, opts) : { css: ARMS[profile.arms] + IDLES[profile.idle](T) }
  }
  const faceKey = r.face || (act === 'hop' ? 'happy' : 'open')
  const own = r.noOwn ? '' : RIG_WEAR_MOTION_CSS.replaceAll('var(--t)', String(T))
  const animRule = opts.still
    ? '*{animation:none!important}'
    : '@media (prefers-reduced-motion:reduce){*{animation:none!important}}'
  const css = RIG_BASE + (r.css || '') + own + animRule
  const parts = renderIp2RigParts(ip.figure, faceKey)

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-22 -24 84 82" style="--t:${T}"><style>${css}</style>` +
    `<defs>${parts.defs}</defs>` +
    `<ellipse class="r-shadow" cx="20" cy="46.5" rx="14" ry="1.8" fill="#000" opacity=".12"/>${r.back || ''}` +
    `<g class="r-root"><g class="r-lean">${parts.footL}${parts.footR}` +
    `<g class="r-body"><g class="r-spin">${parts.body}</g></g>` +
    `${parts.armL}${parts.armR}${r.held || ''}</g></g>${r.front || ''}</svg>`
  rigCache.set(key, svg)
  return svg
}
