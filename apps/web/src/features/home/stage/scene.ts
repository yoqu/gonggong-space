import { LOGO_PATHS } from '../../../ui/brand'
import { approach, descend, drawSummon, retreat, type Summon } from './entrance'
import { drawFaded } from './fade'
import { drawFigure, drawGhostFigure, type Face, type FigureKind, type FigurePose } from './figure'
import { LOOKS, perchHands, stageIdleMotion } from './looks'
import { type Spring, snap, spring, step, TUNE } from './spring'

export type ActorState = 'online' | 'running' | 'offline'

/** One figure on the stage: a bot (pickable) or 共字君 keeping a lone bot company (decoration only). */
export interface ActorSpec {
  id: string
  /** Which figure: the bot's agent, or 共字君. */
  kind: FigureKind
  /** Its brand colour, for the glow and the running ring. */
  tint: string
  state: ActorState
  pickable: boolean
  /** An empty place waiting for a first bot (零 Bot 引导): a dashed outline that lights up when pointed at. */
  ghost?: boolean
}

export interface StageColors {
  blue: string
  amber: string
  pupil: string
  ghost: string
  shadow: string
  label: string
  rim: string
}

/** Where an actor's body is this frame, in CSS pixels of the canvas: the DOM hit areas follow it. */
export interface ActorBox {
  id: string
  x: number
  y: number
  size: number
  shown: boolean
}

type Pose = 'rest' | 'wave' | 'carry' | 'dash' | 'sleep' | 'lean'

interface Actor {
  spec: ActorSpec
  slot: number
  x: Spring
  y: Spring
  size: Spring
  alpha: Spring
  tilt: Spring
  squash: Spring
  hx: [Spring, Spring]
  hy: [Spring, Spring]
  /** Height above the ground and its velocity: hops are ballistic, landings squash. */
  jy: number
  jv: number
  pose: Pose
  poseUntil: number
  phase: number
  hover: boolean
  /** Sitting on the composer's top edge, above the bot's name, instead of on the stage. */
  perched: boolean
  /** Where its eyes look, -1..1. */
  lookX: Spring
  lookY: Spring
  leaving: boolean
  /** Not drawn before this time (the entrance is staggered). */
  enterAt: number
  dashAt: number
  lit: Spring
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  max: number
  color: string
  r: number
}

const GRAVITY = 2600
const IDLE_MS = 5000
const DT_MAX = 0.05
const BLINK_MS = 140
const HAND_REST: Record<Exclude<Pose, 'lean' | 'rest'>, [number, number, number, number]> = {
  wave: [-0.7, -0.32, 0.66, -0.86],
  carry: [-0.52, -1.16, 0.52, -1.16],
  dash: [-0.72, -0.58, 0.68, -0.28],
  sleep: [-0.36, -0.12, 0.36, -0.12],
}
/** Logo eye centres and pupil travel, in the mark's 256-unit box (the ring's hole is 24 units). */
const EYES: [number, number][] = [
  [70, 95],
  [186, 95],
]
const PUPIL_REST: [number, number][] = [
  [75, 99],
  [191, 99],
]
const PUPIL_TRAVEL = 10

const now = () => performance.now()
/** A blink of ~140ms every few seconds, each figure on its own beat. */
const blinkAt = (t: number, phase: number) => {
  const p = (t / 1000 + phase * 2.3) % 4.6
  return p < 0.14 ? Math.sin((p / 0.14) * Math.PI) : 0
}

/**
 * The 主页 stage: the「对眼 gg」mark in the middle and the bots on a smile-shaped arc around it, every movement a
 * spring or a ballistic hop so any change can interrupt any other. Draws on demand: the loop stops when nothing
 * moves, runs at 30fps when idle, and with reduced motion every change is drawn once at rest.
 */
export class StageEngine {
  private ctx: CanvasRenderingContext2D
  private w = 0
  private h = 0
  private dpr = 1
  private actors = new Map<string, Actor>()
  private heroId: string | null = null
  private focused = false
  /** Height of the stage band at the top of the canvas; below it the canvas overlays the title and composer. */
  private stageH = 0
  /** The top edge of the composer's shelf above the bot's name, where the asked bot perches. */
  private perch: { x: number; y: number } | null = null
  private lookAt = { x: 0, y: 0 }
  private colors: StageColors = {
    blue: '#3b7bff',
    amber: '#ffb224',
    pupil: '#10203a',
    ghost: 'rgba(60,60,67,.3)',
    shadow: 'rgba(0,0,0,.12)',
    label: '#1d1d1f',
    rim: 'rgba(16,32,58,.06)',
  }
  private logo = {
    g: [spring(0, TUNE.bouncy), spring(0, TUNE.bouncy)] as [Spring, Spring],
    px: [spring(0, TUNE.smooth), spring(0, TUNE.smooth)] as [Spring, Spring],
    py: [spring(0, TUNE.smooth), spring(0, TUNE.smooth)] as [Spring, Spring],
    pupil: spring(0, TUNE.bouncy),
    blink: spring(1, TUNE.interactive),
    tilt: spring(0, TUNE.smooth),
    glow: spring(0, TUNE.soft),
  }
  private paths = LOGO_PATHS.full.map((d) => new Path2D(d)) as [Path2D, Path2D]
  private glowTint = ''
  private glowGradient: CanvasGradient | null = null
  private pointer: { x: number; y: number } | null = null
  private pointerAt = 0
  private typingAt = 0
  private caret = 0.5
  private wander = { x: 0, y: 0, at: 0 }
  private nextBlink = now() + 2400
  private blinkUntil = 0
  private particles: Particle[] = []
  private raf = 0
  private last = 0
  private skip = false
  private running = false
  private visible = true
  private lastActive = now()
  private born = now()
  private destroyed = false
  /** A bot just picked off the stage, about to be summoned onto it. */
  private summoning: { id: string; at: number } | null = null
  private summonFx: Summon | null = null

  constructor(
    private canvas: HTMLCanvasElement,
    private o: {
      reduced: boolean
      /** False on a later visit: the logo and the first figures are already in place, they only fade in. */
      intro?: boolean
      onLayout?: (boxes: ActorBox[]) => void
      /** Where the mark's eyes look this frame, -1..1 on each axis: the wordmark's pupil follows. */
      onLook?: (x: number, y: number) => void
    },
  ) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d canvas unavailable')
    this.ctx = ctx
    for (const g of this.logo.g) g.to = 1
    this.logo.pupil.to = 1
    if (o.intro === false) {
      for (const g of this.logo.g) snap(g)
      snap(this.logo.pupil)
    }
    for (let i = 0; i < 24; i++)
      this.particles.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: '', r: 1 })
  }

  resize(w: number, h: number, stageH = h) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.w = w
    this.h = h
    this.stageH = stageH
    this.canvas.width = Math.round(w * this.dpr)
    this.canvas.height = Math.round(h * this.dpr)
    this.glowTint = ''
    this.layout(true)
    this.invalidate()
  }

  setColors(c: StageColors) {
    this.colors = c
    this.glowTint = ''
    this.invalidate()
  }

  setReduced(reduced: boolean) {
    this.o.reduced = reduced
    this.invalidate()
  }

  setVisible(visible: boolean) {
    this.visible = visible
    if (visible) this.invalidate()
    else this.stop()
  }

  setActors(specs: ActorSpec[], heroId: string | null) {
    const t = now()
    const ids = new Set(specs.map((s) => s.id))
    for (const a of this.actors.values())
      if (!ids.has(a.spec.id) && !a.leaving) {
        a.leaving = true
        retreat(a, this.w / 2, this.horizon())
      }
    const fresh = this.actors.size === 0 || t - this.born < 600
    const entrance = fresh && this.o.intro !== false
    /** A later visit: the first figures are already standing in their places, shown with the page as it fades in. */
    const placed: Actor[] = []
    const arriving: Actor[] = []
    let i = 0
    for (const spec of specs) {
      const a = this.actors.get(spec.id)
      if (a) {
        a.spec = spec
        a.leaving = false
        a.alpha.to = 1
      } else if (entrance) this.add(spec, t + 200 + 40 * i)
      else if (fresh) placed.push(this.add(spec, t))
      else arriving.push(this.add(spec, t))
      i++
    }
    const heroChanged = heroId !== this.heroId && this.heroId !== null
    this.heroId = heroId
    this.layout(false)
    for (const a of placed) {
      for (const s of [a.x, a.y, a.size, a.alpha]) snap(s)
      a.jy = 0
      a.jv = 0
    }
    const hero = heroId ? this.actors.get(heroId) : undefined
    // On arrival the hero greets you once it has landed.
    if (hero && entrance) this.setPose(hero, 'wave', hero.enterAt - t + 1800)
    if (hero && heroChanged) {
      if (hero.jv === 0) hero.jv = 340
      this.setPose(hero, 'wave', 1300)
      this.ping()
    }
    this.arrive(arriving, t)
    this.invalidate()
  }

  /** `id` was picked while off the stage: when it is added, it is summoned rather than running in. */
  summon(id: string) {
    const a = this.actors.get(id)
    if (!a || a.leaving) this.summoning = { id, at: now() }
  }

  /** New figures after the first ones: a summoned one drops in through a beam, the rest run in from far away. */
  private arrive(list: Actor[], t: number) {
    const s = this.summoning && t - this.summoning.at < 1000 ? this.summoning.id : null
    let j = 0
    for (const a of list) {
      if (a.spec.id !== s) {
        approach(a, this.w / 2, this.horizon(), t, j++)
        continue
      }
      this.summoning = null
      const lands = descend(a, t)
      this.summonFx = { x: a.x.to, y: a.y.to, tint: a.spec.tint, at: t }
      this.setPose(a, 'wave', 1700)
      setTimeout(() => !this.destroyed && this.burst(a.x.x, a.y.x - 4, 6), lands)
    }
  }

  private horizon() {
    const { ground, logo } = this.geometry()
    return ground - logo * 0.55
  }

  setHover(id: string | null) {
    for (const a of this.actors.values()) {
      const on = a.spec.id === id
      if (on && !a.hover && a.jy === 0) a.jv = 190
      a.hover = on
    }
    this.layout(false)
    this.ping()
  }

  setPerch(p: { x: number; y: number } | null) {
    const same = p && this.perch && Math.abs(p.x - this.perch.x) < 0.5 && Math.abs(p.y - this.perch.y) < 0.5
    if (same || (!p && !this.perch)) return
    const first = !this.perch
    this.perch = p
    this.layout(first)
    this.invalidate()
  }

  setFocus(on: boolean) {
    this.focused = on
    this.logo.tilt.to = on ? -0.035 : 0
    this.layout(false)
    this.ping()
  }

  /** A keystroke in the composer: the hero nods, the mark's eyes follow the caret (0 = start of the line, 1 = end). */
  keystroke(caret: number) {
    this.caret = Math.max(0, Math.min(1, caret))
    this.typingAt = now()
    const hero = this.hero()
    if (hero && hero.jy === 0) hero.squash.v -= 0.7
    this.ping()
  }

  carry(on: boolean) {
    const hero = this.hero()
    if (hero) this.setPose(hero, on ? 'carry' : 'rest', on ? Number.POSITIVE_INFINITY : 0)
    this.ping()
  }

  /** The message left: the hero crouches, springs off with speed lines, and a few sparks fade where it stood. */
  send() {
    const hero = this.hero()
    this.ping()
    if (!hero) return
    hero.squash.to = 0.8
    setTimeout(() => {
      if (this.destroyed) return
      hero.squash.to = 1
      hero.squash.v = 3
      hero.jv = 520
      hero.dashAt = now()
      hero.tilt.to = 0.28
      this.setPose(hero, 'dash', 420)
      this.burst(hero.x.x, hero.y.x - hero.size.x * 0.5, 5)
      setTimeout(() => {
        hero.tilt.to = 0
      }, 320)
      this.ping()
    }, 70)
  }

  /** The bot's name in the shelf was pointed at: the bot perched above it pops up and waves back. */
  greet() {
    const hero = this.hero()
    if (!hero || hero.pose === 'wave') return
    if (hero.jy === 0) hero.jv = 220
    this.setPose(hero, 'wave', 900)
    this.ping()
  }

  /** A run finished: its bot jumps once and a pinch of confetti pops over it. */
  celebrate(id: string) {
    const a = this.actors.get(id)
    if (!a) return
    a.jv = 420
    this.burst(a.x.x, a.y.x - a.size.x * 1.2, 6)
    this.ping()
  }

  point(p: { x: number; y: number } | null) {
    this.pointer = p
    this.pointerAt = now()
    this.ping()
  }

  destroy() {
    this.destroyed = true
    this.stop()
  }

  // ── internals ────────────────────────────────────────────────────────────

  private hero() {
    return this.heroId ? this.actors.get(this.heroId) : undefined
  }

  private add(spec: ActorSpec, enterAt: number) {
    const a: Actor = {
      spec,
      slot: 0,
      x: spring(0, TUNE.smooth),
      y: spring(0, TUNE.smooth),
      size: spring(40, TUNE.snappy),
      alpha: spring(0, TUNE.smooth),
      tilt: spring(0, TUNE.snappy),
      squash: spring(1, TUNE.bouncy),
      hx: [spring(-0.7, TUNE.bouncy), spring(0.7, TUNE.bouncy)],
      hy: [spring(-0.32, TUNE.bouncy), spring(-0.32, TUNE.bouncy)],
      jy: this.o.reduced ? 0 : 34,
      jv: 0,
      pose: 'rest',
      poseUntil: 0,
      phase: Math.random() * Math.PI * 2,
      hover: false,
      leaving: false,
      enterAt,
      dashAt: 0,
      lit: spring(0, TUNE.soft),
      perched: false,
      lookX: spring(0, TUNE.smooth),
      lookY: spring(0, TUNE.smooth),
    }
    a.alpha.to = 1
    this.actors.set(spec.id, a)
    return a
  }

  /**
   * Where the gloves go: the pose's place, or perched on the composer the character's own grip and signature move
   * (`t` null under reduced motion: at rest, still).
   */
  private aim(a: Actor, t: number | null) {
    if (a.perched && (a.pose === 'rest' || a.pose === 'sleep') && a.jy === 0) a.pose = 'lean'
    if (!a.perched && a.pose === 'lean') a.pose = a.spec.state === 'offline' ? 'sleep' : 'rest'
    const look = LOOKS[a.spec.kind]
    const idleT = a.pose === 'rest' && a.spec.state === 'online' ? t : null
    const idle = stageIdleMotion(a.spec.kind, idleT, a.phase)
    const [lx, ly, rx, ry] =
      a.pose === 'lean'
        ? perchHands(a.spec.kind, t === null ? null : t / 1000 + a.phase)
        : a.pose === 'rest'
          ? look.temperament.restHands
          : HAND_REST[a.pose]
    const wave = t !== null && a.pose === 'wave' ? Math.sin(t / 95) * 0.11 : 0
    const work = t !== null && a.spec.state === 'running' ? Math.sin(t / 120 + a.phase) * 0.05 : 0
    a.hx[0].to = lx
    a.hy[0].to = ly + work + idle.arm
    a.hx[1].to = rx + wave
    a.hy[1].to = ry - work - idle.arm
    a.tilt.to =
      a.pose === 'dash'
        ? 0.28
        : a.pose === 'lean'
          ? (look.perch.tilt ?? 0)
          : a.spec.state === 'running'
            ? 0.07
            : a.spec.state === 'offline'
              ? 0.05
              : idle.tilt
  }

  private setPose(a: Actor, pose: Pose, ms: number) {
    a.pose = pose
    a.poseUntil = now() + ms
  }

  private geometry() {
    const k = Math.min(1, this.w / 640)
    const ground = this.stageH - 22
    const logo = Math.min(92, this.stageH * 0.45)
    return { k, ground, logo, cx: this.w / 2, slots: this.w < 440 ? 4 : 6 }
  }

  /** Slots alternate left and right of the mark, outward and up a smile-shaped arc, smaller and fainter. */
  private layout(jump: boolean) {
    const { k, ground, logo, cx, slots } = this.geometry()
    const spread = [logo * 0.5 + 52, logo * 0.5 + 132, logo * 0.5 + 208]
    const sizes = [56, 46, 38]
    const hero = this.hero()
    const perch = this.perch
    const perched = hero && !hero.leaving && perch ? hero : undefined
    const order = [...this.actors.values()].filter((a) => !a.leaving && a !== perched)
    if (hero && !perched && !hero.leaving) order.sort((a, b) => Number(b === hero) - Number(a === hero))
    for (const a of this.actors.values()) {
      const now = a === perched
      // Moving between the stage and the composer is a hop, not a slide.
      if (!jump && now !== a.perched && a.jy === 0) a.jv = 560
      a.perched = now
    }
    if (perched && perch) {
      perched.slot = -1
      perched.x.to = perch.x
      perched.y.to = perch.y
      perched.size.to = 46 * (perched.hover ? 1.08 : 1)
      perched.alpha.to = 1
      if (jump) {
        snap(perched.x)
        snap(perched.y)
        snap(perched.size)
      }
    }
    order.forEach((a, i) => {
      a.slot = i
      const ring = Math.floor(i / 2)
      const side = i % 2 === 0 ? -1 : 1
      const hidden = i >= slots
      const dx = (spread[ring] ?? 230) * Math.max(0.72, k)
      const isHero = a === hero
      const lead = isHero && this.focused
      const was = Math.sign(a.x.to - cx)
      a.x.to = cx + side * (lead ? dx - 8 : dx + (this.focused && !isHero ? 6 : 0))
      // Changing sides crosses the mark: a high hop over it instead of a slide through it.
      if (!jump && was !== 0 && was !== side && a.jy === 0) a.jv = 640
      a.y.to = ground - dx * dx * 0.00036 + (lead ? 4 : 0)
      a.size.to = (sizes[ring] ?? 30) * Math.max(0.82, k) * (a.hover ? 1.12 : lead ? 1.08 : 1)
      a.alpha.to = hidden ? 0 : this.focused && !isHero ? 0.7 : ring === 0 ? 1 : ring === 1 ? 0.92 : 0.82
      if (jump) {
        snap(a.x)
        snap(a.y)
        snap(a.size)
      }
    })
  }

  private ping() {
    this.lastActive = now()
    this.invalidate()
  }

  private invalidate() {
    if (this.destroyed || !this.w) return
    if (this.o.reduced) {
      this.settleAll()
      this.draw(now())
      return
    }
    if (!this.visible || this.running) return
    this.running = true
    this.last = 0
    this.raf = requestAnimationFrame(this.frame)
  }

  private stop() {
    this.running = false
    cancelAnimationFrame(this.raf)
  }

  private settleAll() {
    for (const g of this.logo.g) snap(g)
    snap(this.logo.pupil)
    for (const a of this.actors.values()) {
      this.aim(a, null)
      for (const s of [a.x, a.y, a.size, a.alpha, a.tilt, a.squash, ...a.hx, ...a.hy, a.lit]) snap(s)
      a.jy = 0
      a.jv = 0
      a.enterAt = 0
    }
    for (const [id, a] of this.actors) if (a.leaving) this.actors.delete(id)
  }

  private frame = (t: number) => {
    if (!this.running) return
    const idle = t - this.lastActive > IDLE_MS && !this.anyRunning()
    this.skip = idle ? !this.skip : false
    if (!this.skip) {
      const dt = this.last ? Math.min((t - this.last) / 1000, DT_MAX) : 1 / 60
      this.last = t
      this.update(dt, t)
      this.draw(t)
    }
    this.raf = requestAnimationFrame(this.frame)
  }

  private ghostCount() {
    let n = 0
    for (const a of this.actors.values()) if (a.spec.ghost && !a.leaving) n++
    return Math.max(1, n)
  }

  private anyRunning() {
    for (const a of this.actors.values()) if (a.spec.state === 'running') return true
    return false
  }

  private update(dt: number, t: number) {
    const L = this.logo
    const since = t - this.born
    if (since > 0) step(L.g[0], dt)
    if (since > 90) step(L.g[1], dt)
    if (since > 260) step(L.pupil, dt)
    step(L.tilt, dt)
    this.updateLook(t)
    for (let i = 0; i < 2; i++) {
      step(L.px[i] as Spring, dt)
      step(L.py[i] as Spring, dt)
    }
    if (t > this.nextBlink) {
      this.blinkUntil = t + BLINK_MS
      this.nextBlink = t + 2600 + Math.random() * 3600
    }
    L.blink.to = t < this.blinkUntil ? 0.08 : 1
    step(L.blink, dt)
    const hero = this.hero()
    L.glow.to = hero ? 1 : 0
    step(L.glow, dt)

    for (const [id, a] of this.actors) {
      if (t < a.enterAt) continue
      if (a.leaving && a.alpha.x < 0.02) {
        this.actors.delete(id)
        continue
      }
      if (a.pose !== 'rest' && t > a.poseUntil) a.pose = a.spec.state === 'offline' ? 'sleep' : 'rest'
      if (a.pose === 'rest' && a.spec.state === 'offline') a.pose = 'sleep'
      if (a.pose === 'sleep' && a.spec.state !== 'offline') a.pose = 'rest'
      if (a.spec.ghost) a.pose = a.lit.to > 0.5 ? 'wave' : 'sleep'
      this.gaze(a)
      this.aim(a, t)
      for (const s of [
        a.x,
        a.y,
        a.size,
        a.alpha,
        a.tilt,
        a.squash,
        a.hx[0],
        a.hx[1],
        a.hy[0],
        a.hy[1],
        a.lookX,
        a.lookY,
      ])
        step(s, dt)
      // 零 Bot: the empty places light up one after another, inviting the first bot in.
      a.lit.to = a.hover || (a.spec.ghost && a.slot === Math.floor(t / 2600) % this.ghostCount()) ? 1 : 0
      step(a.lit, dt)
      if (a.jy > 0 || a.jv !== 0) {
        a.jv -= GRAVITY * dt
        a.jy += a.jv * dt
        if (a.jy <= 0) {
          a.squash.v -= Math.min(4, -a.jv * 0.006)
          a.jy = 0
          a.jv = 0
        }
      }
    }
    for (const p of this.particles) {
      if (p.life <= 0) continue
      p.life -= dt
      p.vy += 900 * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
    }
    if (!this.busy()) this.stop()
  }

  /** Where the mark looks: the composer while typing, else the pointer, else somewhere around the stage now and then. */
  private updateLook(t: number) {
    const { cx, logo } = this.geometry()
    let tx: number
    let ty: number
    const hover = [...this.actors.values()].find((a) => a.hover)
    if (t - this.typingAt < 1500 || this.focused) {
      // Down into the composer, following the caret along the line.
      const p = this.perch ?? { x: cx, y: this.stageH }
      tx = p.x + (this.caret - 0.4) * Math.min(this.w, 600) * 0.8
      ty = p.y + 90
    } else if (hover) {
      tx = hover.x.x
      ty = hover.y.x - hover.size.x * 0.6
    } else if (this.pointer && t - this.pointerAt < 3000) {
      tx = this.pointer.x
      ty = this.pointer.y
    } else {
      if (t > this.wander.at) {
        const a = Math.random() * Math.PI * 2
        const pick = Math.random() < 0.35 ? [...this.actors.values()] : []
        const who = pick[Math.floor(Math.random() * pick.length)]
        this.wander = who
          ? { x: who.x.to, y: who.y.to - 20, at: t + 1800 + Math.random() * 2200 }
          : {
              x: cx + Math.cos(a) * 200,
              y: this.h / 2 + Math.sin(a) * 90,
              at: t + 1800 + Math.random() * 2200,
            }
      }
      tx = this.wander.x
      ty = this.wander.y
    }
    this.lookAt.x = tx
    this.lookAt.y = ty
    const scale = logo / 256
    const top = this.logoTop()
    for (let i = 0; i < 2; i++) {
      const [ex, ey] = EYES[i] as [number, number]
      const wx = cx - logo / 2 + ex * scale
      const wy = top + ey * scale
      const dx = tx - wx
      const dy = ty - wy
      const d = Math.hypot(dx, dy) || 1
      const reach = Math.min(PUPIL_TRAVEL, d * 0.08)
      const [rx, ry] = PUPIL_REST[i] as [number, number]
      ;(this.logo.px[i] as Spring).to = ex - rx + (dx / d) * reach
      ;(this.logo.py[i] as Spring).to = ey - ry + (dy / d) * reach
    }
  }

  /** Each figure's eyes follow what the mark looks at; the hero perched on the composer, too. */
  private gaze(a: Actor) {
    const size = a.size.x
    const fx = a.x.x
    const fy = a.y.x - (a.perched ? size * 0.4 : size * 0.85)
    const dx = this.lookAt.x - fx
    const dy = this.lookAt.y - fy
    const d = Math.hypot(dx, dy) || 1
    const k = Math.min(1, d / 120)
    a.lookX.to = (dx / d) * k
    a.lookY.to = (dy / d) * k
  }

  /** Breathing, wandering eyes and blinking keep it alive (at 30fps when idle); what stops it is being hidden. */
  private busy() {
    return !this.o.reduced
  }

  private logoTop() {
    const { ground, logo } = this.geometry()
    // The g's descender reaches 213 of 256 units: its foot rests a little above the ground line.
    return ground - logo * (213 / 256) - 10
  }

  private burst(x: number, y: number, n: number) {
    const colors = [this.colors.blue, this.colors.amber, this.hero()?.spec.tint ?? this.colors.blue]
    let made = 0
    for (const p of this.particles) {
      if (made >= n) break
      if (p.life > 0) continue
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2
      const v = 160 + Math.random() * 160
      p.x = x
      p.y = y
      p.vx = Math.cos(a) * v
      p.vy = Math.sin(a) * v
      p.max = 0.55 + Math.random() * 0.3
      p.life = p.max
      p.color = colors[made % colors.length] as string
      p.r = 1.6 + Math.random() * 1.4
      made++
    }
  }

  private draw(t: number) {
    const ctx = this.ctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.w, this.h)
    this.drawGlow()
    const list = [...this.actors.values()].sort((a, b) => b.slot - a.slot)
    // Far away (running in, leaving) is behind the mark.
    const front = (a: Actor) => !a.leaving && a.size.x > a.size.to * 0.7 && (a.jy > 6 || a.slot < 2)
    if (this.summonFx && !this.o.reduced) drawSummon(this.ctx, this.summonFx, this.hero()?.size.to ?? 46, t)
    for (const a of list) if (!front(a)) this.drawActor(a, t)
    this.drawLogo()
    for (const a of list) if (front(a)) this.drawActor(a, t)
    this.drawParticles()
    this.report(t)
    const [ex, ey] = EYES[0] as [number, number]
    const [rx, ry] = PUPIL_REST[0] as [number, number]
    this.o.onLook?.(
      (this.logo.px[0].x - (ex - rx)) / PUPIL_TRAVEL,
      (this.logo.py[0].x - (ey - ry)) / PUPIL_TRAVEL,
    )
  }

  private drawGlow() {
    const { cx, ground } = this.geometry()
    const tint = this.hero()?.spec.tint ?? this.colors.blue
    // An ellipse flattened onto the floor, fading out well inside the canvas so it never shows an edge.
    const r = Math.min(this.w * 0.46, 320)
    if (tint !== this.glowTint || !this.glowGradient) {
      this.glowTint = tint
      const g = this.ctx.createRadialGradient(0, 0, 0, 0, 0, r)
      g.addColorStop(0, `${tint}24`)
      g.addColorStop(0.5, `${this.colors.amber}10`)
      g.addColorStop(1, `${this.colors.amber}00`)
      this.glowGradient = g
    }
    const ctx = this.ctx
    ctx.save()
    ctx.translate(cx, ground - 6)
    ctx.scale(1, 0.38)
    ctx.globalAlpha = 0.6 + this.logo.glow.x * 0.4
    ctx.fillStyle = this.glowGradient
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  private drawLogo() {
    const ctx = this.ctx
    const { cx, logo } = this.geometry()
    const s = logo / 256
    const top = this.logoTop()
    const L = this.logo
    ctx.save()
    ctx.translate(cx, top + logo * 0.5)
    ctx.rotate(L.tilt.x)
    ctx.translate(-logo / 2, -logo * 0.5)
    ctx.scale(s, s)
    const pivots: [number, number][] = [
      [70, 135],
      [186, 135],
    ]
    const fills = [this.colors.blue, this.colors.amber]
    for (let i = 0; i < 2; i++) {
      const g = L.g[i] as Spring
      const k = Math.max(0, g.x)
      const [px, py] = pivots[i] as [number, number]
      ctx.save()
      ctx.globalAlpha = Math.min(1, k * 1.4)
      ctx.translate(px, py + (1 - Math.min(1, k)) * 14)
      ctx.scale(0.6 + 0.4 * k, 0.6 + 0.4 * k)
      ctx.translate(-px, -py)
      ctx.fillStyle = fills[i] as string
      ctx.fill(this.paths[i] as Path2D)
      ctx.restore()
    }
    ctx.fillStyle = this.colors.pupil
    const p = Math.max(0, L.pupil.x)
    for (let i = 0; i < 2; i++) {
      const [rx, ry] = PUPIL_REST[i] as [number, number]
      ctx.beginPath()
      ctx.ellipse(
        rx + (L.px[i] as Spring).x,
        ry + (L.py[i] as Spring).x,
        11 * p,
        11 * p * Math.max(0.05, L.blink.x),
        0,
        0,
        Math.PI * 2,
      )
      ctx.fill()
    }
    ctx.restore()
  }

  private drawActor(a: Actor, t: number) {
    if (t < a.enterAt || a.alpha.x < 0.01) return
    const ctx = this.ctx
    const size = a.size.x
    const off = a.spec.state === 'offline'
    const run = a.spec.state === 'running'
    const { bob, squash } = stageIdleMotion(a.spec.kind, this.o.reduced || off ? null : t, a.phase, run)
    const breathSq = a.jy > 0 ? 1 : squash
    const ground = a.y.x
    const feet = ground - 1
    // Perched: the lower third tucked behind the shelf's edge, gloves resting on it.
    const bodyBottom = a.perched ? ground + size * 0.34 - a.jy + bob * 0.45 : feet - size * 0.1 - a.jy + bob
    const cy = bodyBottom - size * 0.51
    const alpha = Math.max(0, Math.min(1, a.alpha.x))
    const sq = a.squash.x * breathSq
    const sx = 1 + (1 - sq) * 0.72

    // Ground shadow, shrinking and fading with the hop.
    const lift = a.perched ? 1 : Math.min(1, a.jy / 70)
    ctx.globalAlpha = alpha * (1 - lift * 0.6) * (a.perched ? 0 : 1)
    ctx.fillStyle = this.colors.shadow
    ctx.beginPath()
    ctx.ellipse(a.x.x, ground + 1, size * 0.4 * (1 - lift * 0.4), size * 0.085, 0, 0, Math.PI * 2)
    ctx.fill()
    if (a.lit.x > 0.01) {
      ctx.globalAlpha = alpha * a.lit.x * 0.35
      ctx.fillStyle = a.spec.tint
      ctx.beginPath()
      ctx.ellipse(a.x.x, ground + 1, size * 0.62, size * 0.13, 0, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.globalAlpha = alpha
    ctx.save()
    if (a.perched) {
      ctx.beginPath()
      ctx.rect(0, 0, this.w, ground + 1)
      ctx.clip()
    }
    ctx.translate(a.x.x, bodyBottom)
    ctx.rotate(a.tilt.x)
    ctx.scale(sx, sq)

    if (a.pose === 'dash' && t - a.dashAt < 300) {
      const k = 1 - (t - a.dashAt) / 300
      ctx.strokeStyle = a.spec.tint
      ctx.lineCap = 'round'
      ctx.lineWidth = 1.6
      for (let i = 0; i < 3; i++) {
        ctx.globalAlpha = alpha * k * 0.8
        const y = -size * (0.3 + i * 0.22)
        ctx.beginPath()
        ctx.moveTo(-size * 0.7, y)
        ctx.lineTo(-size * (0.7 + 0.4 * k + i * 0.06), y)
        ctx.stroke()
      }
      ctx.globalAlpha = alpha
    }

    // A lit empty place cross-fades into the agent it stands for, waving.
    const lit = a.spec.ghost ? Math.max(0, Math.min(1, a.lit.x)) : 1
    if (a.spec.ghost && lit < 1) {
      ctx.globalAlpha = alpha * (1 - lit)
      drawGhostFigure(ctx, size, this.colors.ghost)
      ctx.globalAlpha = alpha * lit
    }
    const pose: FigurePose = {
      size,
      kind: a.spec.kind,
      offline: off && !a.spec.ghost,
      face: a.spec.ghost ? 'happy' : this.faceOf(a, t),
      blink: this.o.reduced ? 0 : blinkAt(t, a.phase),
      hands: [a.hx[0].x, a.hy[0].x, a.hx[1].x, a.hy[1].x],
      look: [a.lookX.x, a.lookY.x],
      step: a.spec.state === 'running' ? Math.sin(t / 110 + a.phase) * 0.03 : 0,
      rim: this.colors.rim,
      time: this.o.reduced ? 0 : t / 1000,
      tilt: a.tilt.x,
    }
    const fade = alpha * lit
    if (fade > 0.99) drawFigure(ctx, pose)
    else if (fade > 0.01)
      drawFaded(ctx, this.dpr, fade, { x: a.x.x, bottom: bodyBottom, size }, (g) => drawFigure(g, pose))
    ctx.restore()

    if (a.spec.state === 'running') {
      ctx.strokeStyle = a.spec.tint
      ctx.lineWidth = 1.8
      ctx.lineCap = 'round'
      const r = Math.max(4, size * 0.11)
      const ry = cy - size * 0.51 - r - 6
      ctx.strokeStyle = this.colors.ghost
      ctx.beginPath()
      ctx.arc(a.x.x, ry, r, 0, Math.PI * 2)
      ctx.stroke()
      ctx.strokeStyle = a.spec.tint
      ctx.beginPath()
      const start = (t / 1000) * 5.5
      ctx.arc(a.x.x, ry, r, start, start + Math.PI * 1.3)
      ctx.stroke()
    }
    if (off && !this.o.reduced && a.lit.x < 0.5) {
      ctx.fillStyle = this.colors.label
      for (let k = 0; k < 2; k++) {
        const p = (t / 2600 + a.phase + k * 0.5) % 1
        ctx.globalAlpha = alpha * Math.sin(p * Math.PI) * 0.45
        ctx.font = `600 ${Math.round(7 + p * 4)}px -apple-system, system-ui, sans-serif`
        ctx.fillText('z', a.x.x + size * 0.36 + p * 7, cy - size * 0.42 - p * 14)
      }
    }
    ctx.globalAlpha = 1
  }

  /** The face follows what it is doing: eyes squeezed shut mid-air, set brows on the dash, an "o" when catching. */
  private faceOf(a: Actor, t: number): Face {
    if (a.spec.state === 'offline') return 'sleep'
    if (a.pose === 'dash') return 'focus'
    if (a.pose === 'carry') return 'o'
    if (a.jy > 10 || (a.pose === 'wave' && t < a.poseUntil)) return 'happy'
    return 'smile'
  }

  private drawParticles() {
    const ctx = this.ctx
    for (const p of this.particles) {
      if (p.life <= 0) continue
      ctx.globalAlpha = Math.max(0, p.life / p.max)
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  private boxes: ActorBox[] = []
  private report(t: number) {
    if (!this.o.onLayout) return
    this.boxes.length = 0
    for (const a of this.actors.values()) {
      if (!a.spec.pickable || a.leaving) continue
      const size = a.size.x
      this.boxes.push({
        id: a.spec.id,
        x: a.x.x,
        y: (a.perched ? a.y.x + size * 0.34 : a.y.x - size * 0.1) - size * 0.51 - a.jy,
        size,
        shown: t >= a.enterAt && a.alpha.to > 0.05,
      })
    }
    this.o.onLayout(this.boxes)
  }
}
