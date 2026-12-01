import { t } from '../i18n'
import { toast } from '../ui/toast'

/** Copies text; plain-http LAN access has no `navigator.clipboard`, so it falls back to a selected textarea. */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('copy refused')
  } finally {
    area.remove()
  }
}

const COPIED_FLASH = 1500

// The button behind a copy: copies run from click handlers, so the capturing listener has seen it by then; an older
// click means a keyboard shortcut copied, which has no button to mark.
const PRESS_WINDOW = 1000
let pressed: { button: HTMLButtonElement | null; at: number } | undefined
document.addEventListener(
  'click',
  (e) => {
    pressed = { button: (e.target as Element).closest?.('button') ?? null, at: Date.now() }
  },
  true,
)

let live: HTMLElement | undefined
const copiedTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>()
/** Confirms a copy on the pressed button (a ✓ for a moment, announced for screen readers); a menu item, gone or
 *  closing by now, can't show it. */
function flashCopied(b: HTMLButtonElement | null | undefined, done: string) {
  if (!b?.isConnected || b.closest('[role="menu"]') || !b.getClientRects().length) return false
  if (getComputedStyle(b).position === 'static') b.style.position = 'relative'
  const prev = copiedTimers.get(b)
  if (prev !== undefined) clearTimeout(prev)
  b.dataset.copied = ''
  copiedTimers.set(
    b,
    setTimeout(() => {
      delete b.dataset.copied
      copiedTimers.delete(b)
    }, COPIED_FLASH),
  )
  if (!live?.isConnected) {
    live = document.createElement('div')
    live.className = 'ui-copied-live'
    live.setAttribute('role', 'status')
    document.body.append(live)
  }
  live.textContent = done
  return true
}

function drawToPng(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  if (!width || !height) return Promise.reject(new Error('empty image'))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.reject(new Error('canvas unavailable'))
  ctx.drawImage(source, 0, 0, width, height)
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/png'),
  )
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const el = new Image()
    el.onload = () => {
      URL.revokeObjectURL(url)
      resolve(el)
    }
    el.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('image decode failed'))
    }
    el.src = url
  })
}

async function blobToPng(blob: Blob, fallbackImg?: HTMLImageElement | null): Promise<Blob> {
  const mime = blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime === 'image/png') return blob
  if (mime !== 'image/svg+xml' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob)
      try {
        return await drawToPng(bitmap, bitmap.width, bitmap.height)
      } finally {
        bitmap.close?.()
      }
    } catch {
      // Fall through to HTMLImageElement decoding (e.g. formats rejected by createImageBitmap).
    }
  }
  if (fallbackImg?.complete && (fallbackImg.naturalWidth || fallbackImg.clientWidth)) {
    const w = fallbackImg.naturalWidth || fallbackImg.clientWidth
    const h = fallbackImg.naturalHeight || fallbackImg.clientHeight
    try {
      return await drawToPng(fallbackImg, w, h)
    } catch {
      // Fall through to object URL copy if the element could not be drawn.
    }
  }
  const el = await loadImage(blob)
  return drawToPng(el, el.naturalWidth, el.naturalHeight)
}

/** Copies an image URL to the system clipboard as PNG (passes a promise to ClipboardItem to preserve Safari gesture). */
export async function copyImage(src: string, img?: HTMLImageElement | null) {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write)
    throw new Error('image clipboard unsupported')
  const png = fetch(src, { credentials: 'same-origin' }).then(async (res) => {
    if (!res.ok) throw new Error('image fetch failed')
    return blobToPng(await res.blob(), img)
  })
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}

function confirmCopy(op: Promise<void>, done: string, fail: string, usePressed = true) {
  const button = usePressed && pressed && Date.now() - pressed.at < PRESS_WINDOW ? pressed.button : null
  return op.then(
    () => void (flashCopied(button, done) || toast({ type: 'success', message: done })),
    () => void toast({ type: 'error', message: fail }),
  )
}

/** Copies text, confirming on the pressed button when it is still there and with a toast otherwise. */
export const copyWithToast = (text: string, done: string, fail = t('复制失败')) =>
  confirmCopy(copyText(text), done, fail)

/** Copies an image, confirming on the pressed button or via toast (e.g. keyboard shortcut). */
export const copyImageWithToast = (
  src: string,
  img?: HTMLImageElement | null,
  options?: { done?: string; fail?: string; toastOnly?: boolean },
) =>
  confirmCopy(
    copyImage(src, img),
    options?.done ?? t('已复制图片'),
    options?.fail ?? t('复制失败，请右键图片复制'),
    !options?.toastOnly,
  )
