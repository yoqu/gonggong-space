import { t } from '../../../i18n'
import { stepText } from '../../runs/mcp'
import { stationTitle } from '../FactoryFallbackList'
import { type FactoryFigure, figureAttention } from '../model'
import { FIGURE_STATUS, tallyText, type WorkshopTally } from '../summary'
import type { FactoryTarget } from './controller'

/** What one DOM plate over the canvas shows. */
export type PlateSpec =
  | { kind: 'workshop'; name: string; tally: WorkshopTally; selected: boolean }
  | { kind: 'lounge'; idle: number; overflow: number }
  | { kind: 'bot'; level: 'far' | 'mid' | 'near'; figure: FactoryFigure; selected: boolean }
  | { kind: 'card'; target: FactoryTarget }

/** Movement between press and release beyond which a release on a plate is a drag. */
const CLICK_SLOP = 5

/** Gap kept between a plate and the side of the view. */
const EDGE = 8

/** Draw order and who yields on overlap: higher wins, lower hides. */
const PRIORITY: Record<PlateSpec['kind'], number> = { card: 4, workshop: 3, lounge: 3, bot: 1 }

function el(tag: string, cls: string, text?: string) {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const pct = (done: number, total: number) => (total > 0 ? Math.round((done / total) * 100) : 0)

function botRow(f: FactoryFigure) {
  const row = el('span', 'factory-plate__row')
  row.append(el('span', `factory-plate__act is-${f.status}`))
  if (f.planTotal > 0) {
    const ring = el('span', 'factory-plate__ring')
    ring.style.setProperty('--p', String(pct(f.planDone, f.planTotal)))
    ring.title = `${f.planDone}/${f.planTotal}`
    row.append(ring)
  }
  row.append(el('span', 'factory-plate__name', f.name))
  return row
}

const ctxText = (f: FactoryFigure) => (f.ctxPercent === null ? '' : `${f.ctxPercent}%`)

function fill(node: HTMLElement, spec: PlateSpec) {
  node.replaceChildren()
  switch (spec.kind) {
    case 'workshop': {
      const { tally } = spec
      const live = tally.working + tally.waiting + tally.failing > 0
      const tone = tally.failing ? 'is-error' : tally.waiting ? 'is-waiting' : live ? 'is-live' : ''
      node.className = `factory-plate factory-plate--workshop${spec.selected ? ' is-selected' : ''}`
      const row = el('span', 'factory-plate__row')
      row.append(el('span', `factory-plate__dot ${tone}`), el('span', 'factory-plate__name', spec.name))
      const text = tallyText(tally)
      if (text) row.append(el('span', 'factory-plate__tally', text))
      node.append(row)
      if (tally.planTotal > 0) {
        const bar = el('span', 'factory-plate__bar')
        const done = el('i', '')
        done.style.width = `${pct(tally.planDone, tally.planTotal)}%`
        bar.append(done)
        node.append(bar)
      }
      return
    }
    case 'lounge':
      node.className = 'factory-plate factory-plate--lounge'
      node.textContent = t('{n} 空闲', { n: spec.idle + spec.overflow })
      return
    case 'bot': {
      const f = spec.figure
      const attention = figureAttention(f.status)
      const sel = spec.selected ? ' is-selected' : ''
      if (spec.level === 'far') {
        node.className = `factory-plate factory-plate--alert is-${attention ?? 'mine'}${sel}`
        node.textContent = '!'
        node.title = f.name
        return
      }
      node.className = `factory-plate factory-plate--bot${attention ? ` is-${attention}` : ''}${sel}`
      if (spec.level === 'near') {
        const step = stepText(f)
        const ctx = ctxText(f)
        if (step || ctx) {
          const bubble = el('span', 'factory-plate__bubble')
          if (step) bubble.append(el('span', 'factory-plate__step', step))
          if (ctx) bubble.append(el('span', 'factory-plate__ctx', ctx))
          node.append(bubble)
        }
      }
      node.append(botRow(f))
      return
    }
    case 'card': {
      node.className = 'factory-plate factory-plate--card'
      const target = spec.target
      if (target.kind !== 'figure') {
        node.textContent =
          target.kind === 'desk'
            ? stationTitle(target.station)
            : target.kind === 'lounge'
              ? `${target.name} · ${t('空闲')}`
              : target.name
        return
      }
      const f = target.figure
      node.append(botRow(f))
      const facts = [
        FIGURE_STATUS[f.status].label(),
        f.planTotal ? `${f.planDone}/${f.planTotal}` : '',
        ctxText(f),
      ].filter(Boolean)
      node.append(el('span', 'factory-plate__facts', facts.join(' · ')))
      const step = stepText(f)
      if (step) node.append(el('span', 'factory-plate__step', step))
      return
    }
  }
}

/** Off fades (`is-off`); `cut` (dropped from the frame, so no longer tracked) goes at once instead of trailing. */
function setOff(s: Slot, off: boolean, cut = false) {
  s.node.classList.toggle('is-cut', off && cut)
  if (s.off === off) return
  s.off = off
  s.node.classList.toggle('is-off', off)
}

interface Slot {
  node: HTMLElement
  sig: string
  w: number
  h: number
  /** Placed this frame: screen anchor (bottom centre) and priority. */
  x: number
  y: number
  priority: number
  target: FactoryTarget | null
  /** Faded out (`is-off`): kept in layout so it measures, and fades back in where it is next placed. */
  off: boolean
}

/**
 * The DOM plates over the canvas, one element per key kept across frames: content is rebuilt (and measured) only when
 * it changes, positions every frame. Overlapping plates yield to higher priority ones, fading rather than popping.
 */
export class PlatePool {
  private readonly slots = new Map<string, Slot>()
  private readonly shown = new Set<string>()
  private readonly off: () => void

  constructor(
    private readonly overlay: HTMLElement,
    onClick: (key: string, target: FactoryTarget | null) => void,
  ) {
    let down: { x: number; y: number } | null = null
    const press = (e: MouseEvent) => {
      down = { x: e.clientX, y: e.clientY }
    }
    const click = (e: MouseEvent) => {
      const from = down
      down = null
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      // A press that moved is a drag that ended over the plate, not a click on it.
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) >= CLICK_SLOP) return
      const key = (e.target as HTMLElement).closest<HTMLElement>('[data-plate]')?.dataset.plate
      const slot = key && this.slots.get(key)
      if (slot) onClick(key, slot.target)
    }
    overlay.addEventListener('pointerdown', press)
    overlay.addEventListener('click', click)
    this.off = () => {
      overlay.removeEventListener('pointerdown', press)
      overlay.removeEventListener('click', click)
    }
  }

  begin() {
    this.shown.clear()
  }

  put(key: string, spec: PlateSpec, target: FactoryTarget | null, x: number, y: number) {
    let slot = this.slots.get(key)
    if (!slot) {
      const node = el('div', 'factory-plate')
      node.dataset.plate = key
      node.hidden = true
      this.overlay.appendChild(node)
      slot = { node, sig: '', w: 0, h: 0, x: 0, y: 0, priority: 0, target: null, off: true }
      this.slots.set(key, slot)
    }
    const sig = JSON.stringify(spec)
    if (slot.sig !== sig) {
      fill(slot.node, spec)
      slot.node.classList.toggle('is-off', slot.off)
      slot.sig = sig
      slot.w = slot.node.offsetWidth
      slot.h = slot.node.offsetHeight
    }
    slot.x = x
    slot.y = y
    slot.priority = PRIORITY[spec.kind] + (spec.kind === 'bot' && spec.selected ? 3 : 0)
    slot.target = target
    this.shown.add(key)
  }

  /** Places the plates put this frame, hiding those a stronger one covers, and hides the rest. */
  end() {
    const order = [...this.shown]
      .map((key) => this.slots.get(key) as Slot)
      .sort((a, b) => b.priority - a.priority)
    const taken: { l: number; r: number; t: number; b: number }[] = []
    const width = this.overlay.clientWidth
    for (const s of order) {
      const lo = s.w / 2 + EDGE
      const hi = width - s.w / 2 - EDGE
      const x = hi < lo ? width / 2 : Math.min(Math.max(s.x, lo), hi)
      const box = { l: x - s.w / 2, r: x + s.w / 2, t: s.y - s.h, b: s.y }
      const covered =
        s.priority < PRIORITY.workshop &&
        taken.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)
      setOff(s, covered)
      if (!covered) taken.push(box)
      // A covered plate keeps following its anchor while it fades.
      s.node.style.transform = `translate(${x.toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -100%)`
      s.node.style.zIndex = String(s.priority)
    }
    for (const [key, s] of this.slots) if (!this.shown.has(key)) setOff(s, true, true)
  }

  dispose() {
    this.off()
    for (const s of this.slots.values()) s.node.remove()
    this.slots.clear()
  }
}
