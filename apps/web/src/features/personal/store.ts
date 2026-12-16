import {
  type BotDto,
  type CreatePersonalProjectReq,
  type CreateTaskReq,
  type GroupDto,
  LIVE_RUN_STATUSES,
  liveRunOf,
  type MessageDto,
  type PersonalBootstrapDto,
  type PersonalProjectDto,
  type PersonalTaskDto,
  type ReorderPersonalProjectsReq,
  type RunDto,
  type TaskStatus,
  type UpdatePersonalProjectReq,
  type UpdateTaskReq,
  type WebEvent,
} from '@gonggong/protocol'
import { create } from 'zustand'
import { shallow } from 'zustand/shallow'
import { useSession } from '../../app/session'
import { api, errorText } from '../../lib/api'
import { storedTeam } from '../../lib/team'
import { otherTeam } from '../teams/store'

const sortProjects = (list: PersonalProjectDto[]) =>
  [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))

const sortTasks = (list: PersonalTaskDto[]) =>
  [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

const upsertById = <T extends { id: string }>(list: T[], item: T) =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [item, ...list]

const LIVE: RunDto['status'][] = ['running', 'awaiting_approval', 'awaiting_answer']

function deriveStatus(runs: GroupDto['liveRuns'], fallback: TaskStatus, nextRun?: RunDto): TaskStatus {
  if (runs.some((r) => r.status === 'awaiting_approval' || r.status === 'awaiting_answer')) return 'awaiting'
  if (runs.some((r) => r.status === 'running' || r.status === 'queued')) return 'running'
  if (nextRun?.status === 'forbidden' || nextRun?.status === 'expired' || nextRun?.status === 'interrupted') {
    return 'failed'
  }
  if (nextRun?.status === 'completed') return nextRun.errorKind ? 'failed' : 'completed'
  return fallback
}

function patchGroupWithMessage(g: GroupDto, m: MessageDto): GroupDto {
  if (m.seq <= g.lastSeq || (m.threadRootId && !m.alsoSent)) return g
  const line = m.body.replace(/\n[\s\S]*$/, '').slice(0, 80)
  return {
    ...g,
    lastSeq: m.seq,
    last: m.kind === 'event' ? line : `${m.authorName}：${line}`,
    lastI18n: m.kind === 'event' ? m.i18n : undefined,
    lastAt: m.createdAt,
  }
}

function patchTaskWithRun(task: PersonalTaskDto, run: RunDto, bots: BotDto[]): PersonalTaskDto {
  const g = task.group
  const had = g.liveRunIds.includes(run.id)
  const liveRunIds =
    LIVE.includes(run.status) === had
      ? g.liveRunIds
      : had
        ? g.liveRunIds.filter((id) => id !== run.id)
        : [...g.liveRunIds, run.id]
  const current = g.liveRuns.find((r) => r.id === run.id)
  const me = useSession.getState().user?.id ?? ''
  const owner = bots.find((b) => b.id === run.botId)?.ownerId ?? null
  const next = LIVE_RUN_STATUSES.includes(run.status) ? liveRunOf(run, me, owner) : null
  const liveRuns = !next
    ? current
      ? g.liveRuns.filter((r) => r !== current)
      : g.liveRuns
    : !current
      ? [...g.liveRuns, next]
      : shallow(current, next)
        ? g.liveRuns
        : g.liveRuns.map((r) => (r === current ? next : r))
  const nextGroup =
    liveRunIds === g.liveRunIds && liveRuns === g.liveRuns ? g : { ...g, liveRunIds, liveRuns }
  const nextStatus = deriveStatus(liveRuns, task.status, run)
  if (nextGroup === g && nextStatus === task.status) return task
  return { ...task, group: nextGroup, status: nextStatus }
}

interface PersonalState {
  projects: PersonalProjectDto[]
  archivedProjects: PersonalProjectDto[]
  tasks: PersonalTaskDto[]
  archivedTasks: PersonalTaskDto[]
  archivedCount: number
  loaded: boolean
  archivedLoaded: boolean
  loading: boolean
  error: string | null
  archivedError: string | null
  teamId: string | null
  activityOpen: boolean
  setActivityOpen: (open: boolean) => void
  hasTask: (taskId: string) => boolean
  load: (opts?: { includeArchived?: boolean; force?: boolean }) => Promise<void>
  createProject: (body: CreatePersonalProjectReq) => Promise<PersonalProjectDto>
  updateProject: (id: string, body: UpdatePersonalProjectReq) => Promise<PersonalProjectDto>
  deleteProject: (id: string) => Promise<void>
  reorderProjects: (ids: string[]) => Promise<void>
  createTask: (body: CreateTaskReq) => Promise<PersonalTaskDto>
  updateTask: (id: string, body: UpdateTaskReq) => Promise<PersonalTaskDto>
  deleteTask: (id: string) => Promise<void>
  markRead: (taskId: string, seq?: number) => Promise<void>
  applyEvent: (e: WebEvent) => void
  applyGroupEvent: (e: WebEvent, bots?: BotDto[]) => void
  reset: () => void
}

const initial = {
  projects: [],
  archivedProjects: [],
  tasks: [],
  archivedTasks: [],
  archivedCount: 0,
  loaded: false,
  archivedLoaded: false,
  loading: false,
  error: null,
  archivedError: null,
  teamId: null,
  activityOpen: false,
}

function applyProjectUpdate(s: PersonalState, project: PersonalProjectDto): Partial<PersonalState> {
  if (project.archivedAt) {
    const wasActive = s.projects.some((p) => p.id === project.id)
    const wasArchived = s.archivedProjects.some((p) => p.id === project.id)
    return {
      projects: s.projects.filter((p) => p.id !== project.id),
      archivedProjects: sortProjects(upsertById(s.archivedProjects, project)),
      archivedCount: wasActive && !wasArchived ? s.archivedCount + 1 : s.archivedCount,
    }
  }
  const wasArchived = s.archivedProjects.some((p) => p.id === project.id)
  return {
    projects: sortProjects(upsertById(s.projects, project)),
    archivedProjects: s.archivedProjects.filter((p) => p.id !== project.id),
    archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
  }
}

function applyProjectRemove(s: PersonalState, projectId: string): Partial<PersonalState> {
  const wasArchived = s.archivedProjects.some((p) => p.id === projectId)
  return {
    projects: s.projects.filter((p) => p.id !== projectId),
    archivedProjects: s.archivedProjects.filter((p) => p.id !== projectId),
    archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
    tasks: s.tasks.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t)),
    archivedTasks: s.archivedTasks.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t)),
  }
}

export const usePersonalStore = create<PersonalState>()((set, get) => ({
  ...initial,
  setActivityOpen: (activityOpen) => set({ activityOpen }),
  hasTask: (taskId) =>
    get().tasks.some((t) => t.id === taskId) || get().archivedTasks.some((t) => t.id === taskId),
  async load(opts) {
    const teamId = storedTeam()
    const includeArchived = Boolean(opts?.includeArchived)
    if (get().loading && !opts?.force && !includeArchived && get().teamId === teamId) return
    set({ loading: true, ...(includeArchived ? { archivedError: null } : { error: null }) })
    try {
      const q = includeArchived ? '?includeArchived=1' : ''
      const res = await api.get<PersonalBootstrapDto>(`/personal/bootstrap${q}`)
      const activeProjects = sortProjects(res.projects.filter((p) => !p.archivedAt))
      const archivedProjects = sortProjects(res.projects.filter((p) => !!p.archivedAt))
      const active = sortTasks(res.tasks.filter((t) => !t.archivedAt))
      const archived = sortTasks(res.tasks.filter((t) => !!t.archivedAt))
      set((s) => ({
        projects: activeProjects,
        archivedProjects: includeArchived ? archivedProjects : s.archivedProjects,
        tasks: includeArchived && !active.length && s.loaded ? s.tasks : active,
        archivedTasks: includeArchived ? archived : s.archivedTasks,
        archivedCount: res.archivedCount,
        loaded: true,
        archivedLoaded: includeArchived ? true : s.archivedLoaded,
        loading: false,
        ...(includeArchived ? { archivedError: null } : { error: null }),
        teamId,
      }))
    } catch (e) {
      set({
        loading: false,
        ...(includeArchived ? { archivedError: errorText(e) } : { error: errorText(e) }),
      })
    }
  },
  async createProject(body) {
    const project = await api.post<PersonalProjectDto>('/personal-projects', body)
    set((s) => ({ projects: sortProjects(upsertById(s.projects, project)) }))
    return project
  },
  async updateProject(id, body) {
    const project = await api.patch<PersonalProjectDto>(`/personal-projects/${id}`, body)
    set((s) => applyProjectUpdate(s, project))
    return project
  },
  async deleteProject(id) {
    await api.del(`/personal-projects/${id}`)
    set((s) => applyProjectRemove(s, id))
  },
  async reorderProjects(ids) {
    const payload: ReorderPersonalProjectsReq = { ids }
    const res = await api.put<PersonalProjectDto[] | undefined>('/personal-projects/order', payload)
    if (Array.isArray(res)) {
      set({ projects: sortProjects(res) })
      return
    }
    const rank = new Map(ids.map((id, i) => [id, i]))
    set((s) => ({
      projects: sortProjects(
        s.projects.map((p) => (rank.has(p.id) ? { ...p, sortOrder: rank.get(p.id) ?? p.sortOrder } : p)),
      ),
    }))
  },
  async createTask(body) {
    const task = await api.post<PersonalTaskDto>('/tasks', body)
    set((s) => ({ tasks: sortTasks(upsertById(s.tasks, task)) }))
    return task
  },
  async updateTask(id, body) {
    const task = await api.patch<PersonalTaskDto>(`/tasks/${id}`, body)
    set((s) => {
      if (task.archivedAt) {
        const wasActive = s.tasks.some((t) => t.id === id)
        return {
          tasks: s.tasks.filter((t) => t.id !== id),
          archivedTasks: sortTasks(upsertById(s.archivedTasks, task)),
          archivedCount: wasActive ? s.archivedCount + 1 : s.archivedCount,
        }
      }
      const wasArchived = s.archivedTasks.some((t) => t.id === id)
      return {
        tasks: sortTasks(upsertById(s.tasks, task)),
        archivedTasks: s.archivedTasks.filter((t) => t.id !== id),
        archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
      }
    })
    return task
  },
  async deleteTask(id) {
    await api.del(`/tasks/${id}`)
    set((s) => {
      const wasArchived = s.archivedTasks.some((t) => t.id === id)
      return {
        tasks: s.tasks.filter((t) => t.id !== id),
        archivedTasks: s.archivedTasks.filter((t) => t.id !== id),
        archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
      }
    })
  },
  async markRead(taskId, seq) {
    const current = get().tasks.find((t) => t.id === taskId)
    if (!current || (!current.unreadCompleted && current.group.unread === 0)) return
    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === taskId ? { ...t, unreadCompleted: false, group: { ...t.group, unread: 0 } } : t,
      ),
    }))
    try {
      await api.post<GroupDto>(`/groups/${taskId}/read`, seq !== undefined ? { seq } : {})
    } catch {
      // ignore transient mark-read failure; next open/reconnect syncs
    }
  },
  applyEvent(e) {
    const syncArchivedIfMissing = (
      id: string,
      unarchived: boolean,
      activeList: { id: string }[],
      archivedList: { id: string }[],
    ) => {
      const s = get()
      if (
        !s.archivedLoaded &&
        s.archivedCount > 0 &&
        unarchived &&
        !activeList.some((x) => x.id === id) &&
        !archivedList.some((x) => x.id === id)
      ) {
        void api
          .get<PersonalBootstrapDto>('/personal/bootstrap')
          .then((res) => set({ archivedCount: res.archivedCount }))
          .catch(() => {})
      }
    }

    if (e.t === 'personal.projectUpdated') {
      if (otherTeam(e.project.teamId)) return
      const prev = get()
      syncArchivedIfMissing(e.project.id, !e.project.archivedAt, prev.projects, prev.archivedProjects)
      set((s) => applyProjectUpdate(s, e.project))
    } else if (e.t === 'personal.projectRemoved') {
      const prev = get()
      syncArchivedIfMissing(e.projectId, true, prev.projects, prev.archivedProjects)
      set((s) => applyProjectRemove(s, e.projectId))
    } else if (e.t === 'personal.taskUpdated') {
      if (otherTeam(e.task.group.teamId)) return
      const prev = get()
      syncArchivedIfMissing(e.task.id, !e.task.archivedAt, prev.tasks, prev.archivedTasks)
      set((s) => {
        if (e.task.archivedAt) {
          const wasActive = s.tasks.some((t) => t.id === e.task.id)
          const wasArchived = s.archivedTasks.some((t) => t.id === e.task.id)
          return {
            tasks: s.tasks.filter((t) => t.id !== e.task.id),
            archivedTasks: sortTasks(upsertById(s.archivedTasks, e.task)),
            archivedCount: wasActive && !wasArchived ? s.archivedCount + 1 : s.archivedCount,
          }
        }
        const wasArchived = s.archivedTasks.some((t) => t.id === e.task.id)
        return {
          tasks: sortTasks(upsertById(s.tasks, e.task)),
          archivedTasks: s.archivedTasks.filter((t) => t.id !== e.task.id),
          archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
        }
      })
    } else if (e.t === 'personal.taskRemoved') {
      const prev = get()
      syncArchivedIfMissing(e.taskId, true, prev.tasks, prev.archivedTasks)
      set((s) => {
        const wasArchived = s.archivedTasks.some((t) => t.id === e.taskId)
        return {
          tasks: s.tasks.filter((t) => t.id !== e.taskId),
          archivedTasks: s.archivedTasks.filter((t) => t.id !== e.taskId),
          archivedCount: wasArchived ? Math.max(0, s.archivedCount - 1) : s.archivedCount,
        }
      })
    } else if (e.t === 'group.updated' && e.group.kind === 'task') {
      if (otherTeam(e.group.teamId)) return
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === e.group.id ? { ...t, group: e.group } : t)),
        archivedTasks: s.archivedTasks.map((t) => (t.id === e.group.id ? { ...t, group: e.group } : t)),
      }))
    }
  },
  applyGroupEvent(e, bots = []) {
    if (e.t === 'message.new') {
      set((s) => ({
        tasks: sortTasks(
          s.tasks.map((t) =>
            t.id === e.message.groupId
              ? { ...t, group: patchGroupWithMessage(t.group, e.message), updatedAt: e.message.createdAt }
              : t,
          ),
        ),
      }))
    } else if (e.t === 'run.updated') {
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === e.run.groupId ? patchTaskWithRun(t, e.run, bots) : t)),
      }))
    }
  },
  reset: () => set({ ...initial }),
}))
