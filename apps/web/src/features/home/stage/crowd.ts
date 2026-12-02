/**
 * Places behind the front arc for the rest of the cast: alternating left and right of the wordmark, outward and up a
 * flatter arc, small enough that every one of the 25 characters fits on a wide stage (a narrow one shows the nearest).
 */
export function crowdSpots(w: number, ground: number, k: number) {
  const cx = w / 2
  const size = 26 * Math.max(0.85, k)
  const gap = size + 2
  const inner = w < 440 ? 84 : 112
  const outer = cx - size * 0.6
  const perSide = Math.max(0, Math.floor((outer - inner) / gap) + 1)
  const spots: { x: number; y: number; size: number }[] = []
  for (let i = 0; i < perSide; i++)
    for (const side of [-1, 1]) {
      const dx = inner + i * gap
      spots.push({ x: cx + side * dx, y: ground - 48 * Math.max(0.8, k) - dx * dx * 0.00028, size })
    }
  return spots
}
