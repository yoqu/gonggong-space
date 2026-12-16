import { create } from 'zustand'

export type ShellMode = 'personal' | 'collab'

const modeKey = (userId: string) => `gg.shell.mode:${userId}`
const lastProjectKey = (userId: string, teamId: string) => `gg.personal.lastProject:${userId}:${teamId}`
const lastBotKey = (userId: string, teamId: string) => `gg.personal.lastBot:${userId}:${teamId}`
const foldedProjectsKey = (userId: string) => `gg.personal.foldedProjects:${userId}`

export const personalDraftKey = (userId: string, projectId: string | null, teamId = '') =>
  `gg.personal.draft:${userId}:${teamId || 'default'}:${projectId || 'none'}`

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // storage unavailable (private mode)
  }
}

export function readShellMode(userId?: string): ShellMode {
  if (!userId) return 'collab'
  return safeGet(modeKey(userId)) === 'personal' ? 'personal' : 'collab'
}

export function writeShellMode(userId: string | undefined, mode: ShellMode) {
  if (!userId) return
  safeSet(modeKey(userId), mode)
}

export function readLastProject(userId: string, teamId: string): string | null {
  if (!userId || !teamId) return null
  return safeGet(lastProjectKey(userId, teamId)) || null
}

export function saveLastProject(userId: string, teamId: string, projectId: string | null) {
  if (!userId || !teamId) return
  safeSet(lastProjectKey(userId, teamId), projectId || null)
}

export function readLastBot(userId: string, teamId: string): string | null {
  if (!userId || !teamId) return null
  return safeGet(lastBotKey(userId, teamId)) || null
}

export function saveLastBot(userId: string, teamId: string, botId: string | null) {
  if (!userId || !teamId) return
  safeSet(lastBotKey(userId, teamId), botId || null)
}

export function loadPersonalDraft(userId: string, projectId: string | null, teamId = ''): string {
  if (!userId) return ''
  return safeGet(personalDraftKey(userId, projectId, teamId)) ?? ''
}

export function savePersonalDraft(userId: string, projectId: string | null, text: string, teamId = '') {
  if (!userId) return
  safeSet(personalDraftKey(userId, projectId, teamId), text ? text : null)
}

export function readFoldedProjects(userId: string): string[] {
  if (!userId) return []
  try {
    const raw = safeGet(foldedProjectsKey(userId))
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function saveFoldedProjects(userId: string, ids: string[]) {
  if (!userId) return
  safeSet(foldedProjectsKey(userId), JSON.stringify(ids))
}

/**
 * Infers shell mode from route:
 * - `/personal`, `/tasks/*`, and `kind === 'task'` `/g/*` imply `'personal'`
 * - `/g/*` (non-task), `/t/*`, `/threads`, `/later`, `/home`, `/sandbox`, `/factory` imply `'collab'`
 * - Shared routes (`/works*`, `/market*`, `/machines*`, `/bot/*`, `/machine/*`, `/`) return `null` to preserve context
 */
export function impliedMode(pathname: string, isTaskGroup = false): ShellMode | null {
  if (pathname === '/personal' || pathname.startsWith('/personal/') || pathname.startsWith('/tasks/')) {
    return 'personal'
  }
  if (pathname.startsWith('/g/')) {
    return isTaskGroup ? 'personal' : 'collab'
  }
  if (
    pathname.startsWith('/t/') ||
    pathname === '/threads' ||
    pathname === '/later' ||
    pathname === '/home' ||
    pathname === '/sandbox' ||
    pathname === '/factory'
  ) {
    return 'collab'
  }
  return null
}

interface ShellModeState {
  mode: ShellMode
  userId: string | undefined
  lastPersonalPath: string
  lastCollabPath: string
  projectByKey: Record<string, string | null>
  hydrate: (userId?: string) => void
  setMode: (mode: ShellMode, userId?: string) => void
  selectProject: (userId: string, teamId: string, projectId: string | null) => void
  syncRoute: (pathname: string, search: string, userId?: string, opts?: { isTaskGroup?: boolean }) => void
  switchMode: (
    next: ShellMode,
    navigate: (to: string) => void,
    userId?: string,
    opts?: { hasTask?: (id: string) => boolean },
  ) => void
}

export const useShellMode = create<ShellModeState>()((set, get) => ({
  mode: 'collab',
  userId: undefined,
  lastPersonalPath: '/personal',
  lastCollabPath: '/',
  projectByKey: {},
  hydrate(userId) {
    if (!userId || get().userId === userId) return
    set({
      userId,
      mode: readShellMode(userId),
      lastPersonalPath: '/personal',
      lastCollabPath: '/',
      projectByKey: {},
    })
  },
  setMode(mode, userId) {
    const uid = userId ?? get().userId
    writeShellMode(uid, mode)
    set({ mode, ...(uid ? { userId: uid } : {}) })
  },
  selectProject(userId, teamId, projectId) {
    saveLastProject(userId, teamId, projectId)
    if (!userId || !teamId) return
    const key = `${userId}:${teamId}`
    set((s) => ({ projectByKey: { ...s.projectByKey, [key]: projectId } }))
  },
  syncRoute(pathname, search, userId, opts) {
    const uid = userId ?? get().userId
    const baseMode = uid && uid !== get().userId ? readShellMode(uid) : get().mode
    const implied = impliedMode(pathname, opts?.isTaskGroup ?? false)
    const nextMode = implied ?? baseMode
    if (implied && uid) writeShellMode(uid, implied)

    const full = `${pathname}${search}`
    const patch: Partial<ShellModeState> = {
      mode: nextMode,
      ...(uid ? { userId: uid } : {}),
    }
    if (pathname === '/personal' || pathname.startsWith('/tasks/')) {
      patch.lastPersonalPath = full
    } else if (
      pathname === '/' ||
      pathname === '/home' ||
      (pathname.startsWith('/g/') && !opts?.isTaskGroup) ||
      pathname.startsWith('/t/')
    ) {
      patch.lastCollabPath = full
    }
    set(patch)
  },
  switchMode(next, navigate, userId, opts) {
    get().setMode(next, userId)
    if (next === 'personal') {
      const target = get().lastPersonalPath || '/personal'
      const match = /^\/tasks\/([^/?#]+)/.exec(target)
      const valid = !match || !opts?.hasTask || opts.hasTask(match[1] ?? '')
      navigate(valid ? target : '/personal')
      return
    }
    navigate(get().lastCollabPath || '/')
  },
}))
