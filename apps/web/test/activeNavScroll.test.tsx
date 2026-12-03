import { render } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useActiveNavScroll } from '../src/features/admin/useActiveNavScroll'

const rect = (left: number, width: number) => ({ left, width, right: left + width }) as DOMRect

function Strip() {
  const ref = useRef<HTMLDivElement>(null)
  useActiveNavScroll(ref, 'b')
  return (
    <div ref={ref} data-testid="strip">
      <button type="button">a</button>
      <button type="button" aria-current="page">
        b
      </button>
    </div>
  )
}

describe('useActiveNavScroll', () => {
  it('centers the active item within the strip even when the strip starts after a sibling (返回消息)', () => {
    const scrollTo = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      // The strip sits 160px from the left (after 返回消息), is 200px wide and scrolled 40px.
      if (this.dataset.testid === 'strip') return rect(160, 200)
      if (this.getAttribute('aria-current') === 'page') return rect(400, 80)
      return rect(0, 0)
    })
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockReturnValue(40)
    HTMLElement.prototype.scrollTo = scrollTo
    render(<Strip />)
    // Item at 400-160+40 = 280 within the content; centered: 280 - (200-80)/2 = 220.
    expect(scrollTo).toHaveBeenCalledWith({ left: 220, behavior: 'instant' })
    vi.restoreAllMocks()
  })
})
