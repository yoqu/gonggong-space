/**
 * App updates (Tauri updater) from the bound server, or GitHub Releases while it hosts none: checked at launch and every
 * 6 hours while 自动升级 is on, or from Settings; a found update downloads in the background and is installed when
 * the user restarts, or by itself while 自动升级 is on once this machine has run no task for a minute. The bundled
 * daemon is stopped right before the relaunch.
 */
import { create } from 'zustand'
import { ipc, type QuitWorkload, type Update } from './ipc'
import { workloadTotal } from './lib/workload'
import { useDaemon } from './store'

const EVERY_MS = 6 * 3600 * 1000
/** How long the machine must stay idle before restarting by itself, so a follow-up message can still start a run. */
const IDLE_MS = 60 * 1000
const IDLE_POLL_MS = 15 * 1000

export type UpdatePhase =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'latest' }
  | { phase: 'downloading'; version: string }
  | { phase: 'ready'; version: string; notes?: string }
  | { phase: 'installing'; version: string }
  | { phase: 'error'; message: string }

export const useUpdate = create<{ state: UpdatePhase; dismissed: boolean; auto: boolean }>()(() => ({
  state: { phase: 'idle' },
  dismissed: false,
  /** 自动升级 is on: a downloaded update is installed by itself once the machine is idle. */
  auto: false,
}))

/** The downloaded update, installed on restart. */
let downloaded: Update | null = null
/** A re-check while an update waits for the restart. */
let refreshing = false

const set = (state: UpdatePhase) => useUpdate.setState({ state })

/** The latest update when it is newer than `than` (the downloaded one), downloaded; null when there is none. */
async function fetchNewer(than?: Update | null) {
  const update = await ipc.checkUpdate()
  if (!update || update.version === than?.version) return null
  await update.download()
  return update
}

function ready(update: Update) {
  downloaded = update
  idleSince = null
  useUpdate.setState({
    state: { phase: 'ready', version: update.version, notes: update.body?.trim() || undefined },
    dismissed: false,
  })
}

/**
 * Checks once and downloads what it finds. While a downloaded update waits for the restart it keeps checking, so an
 * app left running across several releases restarts straight into the latest instead of one release at a time.
 */
export async function checkForUpdate() {
  const { state } = useUpdate.getState()
  if (state.phase === 'ready') {
    if (refreshing) return
    refreshing = true
    try {
      const update = await fetchNewer(downloaded)
      if (update && useUpdate.getState().state.phase === 'ready') ready(update)
    } catch {
      // A failed background re-check keeps the downloaded update; the next check retries.
    } finally {
      refreshing = false
    }
    return
  }
  if (state.phase !== 'idle' && state.phase !== 'latest' && state.phase !== 'error') return
  set({ phase: 'checking' })
  try {
    const update = await ipc.checkUpdate()
    if (!update) return set({ phase: 'latest' })
    set({ phase: 'downloading', version: update.version })
    await update.download()
    ready(update)
  } catch (e) {
    set({ phase: 'error', message: String(e) })
  }
}

/** Background checks while 自动升级 is on; returns the stop function. */
export function startUpdater() {
  const tick = () =>
    ipc.settings().then(
      (s) => {
        useUpdate.setState({ auto: s.autoUpgrade })
        return s.autoUpgrade ? checkForUpdate() : undefined
      },
      () => {},
    )
  void tick()
  const timer = setInterval(tick, EVERY_MS)
  const idle = setInterval(() => void autoRestart(), IDLE_POLL_MS)
  return () => {
    clearInterval(timer)
    clearInterval(idle)
  }
}

/** Since when the daemon has been online with no task while an update is ready and UI is unoccupied. */
let idleSince: number | null = null

/** True while the user is actively viewing the window or has a dialog / dirty form open that a restart would wipe. */
function uiOccupied() {
  if (typeof document === 'undefined') return false
  if (!document.hidden && typeof document.hasFocus === 'function' && document.hasFocus()) return true
  if (
    document.querySelector(
      '[role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]:not([aria-hidden="true"]), [data-dirty="true"]',
    )
  )
    return true
  return false
}

/**
 * Restarts into the downloaded update once the update is ready, not dismissed, the user is not editing/focused,
 * and the daemon has been online with no run for `IDLE_MS` while 自动升级 is on.
 */
export async function autoRestart(now = Date.now()) {
  const { state, dismissed } = useUpdate.getState()
  if (state.phase !== 'ready' || dismissed) {
    idleSince = null
    return
  }
  const s = await ipc.settings().catch(() => null)
  if (!s) {
    idleSince = null
    return
  }
  const auto = s.autoUpgrade
  useUpdate.setState({ auto })
  if (!auto) {
    idleSince = null
    return
  }
  const { snapshot } = useDaemon.getState()
  const companion = s.keepAliveOnQuit === false
  const daemonReady = companion
    ? snapshot.phase === 'running' && snapshot.status.conn.state === 'online' && activeWorkloadCount() === 0
    : snapshot.phase !== 'running' || snapshot.status.conn.state === 'online' || activeRuns() > 0
  if (!daemonReady || uiOccupied()) {
    idleSince = null
    return
  }
  idleSince ??= now
  if (now - idleSince < IDLE_MS) return
  idleSince = null
  await restartToUpdate({ force: false, deferOnBusy: true })
}

/** Runs on this machine that a restart would interrupt. */
export function activeRuns() {
  const { snapshot } = useDaemon.getState()
  return snapshot.phase === 'running' ? snapshot.status.runs.length : 0
}

/** Full workload (runs, terminals, hosted services, previews) on this machine. */
export function activeWorkload(): QuitWorkload {
  const { snapshot } = useDaemon.getState()
  if (snapshot.phase !== 'running') {
    return { runs: 0, terminals: 0, services: 0, previews: 0 }
  }
  return snapshot.workload ?? { runs: snapshot.status.runs.length, terminals: 0, services: 0, previews: 0 }
}

export function activeWorkloadCount() {
  return workloadTotal(activeWorkload())
}

/** Installs the downloaded update (with companion 60s lease when needed) and relaunches the GUI. */
export async function restartToUpdate(opts?: { force?: boolean; deferOnBusy?: boolean }) {
  const update = downloaded
  const { state } = useUpdate.getState()
  if (!update || state.phase !== 'ready') return
  set({ phase: 'installing', version: state.version })
  let active = update
  let leaseHeld = false
  try {
    const initialSettings = await ipc.settings().catch(() => null)
    if (opts?.deferOnBusy && !initialSettings) {
      set({ phase: 'ready', version: state.version, notes: state.notes })
      return
    }
    // A release published since the download would otherwise take one more restart; offline, install what we have.
    const latest = await fetchNewer(update).catch(() => null)
    if (latest) {
      active = latest
      set({ phase: 'installing', version: latest.version })
    }
    const s = (await ipc.settings().catch(() => null)) ?? initialSettings
    if (opts?.deferOnBusy && !s) {
      ready(active)
      return
    }
    if (!s || s.keepAliveOnQuit === false) {
      await ipc.acquireUpgradeLease(60_000, !opts?.force)
      leaseHeld = true
    }
    await active.install()
    await ipc.relaunch()
  } catch (e) {
    if (leaseHeld) {
      await ipc.cancelUpgradeLease().catch(() => {})
    } else if (opts?.deferOnBusy) {
      // Companion busy check rejected before upgrade began: return cleanly to ready so idle polling can retry.
      ready(active)
      return
    }
    set({ phase: 'error', message: String(e) })
  }
}
