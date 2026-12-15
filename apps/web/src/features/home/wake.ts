import { type Pen, star } from '../bots/rig/material'
import { vault } from '../bots/rig/vault'

export type Trace = { x: number; y: number; time: number }

export function wake(
  c: Pen,
  t: number,
  dx: number,
  dy: number,
  color: string,
  back: boolean,
  trace: Trace[],
) {
  c.clearRect(-100, -145, c.canvas.width, c.canvas.height)
  if (t <= 0 || t >= 1) {
    trace.length = 0
    return
  }
  const now = performance.now()
  const recent = vault(t, dx, dy)
  trace.push({ x: recent.x, y: recent.y, time: now })
  let tail = trace[0]
  while (tail && tail.time < now - 205) {
    trace.shift()
    tail = trace[0]
  }
  if (!tail || trace.length < 2) return
  const strength = Math.min(1, t * 7, (1 - t) * 6)
  c.save()
  c.lineCap = 'round'
  const trail = c.createLinearGradient(tail.x, tail.y, recent.x, recent.y)
  trail.addColorStop(0, '#63dfff00')
  trail.addColorStop(0.42, '#63dfff')
  trail.addColorStop(0.78, color)
  trail.addColorStop(1, '#fff')
  for (const strand of [-1, 0, 1]) {
    c.beginPath()
    for (const p of trace) {
      const k = (now - p.time) / 205
      const offset = strand * (7 + 9 * Math.sin(k * Math.PI))
      c.lineTo(p.x + offset * Math.sin(t * 4), p.y + offset * Math.cos(t * 4))
    }
    c.globalAlpha = strength * (strand === 0 ? 0.22 : 0.56)
    c.strokeStyle = trail
    c.lineWidth = strand === 0 ? 13 : 2.4
    c.stroke()
  }
  for (let i = 0; i < 12; i++) {
    const k = (t * 2.7 + i / 12) % 1
    const p = trace[Math.floor((1 - k) * (trace.length - 1))]
    if (!p) continue
    const spread = 13 + 30 * k
    c.globalAlpha = strength * Math.sin(k * Math.PI) * 0.92
    star(
      c,
      p.x + Math.sin(i * 4) * spread,
      p.y + Math.cos(i * 5) * spread,
      2 + (i % 5),
      i % 3 === 0 ? '#ffb333' : i % 3 === 1 ? '#42cdeb' : color,
    )
  }
  // Keep the splash behind the wrists and above the text field.
  const burst = back ? (0.24 - t) / 0.24 : (t - 0.76) / 0.24
  if (burst > 0 && burst < 1) {
    c.translate(back ? 0 : dx, back ? 44 : dy + 7)
    c.globalAlpha = Math.sin(burst * Math.PI) * 0.8
    for (const side of [-1, 1]) {
      for (let j = 0; j < 3; j++) {
        const x = side * (18 + (28 + 9 * j) * Math.sqrt(burst))
        const y = -(13 + 9 * j) * Math.sin(burst * Math.PI * 0.85)
        star(c, x, y, 3 + j, j === 1 ? '#ffb333' : color)
      }
    }
    c.beginPath()
    c.ellipse(0, 0, 27 + 47 * burst, 3 + 4 * burst, 0, 0, Math.PI * 2)
    c.lineWidth = 1.7 * (1 - burst)
    c.strokeStyle = color
    c.stroke()
  }
  c.restore()
}
