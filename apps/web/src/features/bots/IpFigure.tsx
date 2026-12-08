import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cx } from '../../lib/cx'
import type { FigureKind } from '../home/stage/looks'
import {
  faceForMood,
  type IpLod,
  type IpMood,
  phaseDelaySec,
  renderIp2AvatarInner,
  renderIp2PerchInner,
  resolveIpLod,
} from './ip2Svg'
import './ip-figure.css'

export interface IpFigureProps {
  kind: FigureKind
  size: number
  lod?: IpLod
  mood?: IpMood
  /** Enables active personality breathing/wear motion (auto-on for running & stage hero). */
  live?: boolean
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

/**
 * Unified inline SVG renderer for all 25 IP 2.0 matte gumdrop characters.
 * Replaces sandboxed data-URI `<img>` tags so avatars inherit theme CSS variables,
 * adapt detail by 4-tier semantic LOD, stagger animations, and respond to interaction.
 */
export function IpFigure({
  kind,
  size,
  lod = 'auto',
  mood = 'online',
  live,
  still = false,
  phaseSeed,
  gaze,
  interactive = false,
  reaction,
  backdrop,
  label,
  className,
}: IpFigureProps) {
  const uid = useId().replace(/:/g, '')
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

  const activeReaction = poked ? 'poke' : reaction
  const face = activeReaction ? 'happy' : faceForMood(mood)
  const { viewBox, bodyColor, tempo, idle, innerHtml } = useMemo(
    () =>
      renderIp2AvatarInner(kind, {
        lod: resolvedLod,
        mood: poked ? 'online' : mood,
        face,
        gaze,
        idPrefix: `ip-${uid}-`,
        backdrop: resolvedBackdrop,
      }),
    [kind, resolvedLod, poked, mood, face, gaze?.[0], gaze?.[1], uid, resolvedBackdrop],
  )

  const phase = useMemo(() => (phaseSeed ? phaseDelaySec(phaseSeed) : 0), [phaseSeed])

  const triggerPoke = () => {
    if (!interactive) return
    setPoked(true)
    if (pokeTimer.current) clearTimeout(pokeTimer.current)
    pokeTimer.current = setTimeout(() => setPoked(false), 460)
  }

  return (
    <svg
      className={cx(
        'ip2-fig',
        resolvedBackdrop !== 'none' && 'ip2-fig--clipped',
        isLive && 'ip2-fig--live',
        interactive && 'ip2-fig--interactive',
        className,
      )}
      width={size}
      height={size}
      viewBox={viewBox}
      data-kind={kind}
      data-lod={resolvedLod}
      data-mood={mood}
      data-face={face}
      data-idle={idle}
      data-still={still ? 'true' : undefined}
      data-poked={poked ? 'true' : undefined}
      data-reaction={activeReaction}
      style={
        {
          '--ip-body': bodyColor,
          '--ip-t': tempo,
          '--ip-phase': `${phase}s`,
        } as CSSProperties
      }
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      onClick={interactive ? triggerPoke : undefined}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: deterministic internal SVG generator from static look data
      dangerouslySetInnerHTML={{ __html: innerHtml }}
    />
  )
}

export interface IpPerchProps {
  kind: FigureKind
  mood?: IpMood
  gaze?: [number, number]
  width?: number
  label?: string
  className?: string
}

/**
 * Peeking character perched on the chat composer's top edge:
 * clips bottom 1/3 behind the card while resting its white mitten paws over the border.
 */
export function IpPerch({ kind, mood = 'online', gaze, width = 46, label, className }: IpPerchProps) {
  const uid = useId().replace(/:/g, '')
  const { viewBox, bodyColor, tempo, innerHtml } = useMemo(
    () =>
      renderIp2PerchInner(kind, {
        mood,
        gaze,
        idPrefix: `pr-${uid}-`,
      }),
    [kind, mood, gaze?.[0], gaze?.[1], uid],
  )
  const height = Math.round((width * 32) / 48)
  return (
    <svg
      className={cx('ip2-perch', className)}
      width={width}
      height={height}
      viewBox={viewBox}
      data-kind={kind}
      data-mood={mood}
      style={{ '--ip-body': bodyColor, '--ip-t': tempo } as CSSProperties}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: deterministic internal SVG generator from static look data
      dangerouslySetInnerHTML={{ __html: innerHtml }}
    />
  )
}
