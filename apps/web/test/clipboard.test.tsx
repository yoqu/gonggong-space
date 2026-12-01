import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyImage, copyImageWithToast, copyWithToast } from '../src/lib/clipboard'
import { useToasts } from '../src/ui'

afterEach(() => {
  useToasts.setState({ items: [] })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const shown = () => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
}

describe('copyWithToast', () => {
  Object.assign(navigator, { clipboard: { writeText: () => Promise.resolve() } })

  it('marks the pressed button with a ✓ instead of a toast, then restores it', async () => {
    vi.useFakeTimers()
    shown()
    render(
      <button type="button" onClick={() => void copyWithToast('x', '链接已复制')}>
        复制
      </button>,
    )
    const button = screen.getByRole('button', { name: '复制' })
    fireEvent.click(button)
    await act(async () => {})
    expect(button.hasAttribute('data-copied')).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('链接已复制')
    expect(useToasts.getState().items).toEqual([])
    act(() => vi.advanceTimersByTime(1500))
    expect(button.hasAttribute('data-copied')).toBe(false)
  })

  it('falls back to a toast from a menu item or a keyboard shortcut', async () => {
    shown()
    render(
      <div role="menu">
        <button type="button" role="menuitem" onClick={() => void copyWithToast('x', '已复制')}>
          复制
        </button>
      </div>,
    )
    fireEvent.click(screen.getByRole('menuitem'))
    await act(async () => {})
    expect(useToasts.getState().items.map((x) => x.message)).toEqual(['已复制'])
    useToasts.setState({ items: [] })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
    await act(() => copyWithToast('x', '已复制路径'))
    expect(useToasts.getState().items.map((x) => x.message)).toEqual(['已复制路径'])
  })

  it('extends the ✓ flash when clicked again before the first timer fires', async () => {
    vi.useFakeTimers()
    shown()
    render(
      <button type="button" onClick={() => void copyWithToast('x', '链接已复制')}>
        复制
      </button>,
    )
    const button = screen.getByRole('button', { name: '复制' })
    fireEvent.click(button)
    await act(async () => {})
    expect(button.hasAttribute('data-copied')).toBe(true)
    act(() => vi.advanceTimersByTime(1000))
    fireEvent.click(button)
    await act(async () => {})
    act(() => vi.advanceTimersByTime(600))
    expect(button.hasAttribute('data-copied')).toBe(true)
    act(() => vi.advanceTimersByTime(900))
    expect(button.hasAttribute('data-copied')).toBe(false)
  })
})

describe('copyImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes a PNG image directly to the clipboard and converts non-PNG blobs via canvas', async () => {
    const written: Blob[] = []
    class FakeClipboardItem {
      constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: vi.fn(async (items: FakeClipboardItem[]) => {
          const blob = await items[0]!.items['image/png']!
          written.push(blob)
        }),
      },
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('png', { headers: { 'content-type': 'image/png' } })),
    )
    await copyImage('/api/attachments/a1')
    expect(written).toHaveLength(1)
    expect(written[0]!.type).toBe('image/png')

    const close = vi.fn()
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 10, height: 8, close })),
    )
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) =>
      cb(new Blob(['converted'], { type: 'image/png' })),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('jpg', { headers: { 'content-type': 'image/jpeg' } })),
    )
    await copyImage('/api/attachments/a2')
    expect(written).toHaveLength(2)
    expect(written[1]!.type).toBe('image/png')
    expect(drawImage).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('toasts a helpful fallback message when image clipboard writing is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    await act(() => copyImageWithToast('/api/attachments/a1'))
    expect(useToasts.getState().items.at(-1)).toMatchObject({
      type: 'error',
      message: '复制失败，请右键图片复制',
    })
  })
})
