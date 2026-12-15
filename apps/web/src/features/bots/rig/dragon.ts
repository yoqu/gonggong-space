import { chestPaths } from '../../home/stage/looks'
import { bead, type Clay, cream, fill, haze, honey, line, type Pen, path, sculpt, star } from './material'
import { type Frame, sides } from './motion'

const jade: Clay = ['#b9ffff', '#59e7f4', '#13aedc', '#1462c1']
const gold: Clay = ['#fff5b6', '#ffce54', '#ff9834', '#cf501c']

export function tail(c: Pen, f: Frame, m: Clay) {
  c.save()
  c.translate(-13 + 18 * f.grip, 26 + 14 * f.grip)
  c.rotate(f.tip * 0.4 + f.drift * 0.12)
  sculpt(c, path('M8 3 Q-13 25 -32 7 Q-38 1 -33 -9 Q-23 7 -6 -8Z'), m, -15, 3, 21)
  c.translate(-32, -4)
  c.rotate(-f.tip * 0.6 + 0.2 * f.breath)
  sculpt(c, path('M1 6 Q-11 -1 -5 -15 Q-3 -9 1 -8 Q4 -13 9 -14 Q11 -3 1 6Z'), jade, 1, -5, 10)
  c.restore()
}

export function dragon(c: Pen, f: Frame, m: Clay, tiny: boolean) {
  bead(c, m, 0, 20, 27, 23)
  c.save()
  c.translate(0, 25)
  c.scale(0.92, 0.92)
  c.translate(-12, -12)
  for (const d of chestPaths('gong')) fill(c, path(d), '#fffdf7')
  c.restore()
  haze(c, 0, 14, 29, 6, '#12288188')
  for (const s of sides) {
    c.save()
    c.scale(s, 1)
    c.translate(19, -28)
    c.rotate(f.tip * s * 0.42 + 0.25 * f.sleep)
    sculpt(
      c,
      path(
        'M-6 1 Q-2 -3 -2 -12 C-3 -19 4 -20 5 -13 L5 -10 Q7 -9 10 -13 C14 -18 19 -12 14 -7 Q11 -3 6 -2 L4 6Z',
      ),
      gold,
      5,
      -6,
      13,
    )
    c.restore()
    c.save()
    c.scale(s, 1)
    c.translate(29, -8)
    c.rotate(f.tip * s * 0.8 + 0.16 * f.breath + 0.42 * f.sleep)
    sculpt(c, path('M-3 -7 Q9 -9 16 -17 Q20 -7 13 -2 L19 -3 Q16 8 3 10 L-6 7Z'), jade, 6, -4, 16)
    if (!tiny) line(c, path('M2 0 Q9 -3 12 -8'), '#cdfbffad', 1.9)
    c.restore()
  }
  sculpt(
    c,
    path('M-36 -5 C-36 -26 -22 -36 0 -36 C26 -36 36 -21 36 -4 Q36 15 0 14 Q-36 15 -36 -5Z'),
    m,
    0,
    -10,
    36,
  )
  sculpt(
    c,
    path('M0 -16 C-12 -25 -27 -19 -29 -6 C-33 6 -19 12 0 12 C20 12 32 6 29 -6 C26 -21 11 -25 0 -16Z'),
    cream,
    0,
    -4,
    27,
  )
  c.save()
  c.translate(0, -30)
  c.rotate(f.tip * 0.7 + f.habit * 0.18)
  sculpt(c, path('M-12 -1 Q-11 -16 7 -20 Q3 -15 3 -11 Q8 -14 13 -12 Q8 -2 0 1Z'), jade, 0, -9, 13)
  c.restore()
  const light = f.worry > 0.5 ? honey : f.work > 0.5 ? jade : gold
  haze(c, 0, -25, 10, 9, '#fff8bb75')
  bead(c, light, 0, -25, 4.5, 5)
  if (!tiny) star(c, -1, -26, 2.5, 'white')
}
