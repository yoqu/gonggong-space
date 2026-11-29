export interface Point {
  x: number
  y: number
}

/** Change between two frames of a two-finger touch: pinch ratio, twist (radians) and midpoint travel. */
export function twoFinger(prev: [Point, Point], next: [Point, Point]) {
  const span = ([a, b]: [Point, Point]) => Math.hypot(b.x - a.x, b.y - a.y)
  const angle = ([a, b]: [Point, Point]) => Math.atan2(b.y - a.y, b.x - a.x)
  const mid = ([a, b]: [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  let rotate = angle(next) - angle(prev)
  if (rotate > Math.PI) rotate -= 2 * Math.PI
  if (rotate < -Math.PI) rotate += 2 * Math.PI
  return { scale: span(next) / Math.max(1, span(prev)), rotate, from: mid(prev), to: mid(next) }
}
