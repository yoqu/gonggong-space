import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useListGlide } from '../src/ui/glide'

const reduce = (on: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: on && q === '(prefers-reduced-motion: reduce)',
    addEventListener() {},
    removeEventListener() {},
  }))

function List({ ids }: { ids: string[] }) {
  const ref = useListGlide<HTMLDivElement>(ids.join(), '.row[data-id]')
  return (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id} className="row" data-id={id} />
      ))}
    </div>
  )
}

/** Rows sit 40px apart in DOM order. */
function layout() {
  const animate = vi.fn()
  Element.prototype.animate = animate as unknown as Element['animate']
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const i = [...document.querySelectorAll('.row[data-id]')].indexOf(this)
    const top = i < 0 ? 0 : i * 40
    return { top, bottom: top + 40, left: 0, right: 200, width: 200, height: 40 } as DOMRect
  })
  return animate
}

describe('useListGlide: rows below one that left close the gap', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('slides the rows below up from their old places; rows above stay', () => {
    reduce(false)
    document.documentElement.style.setProperty('--spring-smooth', '379ms ease-out')
    const animate = layout()
    const { rerender } = render(<List ids={['a', 'b', 'c', 'd']} />)
    rerender(<List ids={['a', 'c', 'd']} />)
    const moved = animate.mock.contexts.map((el) => (el as HTMLElement).dataset.id)
    expect(moved).toEqual(['c', 'd'])
    expect(animate.mock.calls[0]![0]).toEqual([{ translate: '0 40px' }, { translate: '0 0' }])
    expect(animate.mock.calls[0]![1]).toMatchObject({ duration: 379, easing: 'ease-out' })
  })

  it('stays put under reduced motion', () => {
    reduce(true)
    document.documentElement.style.setProperty('--spring-smooth', '379ms ease-out')
    const animate = layout()
    const { rerender } = render(<List ids={['a', 'b', 'c']} />)
    rerender(<List ids={['a', 'c']} />)
    expect(animate).not.toHaveBeenCalled()
  })
})
