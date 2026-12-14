import { randomUUID } from 'node:crypto'
import {
  TERMINAL_DIR_FEATURE,
  TERMINAL_FEATURE,
  TERMINAL_MAX_PER_USER,
  type TerminalCreateReq,
  type TerminalDto,
  type TerminalEndReason,
  type TerminalLive,
  type TerminalOpen,
  type TerminalStatus,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import type { Db } from '../../db/client.js'
import { bots, groupBots, machines, terminalSpaces, users, workspaceInstances } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { canUseWorktree, currentRepo } from '../workspaces/provision.js'
import { auditTerminal } from './audit.js'
import type { TerminalAttachment, TerminalSessions } from './transport.js'

export type { TerminalAttachment, TerminalSessions as TerminalTransport } from './transport.js'

type Session = TerminalDto & {
  userId: string
  machineId: string
  cols: number
  rows: number
  attached: boolean
  /** A machine terminal's space: its shell runs in `cwd`, and its group and bot ids are both the space id. */
  spaceId: string | null
  cwd: string | null
}

type Context = Pick<Ctx, 'hub' | 'now'> & { db: Db }
type Target = { machine: typeof machines.$inferSelect; revoked: boolean }

const dto = ({
  userId: _userId,
  machineId: _machineId,
  cols: _cols,
  rows: _rows,
  attached: _attached,
  spaceId: _spaceId,
  cwd: _cwd,
  ...session
}: Session): TerminalDto => session

/** Daemons report every shell by group and bot; a machine terminal's are both its space id. */
const spaceOfLive = (terminal: TerminalLive) =>
  terminal.groupId === terminal.botId ? terminal.groupId : null

/**
 * Sessions live in memory; the daemon owns the shells. A daemon going offline leaves them running, and its next
 * hello reconciles both ways: shells it no longer has end as daemon_restart, shells this server forgot are adopted.
 */
export class TerminalService {
  private sessions = new Map<string, Session>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private ctx: Context,
    private transport: TerminalSessions,
  ) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation)
    this.queue = result.catch(() => {})
    return result
  }

  private async target(userId: string, groupId: string, botId: string) {
    if (!isUuid(groupId) || !isUuid(botId)) return fail('not_found', 'Bot 不存在')
    const [row] = await this.ctx.db
      .select({ groupBot: groupBots, bot: bots, machine: machines, ownerDisabled: users.disabledAt })
      .from(groupBots)
      .innerJoin(bots, eq(bots.id, groupBots.botId))
      .innerJoin(machines, eq(machines.id, bots.machineId))
      .innerJoin(users, eq(users.id, machines.ownerId))
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, botId)))
    if (!row || row.groupBot.removedAt || row.bot.deletedAt) return fail('not_found', 'Bot 不存在')
    if (row.machine.ownerId !== userId) return fail('forbidden', '只有电脑主人可以使用终端')
    return { ...row, revoked: !!(row.machine.revokedAt || row.ownerDisabled) }
  }

  private requireUsable(target: Target) {
    if (target.revoked) return fail('forbidden', '只有电脑主人可以使用终端')
  }

  /** The space and its machine; only their owner may use it. */
  private async spaceTarget(userId: string, spaceId: string) {
    if (!isUuid(spaceId)) return fail('not_found', '终端不存在')
    const [row] = await this.ctx.db
      .select({ space: terminalSpaces, machine: machines, ownerDisabled: users.disabledAt })
      .from(terminalSpaces)
      .innerJoin(machines, eq(machines.id, terminalSpaces.machineId))
      .innerJoin(users, eq(users.id, machines.ownerId))
      .where(eq(terminalSpaces.id, spaceId))
    // Someone else's space is not theirs to know about; a machine that changed hands is.
    if (!row || row.space.ownerId !== userId) return fail('not_found', '终端不存在')
    if (row.machine.ownerId !== userId) return fail('forbidden', '只有电脑主人可以使用终端')
    return { ...row, revoked: !!(row.machine.revokedAt || row.ownerDisabled) }
  }

  private requireCapability(machine: typeof machines.$inferSelect, feature = TERMINAL_FEATURE) {
    if (machine.os !== 'macos' && machine.os !== 'linux')
      return fail('conflict', '网页终端仅支持 macOS 和 Linux')
    const features = this.ctx.hub.features(machine.id)
    if (!features.includes(TERMINAL_FEATURE) || !features.includes(feature))
      return fail('conflict', '电脑未连接，或客户端版本过旧不支持网页终端')
  }

  private session(id: string) {
    const session = isUuid(id) ? this.sessions.get(id) : undefined
    return session ?? fail('not_found', '终端不存在')
  }

  /** The owner's session, revoked first if its machine was revoked or its bot moved to another machine. */
  private async owned(userId: string, sessionId: string) {
    const session = this.session(sessionId)
    if (session.userId !== userId) return fail('forbidden', '只有电脑主人可以使用终端')
    if (session.spaceId) {
      const target = await this.spaceTarget(userId, session.spaceId)
      this.expire(session, target)
      this.requireUsable(target)
      return { session, target, cdPath: null }
    }
    const target = await this.target(userId, session.groupId, session.botId)
    this.expire(session, target)
    this.requireUsable(target)
    const activeWs = target.groupBot.activeWorkspaceId
    if (activeWs) await this.requireIsolatedReady(target.machine, target.bot.name, activeWs)
    return {
      session,
      target,
      cdPath: activeWs ? null : target.groupBot.cdPath,
      workspaceId: activeWs,
      bindingVersion: target.groupBot.bindingVersion,
    }
  }

  private async requireIsolatedReady(
    machine: typeof machines.$inferSelect,
    botName: string,
    workspaceId: string,
  ) {
    if (!this.ctx.hub.features(machine.id).includes('isolatedWorkspace')) {
      return fail('conflict', '{bot} 所在电脑的共工客户端版本过旧，升级后才能使用独立工作区', {
        bot: botName,
      })
    }
    const [inst] = await this.ctx.db
      .select({ state: workspaceInstances.state })
      .from(workspaceInstances)
      .where(eq(workspaceInstances.id, workspaceId))
    if (inst?.state !== 'ready') return fail('conflict', '当前独立工作区未就绪，无法打开终端')
  }

  /** A new session counted against the user's limit; its shell starts on the first attach. */
  private start(
    userId: string,
    machineId: string,
    place: Pick<Session, 'groupId' | 'botId' | 'spaceId' | 'cwd'>,
    input: TerminalCreateReq,
  ) {
    const active = [...this.sessions.values()].filter(
      (session) => session.userId === userId && session.status === 'running',
    )
    if (active.length >= TERMINAL_MAX_PER_USER) return fail('conflict', '每个用户最多同时打开 4 个终端')
    const timestamp = this.ctx.now().toISOString()
    const session: Session = {
      sessionId: randomUUID(),
      ...place,
      userId,
      machineId,
      status: 'running',
      createdAt: timestamp,
      lastActiveAt: timestamp,
      exitCode: null,
      reason: null,
      cols: input.cols,
      rows: input.rows,
      attached: false,
    }
    this.sessions.set(session.sessionId, session)
    return session
  }

  private expire(session: Session, target: Target) {
    if (target.revoked || session.machineId !== target.machine.id) this.revoke(session)
  }

  /** The shell's machine is no longer this bot's or no longer trusted: stop serving it without waiting on it. */
  private revoke(session: Session) {
    if (session.status !== 'running') return
    this.finish(session, 'closed', null, 'revoked')
    void this.transport.terminate(session).catch(() => {})
  }

  private finish(
    session: Session,
    status: z.infer<typeof TerminalStatus>,
    exitCode: number | null,
    reason: z.infer<typeof TerminalEndReason>,
  ) {
    session.status = status
    session.exitCode = exitCode
    session.reason = reason
    session.lastActiveAt = this.ctx.now().toISOString()
    void auditTerminal(this.ctx as Ctx, {
      actorUserId: null,
      machineId: session.machineId,
      groupId: session.groupId,
      botId: session.botId,
      sessionId: session.sessionId,
      ...(session.spaceId ? { groupId: null, botId: null, spaceId: session.spaceId } : {}),
      action: reason === 'revoked' ? 'revoke' : 'exit',
      workspace: { repo: null, cdPath: null },
      status,
      reason,
    }).catch(() => {})
  }

  create(userId: string, groupId: string, botId: string, input: TerminalCreateReq) {
    return this.serial(async () => {
      const target = await this.target(userId, groupId, botId)
      this.requireUsable(target)
      this.requireCapability(target.machine)
      if (target.groupBot.activeWorkspaceId) {
        await this.requireIsolatedReady(target.machine, target.bot.name, target.groupBot.activeWorkspaceId)
      }
      const session = this.start(
        userId,
        target.machine.id,
        { groupId, botId, spaceId: null, cwd: null },
        input,
      )
      await auditTerminal(this.ctx as Ctx, {
        actorUserId: userId,
        machineId: session.machineId,
        groupId,
        botId,
        sessionId: session.sessionId,
        action: 'create',
        workspace: {
          repo: (await currentRepo(this.ctx as Ctx, groupId, botId))?.id ?? null,
          cdPath: target.groupBot.activeWorkspaceId ? null : target.groupBot.cdPath,
        },
        status: session.status,
        reason: session.reason,
      })
      return dto(session)
    })
  }

  /** The machine terminal's running session, or a new one in its directory. */
  openSpace(userId: string, spaceId: string, input: TerminalCreateReq) {
    return this.serial(async () => {
      const target = await this.spaceTarget(userId, spaceId)
      this.requireUsable(target)
      this.requireCapability(target.machine, TERMINAL_DIR_FEATURE)
      const live = [...this.sessions.values()].find((s) => s.spaceId === spaceId && s.status === 'running')
      if (live) return dto(live)
      const session = this.start(
        userId,
        target.machine.id,
        { groupId: spaceId, botId: spaceId, spaceId, cwd: target.space.cwd },
        input,
      )
      await auditTerminal(this.ctx as Ctx, {
        actorUserId: userId,
        machineId: session.machineId,
        groupId: null,
        botId: null,
        spaceId,
        sessionId: session.sessionId,
        action: 'create',
        workspace: { repo: null, cdPath: target.space.cwd },
        status: session.status,
        reason: session.reason,
      })
      return dto(session)
    })
  }

  /** Ends a machine terminal's running shell, if any (the space is being deleted). */
  async closeSpace(userId: string, spaceId: string) {
    const live = [...this.sessions.values()].find((s) => s.spaceId === spaceId && s.status === 'running')
    if (live) await this.end(userId, live.sessionId).catch(() => this.revoke(live))
  }

  async authorize(userId: string, groupId: string, botId: string) {
    const target = await this.target(userId, groupId, botId)
    this.requireUsable(target)
    return {
      userId,
      groupId,
      botId,
      machineId: target.machine.id,
      cdPath: target.groupBot.activeWorkspaceId ? null : target.groupBot.cdPath,
    }
  }

  list(userId: string, groupId: string, botId: string) {
    return this.serial(async () => {
      const target = await this.target(userId, groupId, botId)
      const sessions = [...this.sessions.values()].filter(
        (session) => session.groupId === groupId && session.botId === botId,
      )
      for (const session of sessions) this.expire(session, target)
      return sessions.map(dto)
    })
  }

  /** Applies a daemon hello's running shells. */
  reconcile(machineId: string, live: TerminalLive[]) {
    return this.serial(async () => {
      const running = new Set(live.map((terminal) => terminal.sessionId))
      for (const session of this.sessions.values()) {
        // A session never attached has no shell yet; its first attach creates one.
        if (
          session.machineId === machineId &&
          session.attached &&
          session.status === 'running' &&
          !running.has(session.sessionId)
        )
          this.finish(session, 'daemon_restart', null, 'daemon_restart')
      }
      const unknown = live.filter((terminal) => !this.sessions.has(terminal.sessionId))
      if (!unknown.length) return
      const [machine] = await this.ctx.db
        .select({ ownerId: machines.ownerId })
        .from(machines)
        .where(eq(machines.id, machineId))
      if (!machine) return
      for (const terminal of unknown) {
        this.sessions.set(terminal.sessionId, {
          ...terminal,
          spaceId: spaceOfLive(terminal),
          cwd: null,
          userId: machine.ownerId,
          machineId,
          status: 'running',
          lastActiveAt: this.ctx.now().toISOString(),
          exitCode: null,
          reason: null,
          attached: true,
        })
      }
    })
  }

  /** An ended session comes back without an attachment, so the socket can report how it ended. */
  async attach(userId: string, sessionId: string, after = 0) {
    const owned = await this.owned(userId, sessionId)
    const { session, target, cdPath } = owned
    const workspaceId = 'workspaceId' in owned ? owned.workspaceId : null
    const bindingVersion = 'bindingVersion' in owned ? owned.bindingVersion : undefined
    if (session.status !== 'running') return { terminal: dto(session) }
    this.requireCapability(target.machine, session.spaceId ? TERMINAL_DIR_FEATURE : TERMINAL_FEATURE)
    const repo = session.spaceId ? null : await currentRepo(this.ctx as Ctx, session.groupId, session.botId)
    const allowWorktree = repo
      ? await canUseWorktree(this.ctx as Ctx, session.groupId, session.botId, {
          machineId: session.machineId,
        })
      : undefined
    const open: TerminalOpen = {
      action: session.attached ? 'attach' : 'create',
      sessionId,
      groupId: session.groupId,
      botId: session.botId,
      workspace: {
        repo,
        cdPath: workspaceId ? null : cdPath,
        ...(workspaceId && { workspaceId, bindingVersion }),
        ...(allowWorktree !== undefined && { allowWorktree }),
      },
      cols: session.cols,
      rows: session.rows,
      after,
      ...(session.cwd ? { cwd: session.cwd } : {}),
    }
    const place = session.spaceId
      ? { groupId: null, botId: null, spaceId: session.spaceId }
      : { groupId: session.groupId, botId: session.botId }
    const audit = (action: 'attach' | 'detach') =>
      auditTerminal(this.ctx as Ctx, {
        actorUserId: userId,
        machineId: session.machineId,
        ...place,
        sessionId,
        action,
        workspace: { repo: open.workspace.repo?.id ?? null, cdPath: open.workspace.cdPath },
        status: session.status,
        reason: session.reason,
      })
    const daemon = await this.transport.attach(open, session.machineId)
    session.attached = true
    await audit('attach')
    const attachment: TerminalAttachment = {
      send: (type, payload) => daemon.send(type, payload),
      subscribe: (onFrame, onDisconnect) => daemon.subscribe(onFrame, onDisconnect),
      close: (reason) => {
        daemon.close(reason)
        if (reason !== 'terminal ended') void audit('detach').catch(() => {})
      },
    }
    return { open, attachment, terminal: dto(session) }
  }

  async end(userId: string, sessionId: string) {
    const { session, target } = await this.owned(userId, sessionId)
    if (session.status !== 'running') return fail('conflict', '终端已结束')
    this.requireCapability(target.machine)
    await this.transport.terminate(session)
    session.status = 'closed'
    session.reason = 'user'
    await auditTerminal(this.ctx as Ctx, {
      actorUserId: userId,
      machineId: session.machineId,
      ...(session.spaceId
        ? { groupId: null, botId: null, spaceId: session.spaceId }
        : { groupId: session.groupId, botId: session.botId }),
      sessionId,
      action: 'terminate',
      workspace: { repo: null, cdPath: null },
      status: session.status,
      reason: session.reason,
    })
    return dto(session)
  }

  /** Applies a daemon-reported end without accepting terminal contents. */
  update(
    sessionId: string,
    state: {
      status: z.infer<typeof TerminalStatus>
      exitCode: number | null
      reason: z.infer<typeof TerminalEndReason> | null
    },
  ) {
    const session = this.sessions.get(sessionId)
    if (session?.status !== 'running' || state.status === 'running') return
    this.finish(session, state.status, state.exitCode, state.reason ?? 'exited')
  }
}
