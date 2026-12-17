import { useLayoutEffect, useRef } from 'react'

export function DeviceArt({ name }: { name: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || typeof CanvasRenderingContext2D === 'undefined') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(3, 0, 0, 3, 0, 0)
    ctx.clearRect(0, 0, 36, 30)
    function box(x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) {
      if (!ctx) return
      ctx.beginPath()
      ctx.roundRect(x, y, w, h, r)
      ctx.fillStyle = fill
      ctx.fill()
    }
    const metal = ctx.createLinearGradient(2, 0, 34, 0)
    for (const [i, c] of ['#8592a5', '#d7dfe8', '#f1f5fa', '#c4cdda', '#828da1'].entries())
      metal.addColorStop(i / 4, c)
    const ink = '#263144'
    const studio = /mac[ _-]*studio/i.test(name)
    const laptop = /book|laptop|mbp|notebook|thinkpad|笔记本/i.test(name)
    box(4, 24, 28, 2, 1, '#53658644')
    if (studio || /mac[ _-]*mini/i.test(name)) {
      const y = studio ? 10 : 16
      box(6, 21, 24, 4, 2, ink)
      box(3, y - 3, 30, 26 - y, 4, metal)
      box(4, y - 5, 28, 9, 4, '#dce4ef')
      box(15, y - 1.5, 6, 2, 1, '#758397')
      for (const x of [7, 12]) box(x, studio ? 17 : 20, 3, 1.4, 0.7, ink)
      box(26, studio ? 17 : 20, studio ? 4 : 1.6, 1.5, 0.75, studio ? ink : '#fff')
      return
    }
    const screen = ctx.createLinearGradient(8, 4, 24, 22)
    screen.addColorStop(0, '#85ecff')
    screen.addColorStop(0.46, '#3889ff')
    screen.addColorStop(0.47, '#2650cf')
    screen.addColorStop(1, '#b69aff')
    if (!laptop) box(15, 18, 6, 7, 1, '#9faec0')
    box(3, laptop ? 4 : 2, 30, 20, 3, ink)
    box(4.5, laptop ? 5.5 : 3.5, 27, 17, 1.6, screen)
    box(laptop ? 0 : 10, 23, laptop ? 36 : 16, 2.6, 1.3, metal)
    if (laptop) box(14, 23, 8, 1, 0.5, '#8996ab')
  }, [name])
  return <canvas ref={ref} width={108} height={90} />
}
