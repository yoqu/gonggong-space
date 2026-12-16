import type { BotDto } from '@gonggong/protocol'
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { t } from '../../../i18n'
import { prefersReducedMotion } from '../../../lib/motion'
import { hasRig } from '../../bots/agentFigures'
import { botMood, faceOf } from '../../bots/avatars'
import type { Action } from '../../bots/rig/motion'
import { Companion } from '../Companion'
import { MentionCast } from '../MentionCast'
import { bodyColor } from './figure'
import { figureOfFace } from './looks'
import { type ActorBox, type ActorSpec, StageEngine } from './scene'
import { PUPIL, Wordmark } from './Wordmark'

const GHOSTS = ['claude', 'codex', 'gemini', 'antigravity'] as const
const INTRO_KEY = 'gg.home.intro'

/**
 * The stage's entrance (the logo writing itself, the figures hopping in) plays on the first visit of a session only:
 * coming back from a thread or another page finds everything in place. A second mount right after the first (React's
 * strict mode) still counts as the first.
 */
export function useStageIntro(away = false) {
  const [intro, setIntro] = useState(() => {
    const now = Date.now()
    const at = Number(sessionStorage.getItem(INTRO_KEY)) || 0
    if (at && now - at > 1000) return false
    if (!at) sessionStorage.setItem(INTRO_KEY, String(now))
    return true
  })
  // A thread opened in place: coming back from it is a later visit too.
  if (away && intro) setIntro(false)
  return intro
}

const presenceText = (b: BotDto) =>
  b.presence === 'agent_missing'
    ? t('Agent 缺失')
    : b.presence === 'running'
      ? t('运行中')
      : b.presence === 'online'
        ? t('在线')
        : t('离线')

/** Converts a real Bot into a StageActor using its personality or agent figure. */
export function stageActorOf(b: BotDto): StageActor {
  const kind = figureOfFace(faceOf(b))
  return {
    id: b.id,
    kind,
    tint: bodyColor(kind),
    state: botMood(b),
    pickable: true,
    label: b.name,
    detail: [b.machineName, presenceText(b)].filter(Boolean).join(' · '),
  }
}

/** Placeholder silhouette actors shown on the stage before any Bot exists. */
export function ghostActors(): StageActor[] {
  return GHOSTS.map((k) => ({
    id: `ghost:${k}`,
    kind: k,
    tint: bodyColor(k),
    state: 'offline' as const,
    pickable: false,
    ghost: true,
  }))
}

export interface StageHandle {
  keystroke: (caret: number) => void
  carry: (on: boolean) => void
  send: () => void
  celebrate: (id: string) => void
  greet: () => void
  /** `id` was picked off the stage: it drops in through a beam instead of running in. */
  summon: (id: string) => void
}

export interface StageActor extends ActorSpec {
  /** Read by assistive tech and shown on the name tag. */
  label?: string
  detail?: string
}

const HEIGHT = 204
const HEIGHT_NARROW = 156

function readColors() {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  const dark = document.documentElement.dataset.theme?.includes('dark') ?? false
  return {
    blue: v('--brand-blue', '#3b7bff'),
    amber: v('--brand-amber', '#ffb224'),
    pupil: v('--brand-pupil', '#10203a'),
    ghost: v('--label-tertiary', 'rgba(60,60,67,.3)'),
    label: v('--label-secondary', '#3c3c43'),
    shadow: dark ? 'rgba(0,0,0,.42)' : 'rgba(16,32,58,.12)',
    rim: dark ? 'rgba(255,255,255,.16)' : 'rgba(16,32,58,.06)',
  }
}

/**
 * The canvas stage of 主页 with a layer of buttons over its pickable figures, so they take Tab, screen readers and
 * hover (the canvas itself is decoration and hidden from assistive tech).
 */
export const Stage = forwardRef<
  StageHandle,
  {
    actors: StageActor[]
    cast?: BotDto[]
    heroId: string | null
    focused: boolean
    /** First visit this session: the logo writes itself and the figures hop in; later visits find them in place. */
    intro: boolean
    onPick?: (id: string) => void
    /** The title and composer under the stage: the canvas overlays them so the asked bot can perch on the shelf. */
    children?: ReactNode
  }
>(function Stage({ actors, cast, heroId, focused, intro, onPick, children }, ref) {
  const hero = actors.find((actor) => actor.id === heroId && hasRig(actor.kind))
  const single = !!hero || !!cast?.length
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const engine = useRef<StageEngine | null>(null)
  const pupil = useRef<SVGCircleElement>(null)
  /** Re-reads where the shelf's bot name is, after every render (the target or the layout may have moved it). */
  const measure = useRef<() => void>(() => {})
  /** Bumped on each send: the wordmark's sparks flash with the hero's dash. */
  const [flash, setFlash] = useState(0)

  const [ledge, setLedge] = useState<HTMLElement | null>(null)
  const [caret, setCaret] = useState<number>()
  const [holding, setHolding] = useState(false)
  const [gesture, setGesture] = useState<Action>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  useImperativeHandle(ref, () => {
    const perform = (action: Action, ms: number) => {
      clearTimeout(timer.current)
      setGesture(action)
      timer.current = setTimeout(() => setGesture(undefined), ms)
    }
    return {
      keystroke: (c) => (single ? setCaret(c) : engine.current?.keystroke(c)),
      carry: (on) => (single ? setHolding(on) : engine.current?.carry(on)),
      send: () => {
        if (single) {
          perform('run', 580)
          setCaret(undefined)
          return
        }
        engine.current?.send()
        setFlash((n) => n + 1)
      },
      celebrate: (id) => (single && id === heroId ? perform('done', 1500) : engine.current?.celebrate(id)),
      greet: () => (single ? perform('wave', 1100) : engine.current?.greet()),
      summon: (id) => engine.current?.summon(id),
    }
  }, [single, heroId])

  // biome-ignore lint/correctness/useExhaustiveDependencies: intro only decides how the canvas starts
  useLayoutEffect(() => {
    if (single) return
    const el = canvas.current
    const wrap = box.current
    if (!el || !wrap) return
    const place = (boxes: ActorBox[]) => {
      const root = layer.current
      if (!root) return
      for (const b of boxes) {
        const btn = root.querySelector<HTMLElement>(`[data-actor="${CSS.escape(b.id)}"]`)
        if (!btn) continue
        btn.style.transform = `translate(${b.x - b.size / 2}px, ${b.y - b.size / 2}px)`
        btn.style.width = `${b.size}px`
        btn.style.height = `${b.size}px`
        btn.dataset.shown = b.shown ? 'true' : 'false'
      }
    }
    let e: StageEngine
    try {
      const look = (x: number, y: number) => {
        pupil.current?.setAttribute(
          'transform',
          `translate(${(x * PUPIL.dx).toFixed(1)} ${(y * PUPIL.dy).toFixed(1)})`,
        )
      }
      e = new StageEngine(el, { reduced: prefersReducedMotion(), intro, onLayout: place, onLook: look })
    } catch {
      // No 2d context (jsdom): the stage is decoration, the page works without it.
      return
    }
    engine.current = e
    e.setColors(readColors())
    /** The shelf's top edge above the bot's name, in canvas pixels; null without a shelf (零 Bot guide). */
    const perch = () => {
      const target = wrap.querySelector<HTMLElement>('[data-perch]')
      const shelf = target?.closest<HTMLElement>('.home-shelf')
      if (!target || !shelf) return null
      const w = wrap.getBoundingClientRect()
      const r = target.getBoundingClientRect()
      return { x: r.left + r.width / 2 - w.left, y: shelf.getBoundingClientRect().top - w.top }
    }
    measure.current = () => e.setPerch(perch())
    const size = () => {
      const w = wrap.clientWidth
      e.resize(w, wrap.clientHeight, w < 520 ? HEIGHT_NARROW : HEIGHT)
      e.setPerch(perch())
    }
    size()
    const ro = new ResizeObserver(size)
    ro.observe(wrap)
    const shelf = wrap.querySelector('.home-shelf')
    if (shelf) ro.observe(shelf)
    const io = new IntersectionObserver(([entry]) =>
      e.setVisible(!!entry?.isIntersecting && !document.hidden),
    )
    io.observe(wrap)
    const onVisibility = () => e.setVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    const theme = new MutationObserver(() => e.setColors(readColors()))
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const onMotion = () => e.setReduced(prefersReducedMotion())
    motion?.addEventListener?.('change', onMotion)
    let pending = false
    let last: PointerEvent | null = null
    const onPointer = (ev: PointerEvent) => {
      last = ev
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        if (!last) return
        const r = el.getBoundingClientRect()
        e.point({ x: last.clientX - r.left, y: last.clientY - r.top })
      })
    }
    window.addEventListener('pointermove', onPointer, { passive: true })
    return () => {
      ro.disconnect()
      io.disconnect()
      theme.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      motion?.removeEventListener?.('change', onMotion)
      window.removeEventListener('pointermove', onPointer)
      e.destroy()
      engine.current = null
    }
  }, [single])

  useLayoutEffect(() => {
    engine.current?.setActors(actors, heroId)
    measure.current()
  })

  useEffect(() => {
    if (!single) engine.current?.setFocus(focused)
  }, [focused, single])

  if (hero || cast?.length)
    return (
      <div
        className="home-stage-wrap"
        onPointerOver={(event) => {
          if (event.pointerType === 'touch') return
          const field = (event.target as Element).closest<HTMLElement>('.pn-composer,.home-card__pending')
          if (field && event.currentTarget.contains(field)) setLedge(field)
        }}
        onPointerOut={(event) => {
          if (ledge && (!(event.relatedTarget instanceof Node) || !ledge.contains(event.relatedTarget)))
            setLedge(null)
        }}
        onPointerLeave={() => setLedge(null)}
      >
        {cast?.length ? (
          <MentionCast
            bots={cast}
            ledge={ledge}
            caret={focused ? caret : undefined}
            gesture={holding ? 'carry' : gesture}
          />
        ) : hero ? (
          <Companion
            kind={hero.kind}
            ledge={hero.state === 'online' && !holding && gesture !== 'run' ? ledge : null}
            mood={hero.state}
            action={holding ? 'carry' : (gesture ?? (focused ? 'ask' : 'idle'))}
            gaze={focused && caret !== undefined ? [2 * caret - 1, 0.75] : undefined}
            label={hero.label}
            onClick={() => onPick?.(hero.id)}
          />
        ) : null}
        {children}
      </div>
    )
  return (
    <div ref={box} className="home-stage-wrap">
      <div className="home-stage">
        <Wordmark ref={pupil} flash={flash} />
      </div>
      {children}
      <div className="home-stage__canvas" aria-hidden="true">
        <canvas ref={canvas} />
      </div>
      <div ref={layer} className="home-stage__layer">
        {actors
          .filter((a) => a.pickable)
          .map((a) => (
            <button
              key={a.id}
              type="button"
              data-actor={a.id}
              data-shown="false"
              className="home-stage__actor"
              aria-label={a.label}
              aria-pressed={a.id === heroId}
              onPointerEnter={() => engine.current?.setHover(a.id)}
              onPointerLeave={() => engine.current?.setHover(null)}
              onFocus={() => engine.current?.setHover(a.id)}
              onBlur={() => engine.current?.setHover(null)}
              onClick={() => onPick?.(a.id)}
            >
              {a.label ? (
                <span className="home-stage__tag">
                  <span className="home-stage__tag-name">{a.label}</span>
                  {a.detail ? <span className="home-stage__tag-detail">{a.detail}</span> : null}
                </span>
              ) : null}
            </button>
          ))}
      </div>
    </div>
  )
})
