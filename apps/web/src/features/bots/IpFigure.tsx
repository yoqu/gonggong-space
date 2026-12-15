import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { cx } from '../../lib/cx'
import { type FigureKind, LOOKS } from '../home/stage/looks'
import { moodAction } from './agentFigures'
import { faceForMood, type IpLod, type IpMood, phaseDelaySec, resolveIpLod } from './ip2Svg'
import { AgentCanvas, type TravelEffect } from './rig/AgentCanvas'
import type { Action } from './rig/motion'
import './ip-figure.css'

export interface IpFigureProps {
  kind: FigureKind
  size: number
  lod?: IpLod
  mood?: IpMood
  /** Enables active personality breathing/wear motion (auto-on for running & stage hero). */
  live?: boolean
  action?: Action
  onTravel?: TravelEffect
  /** Holds all animation still (e.g. offscreen or secondary actor). */
  still?: boolean
  /** Deterministic seed (e.g. bot.id) to stagger blinking/breathing phases across parallel avatars. */
  phaseSeed?: string
  /** Eye gaze offset in -1..1 on each axis. */
  gaze?: [number, number]
  /** Enables click-to-poke Q-elastic squish feedback on larger stage views. */
  interactive?: boolean
  /** One-shot celebratory reaction (e.g. `'hop'` when selected in RolePicker). */
  reaction?: 'hop'
  /** Theme-adaptive backdrop (`theme`), static pastel (`pastel`), or transparent (`none`). */
  backdrop?: 'theme' | 'pastel' | 'none'
  label?: string
  className?: string
}

/** Shared frame for all articulated characters. */
export function IpFigure({
  kind,
  size,
  lod = 'auto',
  mood = 'online',
  live,
  action,
  onTravel,
  still = false,
  phaseSeed,
  gaze,
  interactive = false,
  reaction,
  backdrop,
  label,
  className,
}: IpFigureProps) {
  const resolvedLod = resolveIpLod(size, lod)
  const resolvedBackdrop = backdrop ?? (resolvedLod === 'stage' ? 'none' : 'theme')
  const isLive = live ?? (mood === 'running' || resolvedLod === 'stage')
  const [poked, setPoked] = useState(false)
  const pokeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (pokeTimer.current) clearTimeout(pokeTimer.current)
    },
    [],
  )

  const activeReaction = still || mood !== 'online' ? undefined : poked ? 'poke' : reaction
  const face = activeReaction ? 'happy' : faceForMood(mood)
  const { body, temperament } = LOOKS[kind]
  const phase = useMemo(() => (phaseSeed ? phaseDelaySec(phaseSeed) : 0), [phaseSeed])

  const triggerPoke = () => {
    if (!interactive || still || mood !== 'online') return
    setPoked(true)
    if (pokeTimer.current) clearTimeout(pokeTimer.current)
    pokeTimer.current = setTimeout(() => setPoked(false), 460)
  }

  const classes = cx(
    'ip2-fig',
    resolvedBackdrop !== 'none' && 'ip2-fig--clipped',
    isLive && 'ip2-fig--live',
    interactive && 'ip2-fig--interactive',
    className,
  )
  return (
    <AgentCanvas
      kind={kind}
      onTravel={onTravel}
      size={size}
      still={still}
      gaze={gaze}
      phase={phaseSeed ? phase : undefined}
      action={activeReaction ? 'done' : mood === 'online' && action ? action : moodAction[mood]}
      className={classes}
      data-lod={resolvedLod}
      data-mood={mood}
      data-face={face}
      data-idle={temperament.idle}
      data-still={still ? 'true' : undefined}
      data-poked={poked ? 'true' : undefined}
      data-reaction={activeReaction}
      data-backdrop={resolvedBackdrop}
      style={{ '--ip-body': body } as CSSProperties}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      onClick={interactive ? triggerPoke : undefined}
    />
  )
}

export interface IpPerchProps {
  kind: FigureKind
  mood?: IpMood
  listening?: boolean
  gaze?: [number, number]
  width?: number
  label?: string
  className?: string
}

/** Peeking character perched on the chat composer's top edge. */
export function IpPerch({
  kind,
  mood = 'online',
  listening,
  gaze,
  width = 46,
  label,
  className,
}: IpPerchProps) {
  const height = Math.round((width * 32) / 48)
  return (
    <AgentCanvas
      kind={kind}
      size={width}
      gaze={gaze}
      action={listening && mood === 'online' ? 'ask' : moodAction[mood]}
      className={cx('ip2-perch', className)}
      data-mood={mood}
      style={{ marginTop: height - width }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  )
}
