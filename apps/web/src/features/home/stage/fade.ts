let scratch: HTMLCanvasElement | null = null

/**
 * A see-through figure is drawn opaque on a scratch canvas, then copied onto `ctx` at `alpha`: drawn straight with
 * alpha, its arms would show through the body where they overlap.
 */
export function drawFaded(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  alpha: number,
  box: { x: number; bottom: number; size: number },
  draw: (g: CanvasRenderingContext2D) => void,
) {
  const c = ctx.canvas
  if (!c?.width || !c?.height || typeof ctx.getTransform !== 'function') {
    ctx.save()
    ctx.globalAlpha = alpha
    draw(ctx)
    ctx.restore()
    return
  }
  if (!scratch) scratch = document.createElement('canvas')
  if (scratch.width !== c.width || scratch.height !== c.height) {
    scratch.width = c.width
    scratch.height = c.height
  }
  const g = scratch.getContext('2d')
  if (!g) {
    ctx.save()
    ctx.globalAlpha = alpha
    draw(ctx)
    ctx.restore()
    return
  }
  const { x, bottom, size } = box
  const x0 = Math.max(0, Math.floor((x - size * 1.3) * dpr))
  const y0 = Math.max(0, Math.floor((bottom - size * 1.7) * dpr))
  const w = Math.ceil(size * 2.6 * dpr)
  const h = Math.ceil(size * 2.1 * dpr)
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(x0, y0, w, h)
  g.setTransform(ctx.getTransform())
  g.globalAlpha = 1
  draw(g)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = alpha
  ctx.drawImage(scratch, x0, y0, w, h, x0, y0, w, h)
  ctx.restore()
}
