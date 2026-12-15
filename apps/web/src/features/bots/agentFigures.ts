import { AGENT_KINDS, AGENT_META, type AgentKind } from '@gonggong/protocol'
import { t } from '../../i18n'
import type { MascotAction, MascotMove } from '../../ui'
import type { IpMood } from './ip2Svg'

const agentFigure = (kind: AgentKind) => ({
  ...AGENT_META[kind].color,
  key: `agent-${kind}` as const,
  figure: kind,
  name: AGENT_META[kind].name,
  mix: t('Agent 形象'),
  line: t('按 Bot 的 Agent 出图，一眼看出用的是哪家'),
})

export const AGENT_FIGURES = Object.fromEntries(
  AGENT_KINDS.map((kind) => [kind, agentFigure(kind)]),
) as Record<AgentKind, ReturnType<typeof agentFigure>>

export type AgentPose = 'idle' | 'work' | 'done' | 'ask' | 'error' | 'sleep'

export const isAgent = (kind: string): kind is AgentKind => Object.hasOwn(AGENT_META, kind)

export const hasRig = (kind: string): kind is import('./rig/motion').RigKind =>
  kind === 'gong' || kind === 'hammock' || kind === 'steps' || isAgent(kind)

export const moodAction: Record<IpMood, MascotAction> = {
  online: 'idle',
  running: 'type',
  offline: 'sleep',
  awaiting: 'ask',
  error: 'error',
}

export const actionPose: Record<MascotAction | MascotMove, AgentPose> = {
  idle: 'idle',
  wave: 'idle',
  think: 'work',
  ask: 'ask',
  raise: 'ask',
  wait: 'ask',
  type: 'work',
  carry: 'work',
  run: 'work',
  done: 'done',
  error: 'error',
  sleep: 'sleep',
  walk: 'idle',
  hop: 'done',
}

// Resolve hashed URLs at build time. Only the poses actually displayed should cost a network request.
const art = import.meta.glob<string>('./painted/*.webp', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})

export function agentArt(kind: import('./rig/motion').RigKind, pose: AgentPose) {
  const url = art[`./painted/${kind}-${pose}.webp`]
  if (!url) throw new Error(`Missing agent artwork for ${kind} / ${pose}`)
  return url
}
