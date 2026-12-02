import { create } from 'zustand'
import { realtime } from '../../lib/realtime'
import { hasUnsaved } from '../../lib/unsaved'
import { notesSince, type ReleaseNote, type VersionInfo } from './notes'

declare const __GG_BUILD__: VersionInfo | null
/** Null outside production builds: dev servers and tests never look for updates. */
export const BUILD: VersionInfo | null = typeof __GG_BUILD__ === 'undefined' ? null : __GG_BUILD__

export const IDLE_MS = 30_000
const POLL_MS = 10 * 60_000
const RECONNECT_DELAY_MS = 3_000
const SETTLE_MS = 5_000
const LAST_BUILD = 'gg.build'
const RELOADED_FOR = 'gg.reloadedFor'
const MAX_NOTES = 30

export const useUpdates = create<{
  /** A newer build is deployed and this page has not reloaded into it yet. */
  pending: VersionInfo | null
  /** What changed since the build this browser ran before. */
  notes: ReleaseNote[] | null
  hidePending: boolean
}>()(() => ({ pending: null, notes: null, hidePending: false }))

export interface WatchDeps {
  current: VersionInfo
  fetchVersion: () => Promise<VersionInfo>
  /** Safe to reload without the person losing anything or being interrupted. */
  quiet: () => boolean
  /** False when it will not reload (already tried for this build). */
  reload: (to: VersionInfo) => boolean
  onPending: (v: VersionInfo) => void
}

/** Compares the deployed build with the running one and reloads into it once the page is quiet. */
export function createUpdateWatch(d: WatchDeps) {
  let pending: VersionInfo | null = null
  let reloading = false
  const settle = () => {
    if (pending && !reloading && d.quiet()) reloading = d.reload(pending)
  }
  const check = async () => {
    let v: VersionInfo
    try {
      v = await d.fetchVersion()
    } catch {
      return false
    }
    if (v.id === d.current.id) return false
    if (pending?.id !== v.id) {
      pending = v
      reloading = false
      d.onPending(v)
    }
    settle()
    return true
  }
  return { check, settle }
}

const TEXT_INPUT = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', ''])

/** Typing into a field that still holds text. */
function typing() {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return !!el.textContent?.trim()
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUT.has(el.type)))
    return el.value.trim() !== ''
  return false
}

/** In the background or left alone, with no modal open, nothing unsaved and no text under the caret. */
export function pageQuiet(lastInput: number, now = Date.now()) {
  if (hasUnsaved() || typing() || document.querySelector('[aria-modal="true"], dialog[open]')) return false
  return document.visibilityState === 'hidden' || now - lastInput >= IDLE_MS
}

const getJson = async <T>(path: string): Promise<T> => {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  return (await res.json()) as T
}

const storage = {
  get: (s: Storage, k: string) => {
    try {
      return s.getItem(k)
    } catch {
      return null
    }
  },
  set: (s: Storage, k: string, v: string) => {
    try {
      s.setItem(k, v)
    } catch {}
  },
}

/** After a reload into a new build, lists what shipped since the build this browser ran last. */
export async function showChanges(current: VersionInfo, loadNotes: () => Promise<ReleaseNote[]>) {
  const raw = storage.get(localStorage, LAST_BUILD)
  storage.set(localStorage, LAST_BUILD, JSON.stringify(current))
  let prev: VersionInfo | null = null
  try {
    prev = raw ? (JSON.parse(raw) as VersionInfo) : null
  } catch {}
  if (!prev?.id || !prev.at || prev.id === current.id) return
  const notes = notesSince(await loadNotes().catch(() => []), prev, current).slice(0, MAX_NOTES)
  if (notes.length) useUpdates.setState({ notes })
}

/** Starts watching for deploys; returns the cleanup. */
export function startUpdates(current: VersionInfo | null = BUILD) {
  if (!current) return () => {}
  void showChanges(current, () => getJson<ReleaseNote[]>('/release-notes.json'))
  let lastInput = Date.now()
  const watch = createUpdateWatch({
    current,
    fetchVersion: () => getJson<VersionInfo>('/version.json'),
    quiet: () => pageQuiet(lastInput),
    reload: (to) => {
      // A cached index.html can bring back the old build; reload once per build, then leave it to the card.
      if (storage.get(sessionStorage, RELOADED_FOR) === to.id) return false
      storage.set(sessionStorage, RELOADED_FOR, to.id)
      location.reload()
      return true
    },
    onPending: (pending) => useUpdates.setState({ pending, hidePending: false }),
  })

  const onInput = () => {
    lastInput = Date.now()
  }
  let lastCheck = Date.now()
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') return watch.settle()
    if (Date.now() - lastCheck < 60_000) return
    lastCheck = Date.now()
    void watch.check()
  }
  // A deploy deleted the lazy chunk this page asked for: the new build has it.
  const onChunkError = () => {
    void watch.check().then((found) => {
      if (found && !hasUnsaved()) location.reload()
    })
  }
  const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const
  for (const e of INPUT) window.addEventListener(e, onInput, { passive: true, capture: true })
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('vite:preloadError', onChunkError)
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  // The server restarts on deploy, so the socket reconnecting is the first sign of one.
  const offReconnect = realtime.onReconnect(() => {
    clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(() => void watch.check(), RECONNECT_DELAY_MS)
  })
  const poll = setInterval(() => void watch.check(), POLL_MS)
  const settle = setInterval(watch.settle, SETTLE_MS)
  return () => {
    for (const e of INPUT) window.removeEventListener(e, onInput, { capture: true })
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('vite:preloadError', onChunkError)
    offReconnect()
    clearTimeout(reconnectTimer)
    clearInterval(poll)
    clearInterval(settle)
  }
}
