import { prefersReducedMotion } from '../../../lib/motion'
import { type FactoryFigure, type FactoryModel, type FactoryStation, figureAttention } from '../model'
import { plateLevel, tallyWorkshop } from '../summary'
import { SpringCamera } from './camera'
import { type Point, twoFinger } from './gesture'
import { GlbLibrary } from './glbLoader'
import { type CampusLayout, LOUNGE, layoutCampus, pickGround, placeOf } from './layout'
import { projectWorldToScreen, type Vec3 } from './math'
import { PlatePool, type PlateSpec } from './plates'
import { loadProps } from './props'
import { CleanroomRenderer, LIGHTING } from './renderer'
import { drawCampus, type FigurePick, pickFigure, pickId } from './scene'

/** What a click or hover lands on. */
export type FactoryTarget =
  | { kind: 'figure'; figure: FactoryFigure }
  | { kind: 'lounge'; botId: string; name: string }
  | { kind: 'desk'; station: FactoryStation }
  | { kind: 'workshop'; groupId: string; name: string }

export interface ControllerOptions {
  /** A tap: on a target, or on nothing (null) to clear the selection. */
  onPick: (target: FactoryTarget | null) => void
  /** The GL context is gone (driver reset, too many contexts): the page falls back to the card list. */
  onLost: () => void
  theme: 'light' | 'dark'
}

/** Name plates shown at once; bots' nearest the centre first. */
const MAX_WORKSHOP_PLATES = 40
const MAX_BOT_PLATES = 24
const CLICK_SLOP = 5
/** Frame gaps (ms, a little under 60 / 30 fps so a display's own beat isn't skipped): full rate while the viewer
 * acts or the camera eases, half once the view has been still for IDLE_AFTER. */
const ACTIVE_GAP = 1000 / 60 - 2
const IDLE_GAP = 1000 / 30 - 2
const IDLE_AFTER = 1000

/**
 * Owns the renderer, camera and input of one canvas: pan (left drag or one finger), orbit (right / Alt / Shift drag or
 * two-finger twist), zoom (wheel, trackpad or two-finger pinch), hover plates and clicks. Draws on requestAnimationFrame while the page is visible.
 */
export class FactoryController {
  private readonly canvas: HTMLCanvasElement
  private readonly renderer: CleanroomRenderer
  private readonly camera = new SpringCamera()
  private readonly glb: GlbLibrary
  private layout: CampusLayout | null = null
  private owners: string[] = []
  private idle = { idle: 0, overflow: 0 }
  /** Frames the campus whenever it changes until the viewer moves the camera themselves. */
  private autoFit = true
  private firstFit = true
  /** Canvas size of the last framing: a rotation or resize frames again while auto-fit holds. */
  private fitW = 0
  private fitH = 0
  private needsFit = false
  private night: number
  private targetNight: number
  private frame = 0
  private last = 0
  private lastDraw = -Infinity
  /** rAF time of the last input or change; `poked` stamps it on the next frame (one clock for both). */
  private lastActive = 0
  private poked = true
  private hovered: FigurePick | null = null
  private hoveredGround: FactoryTarget | null = null
  /** Selection key (see `selectionKey`): drawn as hovered and its plate kept. */
  private selected: string | null = null
  private readonly pointers = new Map<number, Point>()
  private drag: {
    mode: 'pan' | 'orbit'
    x: number
    y: number
    startX: number
    startY: number
    moved: boolean
    /** A plain primary press: only it may end as a click. */
    tap: boolean
  } | null = null
  /** Two fingers down: their previous positions. */
  private touchPair: [Point, Point] | null = null
  /** A gesture took part in this touch: lifting the last finger is not a click. */
  private gestured = false
  private gestureScale = 1
  private readonly plates: PlatePool
  private readonly cleanup: (() => void)[] = []

  /**
   * Adds its own canvas to `stage` (a fresh one per controller: a canvas whose context was released can't get a new
   * one, and React mounts twice in development). Throws when WebGL2 is unavailable.
   */
  constructor(
    stage: HTMLElement,
    overlay: HTMLElement,
    private readonly opts: ControllerOptions,
  ) {
    const canvas = document.createElement('canvas')
    canvas.className = 'factory__canvas'
    stage.insertBefore(canvas, overlay)
    this.canvas = canvas
    try {
      this.renderer = new CleanroomRenderer(canvas)
    } catch (err) {
      canvas.remove()
      throw err
    }
    this.plates = new PlatePool(overlay, (key, target) => {
      if (key === 'lounge') this.focus('lounge')
      else this.opts.onPick(target)
    })
    this.glb = new GlbLibrary((name, geo) => this.renderer.uploadMesh(name, geo))
    this.cleanup.push(loadProps((name, parts) => this.renderer.uploadProp(name, parts)))
    this.night = this.targetNight = LIGHTING[opts.theme].night
    const on = (el: EventTarget, type: string, fn: (e: Event) => void, options?: AddEventListenerOptions) => {
      el.addEventListener(type, fn, options)
      this.cleanup.push(() => el.removeEventListener(type, fn, options))
    }
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'gesturechange'])
      on(canvas, type, () => this.poke(), { passive: true })
    on(canvas, 'pointerdown', (e) => this.onDown(e as PointerEvent))
    on(canvas, 'pointermove', (e) => this.onMove(e as PointerEvent))
    on(canvas, 'pointerup', (e) => this.onUp(e as PointerEvent))
    on(canvas, 'pointercancel', (e) => this.onUp(e as PointerEvent, true))
    on(canvas, 'pointerleave', () => this.setHover(null, null))
    on(canvas, 'contextmenu', (e) => e.preventDefault())
    on(canvas, 'wheel', (e) => this.onWheel(e as WheelEvent), { passive: false })
    // Safari reports trackpad pinch as gesture events (and would zoom the page); other browsers as ctrl+wheel.
    on(canvas, 'gesturestart', (e) => {
      e.preventDefault()
      this.gestureScale = 1
    })
    on(canvas, 'gesturechange', (e) => {
      e.preventDefault()
      const g = e as Event & { scale: number; clientX: number; clientY: number }
      const p = this.local(g)
      this.userMoved()
      this.camera.pinch(g.scale / this.gestureScale, p.x, p.y)
      this.gestureScale = g.scale
    })
    on(canvas, 'webglcontextlost', (e) => {
      e.preventDefault()
      this.stop()
      this.opts.onLost()
    })
    on(document, 'visibilitychange', () => (document.hidden ? this.stop() : this.start()))
    this.start()
  }

  setModel(model: FactoryModel) {
    this.layout = layoutCampus(model)
    this.owners = model.owners
    this.idle = { idle: model.lounge.length, overflow: model.idleOverflow }
    this.hovered = null
    this.hoveredGround = null
    if (this.autoFit) this.needsFit = true
    this.poke()
  }

  /** Something changed on screen: draw at full rate for a while. */
  private poke() {
    this.poked = true
  }

  setSelected(key: string | null) {
    this.selected = key
    this.poke()
  }

  /** Eases the camera onto a selection, closer only when it is far out; the viewer's framing wins from then on. */
  focus(key: string) {
    const at = this.layout && placeOf(this.layout, key)
    if (!at) return
    this.userMoved()
    this.camera.flyTo([at.x, 0.4, at.z], {
      dist: Math.min(this.camera.goalDist, at.dist),
      instant: prefersReducedMotion(),
    })
  }

  /** Frames the whole campus again and lets it follow changes, as on first open. */
  overview() {
    this.autoFit = true
    this.needsFit = true
  }

  private userMoved() {
    this.autoFit = false
    this.needsFit = false
  }

  setTheme(theme: 'light' | 'dark') {
    this.targetNight = LIGHTING[theme].night
    this.poke()
  }

  private start() {
    if (this.frame || document.hidden) return
    this.last = performance.now()
    this.frame = requestAnimationFrame(this.tick)
  }

  private stop() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private readonly tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick)
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000))
    this.last = now
    this.night += (this.targetNight - this.night) * (1 - Math.exp(-dt * 4))
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    if (!this.layout || w === 0 || h === 0) return
    const cam = this.camera
    if (this.autoFit && (w !== this.fitW || h !== this.fitH)) this.needsFit = true
    if (this.needsFit) {
      this.fitW = w
      this.fitH = h
      cam.update(dt, w, h)
      cam.fit(this.layout.bounds, this.firstFit || prefersReducedMotion())
      this.firstFit = false
      this.needsFit = false
    }
    cam.update(dt, w, h)
    if (this.poked) {
      this.poked = false
      this.lastActive = now
    }
    const busy =
      cam.moving || now - this.lastActive < IDLE_AFTER || Math.abs(this.targetNight - this.night) > 1e-3
    if (now - this.lastDraw < (busy ? ACTIVE_GAP : IDLE_GAP)) return
    this.lastDraw = now
    try {
      this.drawFrame(now, cam)
    } catch (err) {
      // A GPU target the device can't build (or any draw failure without a lost context): show the list instead.
      console.warn('3D factory frame failed:', err)
      this.stop()
      this.opts.onLost()
      return
    }
    this.syncPlates()
  }

  private drawFrame(now: number, cam: SpringCamera) {
    const layout = this.layout
    if (!layout) return
    const time = now / 1000
    const r = this.renderer
    r.beginFrame()
    drawCampus(r, layout, cam, {
      time,
      night: this.night,
      hovered: this.hovered ? pickId(this.hovered) : null,
      selected: this.selected,
      owners: this.owners,
      model: (key) => this.glb.get(key),
    })
    const bg = LIGHTING.light.background.map(
      (v, i) => v + ((LIGHTING.dark.background[i] ?? 0) - v) * this.night,
    ) as Vec3
    r.draw(cam, { night: this.night, background: bg }, time, Math.min(34, Math.max(15, cam.dist * 0.9)))
  }

  private local(e: { clientX: number; clientY: number }) {
    const rect = this.canvas.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  private pair(): [Point, Point] | null {
    const [a, b] = [...this.pointers.values()]
    return a && b ? [a, b] : null
  }

  private onDown(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId)
    const p = this.local(e)
    if (this.pointers.size === 0) this.gestured = false
    this.pointers.set(e.pointerId, p)
    if (this.pointers.size >= 2) {
      this.touchPair = this.pair()
      this.drag = null
      this.gestured = true
      return
    }
    const orbit = e.button === 2 || e.altKey || e.shiftKey
    this.drag = {
      mode: orbit ? 'orbit' : 'pan',
      x: p.x,
      y: p.y,
      startX: p.x,
      startY: p.y,
      moved: false,
      tap: !orbit && e.button === 0 && !e.ctrlKey && !e.metaKey,
    }
  }

  private onMove(e: PointerEvent) {
    const p = this.local(e)
    if (!this.pointers.has(e.pointerId)) {
      this.hoverAt(p.x, p.y)
      return
    }
    this.pointers.set(e.pointerId, p)
    const prev = this.touchPair
    if (prev) {
      const next = this.pair()
      if (!next) return
      const g = twoFinger(prev, next)
      this.userMoved()
      this.camera.pan(g.from.x, g.from.y, g.to.x, g.to.y)
      this.camera.pinch(g.scale, g.to.x, g.to.y)
      this.camera.twist(g.rotate)
      this.touchPair = next
      return
    }
    const d = this.drag
    if (!d) return
    if (!d.moved && Math.hypot(p.x - d.startX, p.y - d.startY) >= CLICK_SLOP) {
      d.moved = true
      this.userMoved()
    }
    if (d.mode === 'orbit') this.camera.orbit(p.x - d.x, p.y - d.y)
    else this.camera.pan(d.x, d.y, p.x, p.y)
    d.x = p.x
    d.y = p.y
  }

  private onUp(e: PointerEvent, cancelled = false) {
    this.pointers.delete(e.pointerId)
    const d = this.drag
    this.drag = null
    if (this.touchPair) {
      this.touchPair = this.pointers.size >= 2 ? this.pair() : null
      // The finger left behind keeps panning from where it is, without a jump.
      const [rest] = this.pointers.values()
      if (!this.touchPair && rest)
        this.drag = {
          mode: 'pan',
          x: rest.x,
          y: rest.y,
          startX: rest.x,
          startY: rest.y,
          moved: true,
          tap: false,
        }
      return
    }
    if (cancelled || !d || !d.tap || d.moved || this.gestured) return
    const p = this.local(e)
    if (Math.hypot(p.x - d.startX, p.y - d.startY) >= CLICK_SLOP) return
    this.opts.onPick(this.targetAt(p.x, p.y))
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault()
    const p = this.local(e)
    this.userMoved()
    // A trackpad pinch arrives as ctrl+wheel in small pixel steps.
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.ctrlKey ? e.deltaY * 8 : e.deltaY
    this.camera.zoomAt(dy, p.x, p.y)
  }

  private targetAt(x: number, y: number): FactoryTarget | null {
    if (!this.layout) return null
    const fig = pickFigure(this.layout, this.camera, x, y)
    if (fig)
      return fig.kind === 'figure'
        ? { kind: 'figure', figure: fig.figure }
        : { kind: 'lounge', botId: fig.botId, name: fig.name }
    const g = this.camera.ground(x, y)
    const hit = g && pickGround(this.layout, g.x, g.z)
    if (!hit) return null
    if (hit.kind === 'desk') return { kind: 'desk', station: hit.desk.station }
    return { kind: 'workshop', groupId: hit.workshop.workshop.id, name: hit.workshop.workshop.name }
  }

  private hoverAt(x: number, y: number) {
    if (!this.layout) return
    const fig = pickFigure(this.layout, this.camera, x, y)
    const target = fig ? null : this.targetAt(x, y)
    this.setHover(fig, target)
  }

  private setHover(fig: FigurePick | null, ground: FactoryTarget | null) {
    this.hovered = fig
    this.hoveredGround = ground
    this.canvas.style.cursor = fig || ground ? 'pointer' : ''
  }

  /** DOM plates over the canvas: workshops and the lounge always, bots by distance (only alerts from afar). */
  private syncPlates() {
    const layout = this.layout
    if (!layout) return
    const cam = this.camera
    const pool = this.plates
    pool.begin()
    const project = (p: Vec3) => {
      const s = projectWorldToScreen(p, cam.vp, cam.width, cam.height)
      return s && s.x > -40 && s.x < cam.width + 40 && s.y > 0 && s.y < cam.height + 20 ? s : null
    }
    const put = (key: string, spec: PlateSpec, target: FactoryTarget | null, p: Vec3) => {
      const s = project(p)
      if (s) pool.put(key, spec, target, s.x, s.y)
    }
    for (const ws of layout.workshops.slice(0, MAX_WORKSHOP_PLATES)) {
      const w = ws.workshop
      put(
        `w:${w.id}`,
        {
          kind: 'workshop',
          name: w.name,
          tally: tallyWorkshop(w),
          selected: this.selected === `group:${w.id}`,
        },
        { kind: 'workshop', groupId: w.id, name: w.name },
        [ws.cx, 0.95, ws.cz - ws.d / 2],
      )
    }
    if (this.idle.idle > 0)
      put('lounge', { kind: 'lounge', ...this.idle }, null, [LOUNGE.cx, 1.4, LOUNGE.cz - LOUNGE.d / 2])
    const cx = cam.width / 2
    const cy = cam.height / 2
    const bots = layout.workshops
      .flatMap((ws) => ws.desks.flatMap((d) => d.figures))
      .flatMap((p) => {
        const selected = this.selected === `run:${p.figure.runId}`
        const level = plateLevel(cam.dist, selected)
        if (level === 'far' && !p.figure.needsMe && !figureAttention(p.figure.status)) return []
        const s = project([p.x, 1.05, p.z])
        return s ? [{ p, selected, level, d: selected ? -1 : Math.hypot(s.x - cx, s.y - cy) }] : []
      })
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_BOT_PLATES)
    for (const { p, selected, level } of bots)
      put(
        `f:${p.figure.id}`,
        { kind: 'bot', level, figure: p.figure, selected },
        { kind: 'figure', figure: p.figure },
        [p.x, 1.05, p.z],
      )
    const hover: FactoryTarget | null = this.hovered
      ? this.hovered.kind === 'figure'
        ? { kind: 'figure', figure: this.hovered.figure }
        : { kind: 'lounge', botId: this.hovered.botId, name: this.hovered.name }
      : this.hoveredGround?.kind === 'desk'
        ? this.hoveredGround
        : null
    if (hover) {
      const at = this.hoverPoint(hover)
      if (at) put('hover', { kind: 'card', target: hover }, hover, at)
    }
    pool.end()
  }

  private hoverPoint(t: FactoryTarget): Vec3 | null {
    if (t.kind === 'figure' || t.kind === 'lounge') {
      const h = this.hovered
      return h ? [h.x, 1.25, h.z] : null
    }
    const layout = this.layout
    if (!layout) return null
    if (t.kind === 'desk')
      for (const ws of layout.workshops) {
        const d = ws.desks.find((dk) => dk.station.id === t.station.id)
        if (d) return [d.x, 1.0, d.z]
      }
    return null
  }

  dispose() {
    this.stop()
    for (const off of this.cleanup) off()
    this.glb.dispose()
    this.renderer.dispose()
    this.plates.dispose()
    this.canvas.remove()
  }
}
