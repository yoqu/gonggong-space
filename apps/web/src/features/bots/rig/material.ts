export type Pen = CanvasRenderingContext2D
export type Clay = readonly [string, string, string, string]
export const cream: Clay = ['#fffefa', '#fff8ef', '#f0ded1', '#c8aa9f']
export const white: Clay = ['#ffffff', '#f8f7ff', '#e0dce8', '#aea8bf']
export const ink: Clay = ['#565467', '#363544', '#242334', '#141427']
export const cobalt: Clay = ['#69bbff', '#0699ff', '#0565ed', '#1439a4']
export const sky: Clay = ['#8bf9fb', '#41dee5', '#03accc', '#2360c2']
export const honey: Clay = ['#ffe7b7', '#ffb360', '#ef7927', '#b5461f']

const paths = new Map<string, Path2D>()
export function path(d: string) {
  let p = paths.get(d)
  if (!p) {
    p = new Path2D(d)
    paths.set(d, p)
  }
  return p
}
export function oval(x: number, y: number, rx: number, ry: number, angle = 0) {
  const p = new Path2D()
  if (typeof p.ellipse === 'function')
    p.ellipse(x, y, Math.max(0.001, rx), Math.max(0.001, ry), angle, 0, Math.PI * 2)
  return p
}
export function box(x: number, y: number, w: number, h: number, r: number) {
  const p = new Path2D()
  if (typeof p.roundRect === 'function') p.roundRect(x, y, w, h, r)
  return p
}
export function line(c: Pen, p: Path2D, color: string | CanvasGradient, width: number) {
  c.strokeStyle = color
  c.lineWidth = width
  c.stroke(p)
}
export function fill(c: Pen, p: Path2D, color: string | CanvasGradient) {
  c.fillStyle = color
  c.fill(p)
}
export function ramp(c: Pen, x: number, y: number, xx: number, yy: number, ...colors: string[]) {
  const g = c.createLinearGradient(x, y, xx, yy)
  colors.forEach((s, i) => {
    g.addColorStop(i / (colors.length - 1), s)
  })
  return g
}
// Lighting is evaluated in each part's local frame, including a narrow bounced-light rim.
export function sculpt(c: Pen, p: Path2D, m: Clay, x: number, y: number, r: number) {
  const g = c.createRadialGradient(x - r * 0.34, y - r * 0.6, 0, x - r * 0.22, y - r * 0.4, r * 1.65)
  g.addColorStop(0, m[0])
  g.addColorStop(0.39, m[1])
  g.addColorStop(0.78, m[2])
  g.addColorStop(1, m[3])
  fill(c, p, g)
  c.save()
  c.clip(p)
  line(
    c,
    p,
    ramp(c, x, y - r, x, y + r, '#ffffff83', '#ffffff0c', '#25123422', '#ffffff50'),
    Math.min(2.3, r * 0.11),
  )
  c.restore()
}
export function bead(c: Pen, m: Clay, x: number, y: number, rx: number, ry = rx, a = 0) {
  sculpt(c, oval(x, y, rx, ry, a), m, x, y, Math.max(rx, ry))
}
export function haze(c: Pen, x: number, y: number, w: number, h: number, color = '#1f112d47') {
  c.save()
  c.translate(x, y)
  c.scale(w, h)
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1)
  g.addColorStop(0, color)
  g.addColorStop(1, `${color.slice(0, 7)}00`)
  c.fillStyle = g
  c.fillRect(-1, -1, 2, 2)
  c.restore()
}
export function star(c: Pen, x: number, y: number, r: number, color: string) {
  c.save()
  c.translate(x, y)
  c.scale(r, r)
  fill(c, path('M0 -1 Q.16 -.15 1 0 Q.16 .15 0 1 Q-.16 .15 -1 0 Q-.16 -.15 0 -1Z'), color)
  c.restore()
}
