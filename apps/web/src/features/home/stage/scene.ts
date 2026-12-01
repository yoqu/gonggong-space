import { LOGO_PATHS } from '../../../ui/brand'
import { type Spring, snap, spring, step, TUNE } from './spring'

export type ActorState = 'online' | 'running' | 'offline'

/** One figure on the stage: a bot (pickable) or 共字君 keeping a lone bot company (decoration only). */
export interface ActorSpec {
  id: string
  /** The bot's face tile (an SVG data URI or its uploaded image). */
  src: string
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
}

/** Where an actor's body is this frame, in CSS pixels of the canvas: the DOM hit areas follow it. */
export interface ActorBox {
  id: string
  x: number
  y: number
  size: number
  shown: boolean
}

type Pose = 'rest' | 'wave' | 'carry' | 'dash' | 'sleep'

interface Actor {
  spec: ActorSpec
  img: HTMLImageElement
  sprite: HTMLCanvasElement | null
  gray: HTMLCanvasElement | null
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
const SPRITE_SCALE = 1.25
const IDLE_MS = 5000
const DT_MAX = 0.05
const BLINK_MS = 140
const HAND_REST: Record<Pose, [number, number, number, number]> = {
  rest: [-0.64, 0.16, 0.64, 0.16],
  wave: [-0.64, 0.16, 0.7, -0.46],
  carry: [-0.44, -0.7, 0.44, -0.7],
  dash: [-0.74, 0.02, 0.56, 0.34],
  sleep: [-0.5, 0.34, 0.5, 0.34],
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

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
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
  private colors: StageColors = {
    blue: '#3b7bff',
    amber: '#ffb224',
    pupil: '#10203a',
    ghost: 'rgba(60,60,67,.3)',
    shadow: 'rgba(0,0,0,.12)',
    label: '#1d1d1f',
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

  constructor(
    private canvas: HTMLCanvasElement,
    private o: { reduced: boolean; onLayout?: (boxes: ActorBox[]) => void },
  ) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d canvas unavailable')
    this.ctx = ctx
    for (const g of this.logo.g) g.to = 1
    this.logo.pupil.to = 1
    for (let i = 0; i < 24; i++)
      this.particles.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: '', r: 1 })
  }

  resize(w: number, h: number) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.w = w
    this.h = h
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
        a.alpha.to = 0
        a.size.to = a.size.x * 0.8
      }
    const fresh = this.actors.size === 0 || t - this.born < 600
    let i = 0
    for (const spec of specs) {
      const a = this.actors.get(spec.id)
      if (a) {
        if (a.spec.src !== spec.src) this.load(a, spec.src)
        a.spec = spec
        a.leaving = false
        a.alpha.to = 1
      } else this.add(spec, fresh ? t + 200 + 40 * i : t)
      i++
    }
    const heroChanged = heroId !== this.heroId && this.heroId !== null
    this.heroId = heroId
    this.layout(false)
    const hero = heroId ? this.actors.get(heroId) : undefined
    if (hero && heroChanged) {
      if (hero.jv === 0) hero.jv = 340
      this.setPose(hero, 'wave', 1300)
      this.ping()
    }
    this.invalidate()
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
      img: new Image(),
      sprite: null,
      gray: null,
      slot: 0,
      x: spring(0, TUNE.smooth),
      y: spring(0, TUNE.smooth),
      size: spring(40, TUNE.snappy),
      alpha: spring(0, TUNE.smooth),
      tilt: spring(0, TUNE.snappy),
      squash: spring(1, TUNE.bouncy),
      hx: [spring(-0.64, TUNE.bouncy), spring(0.64, TUNE.bouncy)],
      hy: [spring(0.16, TUNE.bouncy), spring(0.16, TUNE.bouncy)],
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
    }
    a.alpha.to = 1
    this.actors.set(spec.id, a)
    this.load(a, spec.src)
    return a
  }

  private load(a: Actor, src: string) {
    if (!src) return
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      a.img = img
      this.bake(a)
      this.invalidate()
    }
    img.src = src
  }

  /** The body tile, clipped to a squircle at the largest size it is drawn at, and its greyed copy for offline. */
  private bake(a: Actor) {
    const px = Math.ceil(64 * SPRITE_SCALE * this.dpr)
    const make = (gray: boolean) => {
      const c = document.createElement('canvas')
      c.width = px
      c.height = px
      const g = c.getContext('2d')
      if (!g) return null
      roundedRect(g, 0, 0, px, px, px * 0.3)
      g.clip()
      g.drawImage(a.img, 0, 0, px, px)
      if (gray) {
        g.globalCompositeOperation = 'saturation'
        g.fillStyle = '#808080'
        g.fillRect(0, 0, px, px)
        g.globalCompositeOperation = 'source-over'
        g.fillStyle = 'rgba(255,255,255,.18)'
        g.fillRect(0, 0, px, px)
      }
      return c
    }
    a.sprite = make(false)
    a.gray = make(true)
  }

  private setPose(a: Actor, pose: Pose, ms: number) {
    a.pose = pose
    a.poseUntil = now() + ms
  }

  private geometry() {
    const k = Math.min(1, this.w / 640)
    const ground = this.h - 22
    const logo = Math.min(92, this.h * 0.52)
    return { k, ground, logo, cx: this.w / 2, slots: this.w < 440 ? 4 : 6 }
  }

  /** Slots alternate left and right of the mark, outward and up a smile-shaped arc, smaller and fainter. */
  private layout(jump: boolean) {
    const { k, ground, logo, cx, slots } = this.geometry()
    const spread = [logo * 0.5 + 50, logo * 0.5 + 124, logo * 0.5 + 194]
    const sizes = [56, 46, 38]
    const order = [...this.actors.values()].filter((a) => !a.leaving)
    const hero = this.hero()
    if (hero && !hero.leaving) order.sort((a, b) => Number(b === hero) - Number(a === hero))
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
      const [lx, ly, rx, ry] = HAND_REST[a.pose]
      const wave = a.pose === 'wave' ? Math.sin(t / 95) * 0.11 : 0
      const work = a.spec.state === 'running' ? Math.sin(t / 120 + a.phase) * 0.05 : 0
      a.hx[0].to = lx
      a.hy[0].to = ly + work
      a.hx[1].to = rx + wave
      a.hy[1].to = ry - work
      a.tilt.to =
        a.pose === 'dash' ? 0.28 : a.spec.state === 'running' ? 0.07 : a.spec.state === 'offline' ? 0.05 : 0
      for (const s of [a.x, a.y, a.size, a.alpha, a.tilt, a.squash, a.hx[0], a.hx[1], a.hy[0], a.hy[1]])
        step(s, dt)
      a.lit.to = a.hover ? 1 : 0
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
      tx = cx + (this.caret - 0.5) * this.w * 0.5
      ty = this.h + 140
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
    const front = (a: Actor) => a.jy > 6 || (a.slot < 2 && !a.leaving)
    for (const a of list) if (!front(a)) this.drawActor(a, t)
    this.drawLogo()
    for (const a of list) if (front(a)) this.drawActor(a, t)
    this.drawParticles()
    this.report(t)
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
    const tempo = a.spec.state === 'running' ? 0.55 : 2.8
    const bob = this.o.reduced || off ? 0 : Math.sin((t / 1000) * ((Math.PI * 2) / tempo) + a.phase) * 1.6
    const ground = a.y.x
    const feet = ground - 1
    const bodyBottom = feet - size * 0.18 - a.jy + bob
    const cy = bodyBottom - size / 2
    const alpha = Math.max(0, Math.min(1, a.alpha.x))
    const sq = a.squash.x
    const sx = 1 + (1 - sq) * 0.7

    // Ground shadow, shrinking and fading with the hop.
    const lift = Math.min(1, a.jy / 70)
    ctx.globalAlpha = alpha * (1 - lift * 0.6)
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
    ctx.translate(a.x.x, bodyBottom)
    ctx.rotate(a.tilt.x)
    ctx.scale(sx, sq)

    // Feet: two white ovals, stepping while it works.
    const step = a.spec.state === 'running' ? Math.sin(t / 110 + a.phase) * size * 0.03 : 0
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = 'rgba(0,0,0,.08)'
    ctx.lineWidth = 0.8
    for (const [fx, fy] of [
      [-0.2, step],
      [0.2, -step],
    ] as const) {
      ctx.beginPath()
      ctx.ellipse(fx * size, size * 0.12 + fy + a.jy * 0.04, size * 0.13, size * 0.075, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }

    if (a.pose === 'dash' && t - a.dashAt < 300) {
      const k = 1 - (t - a.dashAt) / 300
      ctx.strokeStyle = a.spec.tint
      ctx.lineCap = 'round'
      ctx.lineWidth = 1.6
      for (let i = 0; i < 3; i++) {
        ctx.globalAlpha = alpha * k * 0.8
        const y = -size * (0.25 + i * 0.22)
        ctx.beginPath()
        ctx.moveTo(-size * 0.62, y)
        ctx.lineTo(-size * (0.62 + 0.4 * k + i * 0.06), y + size * 0.05)
        ctx.stroke()
      }
      ctx.globalAlpha = alpha
    }

    if (a.spec.ghost) {
      this.drawGhost(a, size)
      ctx.restore()
      ctx.globalAlpha = 1
      return
    }
    const sprite = off ? a.gray : a.sprite
    if (sprite) ctx.drawImage(sprite, -size / 2, -size, size, size)
    else {
      ctx.fillStyle = a.spec.tint
      roundedRect(ctx, -size / 2, -size, size, size, size * 0.3)
      ctx.fill()
    }

    // Gloves float beside the body, the hero's hands carrying the pose.
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = 'rgba(0,0,0,.1)'
    for (let i = 0; i < 2; i++) {
      ctx.beginPath()
      ctx.arc(
        (a.hx[i] as Spring).x * size,
        -size * 0.5 + (a.hy[i] as Spring).x * size,
        size * 0.12,
        0,
        Math.PI * 2,
      )
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()

    if (a.spec.state === 'running') {
      ctx.strokeStyle = a.spec.tint
      ctx.lineWidth = 1.8
      ctx.lineCap = 'round'
      ctx.beginPath()
      const r = Math.max(3.5, size * 0.1)
      const start = (t / 1000) * 5.5
      ctx.arc(a.x.x, cy - size / 2 - r - 6, r, start, start + Math.PI * 1.3)
      ctx.stroke()
    }
    if (off && !this.o.reduced) {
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

  private drawGhost(a: Actor, size: number) {
    const ctx = this.ctx
    const lit = a.lit.x
    roundedRect(ctx, -size / 2, -size, size, size, size * 0.3)
    if (lit > 0.01) {
      ctx.globalAlpha = lit
      ctx.fillStyle = a.spec.tint
      ctx.fill()
      ctx.globalAlpha = 1
    }
    ctx.setLineDash([3, 3])
    ctx.lineWidth = 1.2
    ctx.strokeStyle = this.colors.ghost
    ctx.stroke()
    ctx.setLineDash([])
    // Closed eyes until pointed at, then open and round.
    ctx.fillStyle = lit > 0.5 ? '#fff' : this.colors.ghost
    ctx.strokeStyle = ctx.fillStyle
    ctx.lineWidth = 1.4
    ctx.lineCap = 'round'
    for (const ex of [-0.16, 0.16]) {
      ctx.beginPath()
      if (lit > 0.5) ctx.arc(ex * size, -size * 0.55, size * 0.055, 0, Math.PI * 2)
      else {
        ctx.moveTo((ex - 0.06) * size, -size * 0.53)
        ctx.quadraticCurveTo(ex * size, -size * 0.49, (ex + 0.06) * size, -size * 0.53)
      }
      if (lit > 0.5) ctx.fill()
      else ctx.stroke()
    }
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
        y: a.y.x - size * 0.18 - size / 2 - a.jy,
        size,
        shown: t >= a.enterAt && a.alpha.to > 0.05,
      })
    }
    this.o.onLayout(this.boxes)
  }
}
