import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import { PROTOCOL_VERSION, type TerminalLive } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import Fastify, { type FastifyInstance } from 'fastify'
import { ZodError } from 'zod'
import type { Ctx } from './context.js'
import { daemonGateway } from './daemon/gateway.js'
import { bots } from './db/schema.js'
import { localize, type MessageKey, t } from './i18n/index.js'
import { HttpError } from './lib/errors.js'
import { originCheck } from './lib/origin.js'
import { adminRoutes } from './modules/admin/routes.js'
import { adminTeamRoutes } from './modules/admin/teams.js'
import { adminWorkMemberRoutes } from './modules/admin/work-members.js'
import { agentToolRoutes } from './modules/agent-tools/routes.js'
import { approvalRoutes } from './modules/approvals/routes.js'
import { startApprovalTimer } from './modules/approvals/service.js'
import { artifactRoutes } from './modules/artifacts/routes.js'
import { siteRoutes } from './modules/artifacts/sites.js'
import { attachmentRoutes } from './modules/attachments/routes.js'
import { feishuAuthRoutes } from './modules/auth/feishu.js'
import { authRoutes } from './modules/auth/routes.js'
import { requireUser } from './modules/auth/session.js'
import { avatarRoutes } from './modules/avatars/routes.js'
import { botMemoryRoutes } from './modules/bots/memories.js'
import { botRoutes } from './modules/bots/routes.js'
import { shareRequestRoutes } from './modules/bots/share-requests.js'
import { Mirrors } from './modules/candidates/mirror.js'
import { candidateRoutes } from './modules/candidates/routes.js'
import { startCandidates } from './modules/candidates/service.js'
import { connectorCliRoutes } from './modules/connectors/routes.js'
import { conversationStatsRoutes } from './modules/conversation-stats/routes.js'
import { feishuChatRoutes } from './modules/feishu/chats.js'
import { startFeishuConfigRetry } from './modules/feishu/config.js'
import { feishuCardRoutes } from './modules/feishu/custom-card.js'
import { startFeishu } from './modules/feishu/gateway.js'
import { startFeishuInbound } from './modules/feishu/inbound.js'
import { startFeishuInvite } from './modules/feishu/invite.js'
import { startFeishuMembers } from './modules/feishu/members.js'
import { feishuIdle, stopFeishuMirror } from './modules/feishu/mirror.js'
import { stopRegister } from './modules/feishu/register.js'
import { feishuRoutes } from './modules/feishu/routes.js'
import { startChatTabSync } from './modules/feishu/tabs.js'
import { gitRoutes } from './modules/git/routes.js'
import { startGitOperationSweep } from './modules/git/service.js'
import { gitAccountRoutes } from './modules/git-accounts/routes.js'
import { groupTabRoutes } from './modules/group-tabs/routes.js'
import { extraRepoRoutes } from './modules/groups/extra-repos.js'
import { groupRoutes } from './modules/groups/routes.js'
import { groupSettingsRoutes } from './modules/groups/settings.js'
import { feishuProjectRoutes } from './modules/integrations/feishu-project.js'
import { knowledgeRoutes } from './modules/knowledge/routes.js'
import { startAgentLoginRelay } from './modules/machines/agent-login.js'
import { machineRoutes } from './modules/machines/routes.js'
import { marketRoutes } from './modules/market/routes.js'
import { mcpRoutes } from './modules/mcp/routes.js'
import { migrateMcpSecrets } from './modules/mcp/secrets.js'
import { messageRoutes } from './modules/messages/routes.js'
import { notificationRoutes } from './modules/notifications/routes.js'
import { personalRoutes } from './modules/personal/routes.js'
import { pinRoutes } from './modules/pins/routes.js'
import { pluginRoutes } from './modules/plugins/routes.js'
import { startPreviewEngine } from './modules/previews/engine.js'
import { previewServerFactory, routeUpgrades, startPortListeners } from './modules/previews/gateway.js'
import { previewRoutes } from './modules/previews/routes.js'
import { startPreviewReaper } from './modules/previews/service.js'
import { shareRoutes } from './modules/previews/shares.js'
import { tunnelGateway } from './modules/previews/tunnel.js'
import { providerRoutes } from './modules/providers/routes.js'
import { questionRoutes } from './modules/questions/routes.js'
import { startQuestionTimer } from './modules/questions/service.js'
import { reactionRoutes } from './modules/reactions/routes.js'
import { releaseRoutes } from './modules/releases/routes.js'
import { repoRoutes } from './modules/repos/routes.js'
import { backfillRepos } from './modules/repos/service.js'
import { startRunEngine } from './modules/runs/engine.js'
import { startRetention } from './modules/runs/retention.js'
import { runRoutes } from './modules/runs/routes.js'
import { startRunSearchText } from './modules/runs/search-text.js'
import { startOfflineExpiry } from './modules/runs/stop.js'
import { stopRoutes } from './modules/runs/stop-routes.js'
import { savedRoutes } from './modules/saved/routes.js'
import { startReminderEngine } from './modules/saved/service.js'
import { startScheduleEngine } from './modules/schedules/engine.js'
import { scheduleRoutes } from './modules/schedules/routes.js'
import { searchRoutes } from './modules/search/routes.js'
import { secretRoutes } from './modules/secrets/routes.js'
import { sidebarRoutes } from './modules/sidebar/routes.js'
import { skillRoutes } from './modules/skills/routes.js'
import { startSyncEngine } from './modules/sync/engine.js'
import { syncRoutes } from './modules/sync/routes.js'
import { joinRequestRoutes } from './modules/team-sections/join-requests.js'
import { teamSectionRoutes } from './modules/team-sections/routes.js'
import { teamRoutes } from './modules/teams/routes.js'
import { TerminalDaemonTransport } from './modules/terminals/daemon.js'
import { terminalLinkRoutes } from './modules/terminals/links.js'
import { terminalRoutes } from './modules/terminals/routes.js'
import { TerminalService } from './modules/terminals/sessions.js'
import { terminalSpaceRoutes } from './modules/terminals/spaces.js'
import { threadRoutes } from './modules/threads/routes.js'
import { usageRoutes } from './modules/usage/routes.js'
import { userRoutes } from './modules/users/routes.js'
import { webhookRoutes } from './modules/webhooks/routes.js'
import { currentRepo, startWorkspaceEngine } from './modules/workspaces/provision.js'
import { workspaceRoutes } from './modules/workspaces/routes.js'
import { resolveWorkspaceBinding } from './modules/workspaces/state.js'
import { webGateway } from './realtime/gateway.js'
import type { TlsOptions } from './tls.js'

/** `logStream`: capture the request log (tests asserting what it never contains). */
export async function buildApp(ctx: Ctx, opts: { https?: TlsOptions | null; logStream?: Writable } = {}) {
  const logger = opts.logStream
    ? { level: 'trace', stream: opts.logStream }
    : process.env.GONGGONG_LOG === '1'
  // Route plugins are typed for the default http server; the https instance exposes the same API.
  const serverFactory = previewServerFactory(ctx, opts.https ?? null)
  const app = Fastify({ logger, serverFactory }) as unknown as FastifyInstance
  localize(app)
  await app.register(cookie)
  await app.register(websocket)
  // After the websocket plugin: its onResponse hook then closes the socket of a refused upgrade.
  originCheck(app)
  app.addHook('onReady', async () => {
    routeUpgrades(ctx, app.server)
  })
  app.addHook('onClose', startPortListeners(ctx, opts.https ?? null))
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError)
      return reply.status(err.status).send({ error: err.code, message: err.message })
    if (err instanceof ZodError)
      return reply
        .status(400)
        .send({ error: 'invalid', message: t((err.issues[0]?.message ?? 'invalid') as MessageKey) })
    app.log.error(err)
    return reply.status(500).send({ error: 'invalid', message: t('服务器出错了，请稍后重试') })
  })
  app.get('/api/health', async () => ({ ok: true, protocol: PROTOCOL_VERSION }))
  await app.register(groupRoutes(ctx))
  await app.register(personalRoutes(ctx))
  await app.register(extraRepoRoutes(ctx))
  await app.register(groupSettingsRoutes(ctx))
  await app.register(sidebarRoutes(ctx))
  await app.register(teamSectionRoutes(ctx))
  await app.register(joinRequestRoutes(ctx))
  await app.register(messageRoutes(ctx))
  await app.register(threadRoutes(ctx))
  await app.register(savedRoutes(ctx))
  app.addHook('onClose', startReminderEngine(ctx))
  await app.register(reactionRoutes(ctx))
  await app.register(attachmentRoutes(ctx))
  await app.register(webGateway(ctx))
  await app.register(daemonGateway(ctx))
  await app.register(tunnelGateway(ctx))
  await app.register(previewRoutes(ctx))
  await app.register(shareRoutes(ctx))
  await app.register(runRoutes(ctx))
  app.addHook('onClose', startPreviewEngine(ctx))
  app.addHook('onClose', startPreviewReaper(ctx))
  const stopRunEngine = startRunEngine(ctx)
  app.addHook('onClose', stopRunEngine)
  await app.register(stopRoutes(ctx))
  app.addHook('onClose', startOfflineExpiry(ctx))
  const stopRetention = startRetention(ctx)
  app.addHook('onClose', stopRetention)
  app.addHook('onClose', startRunSearchText(ctx))
  const stopScheduleEngine = startScheduleEngine(ctx)
  app.addHook('onClose', stopScheduleEngine)
  await app.register(scheduleRoutes(ctx))
  await app.register(webhookRoutes(ctx))
  await app.register(knowledgeRoutes(ctx))
  await app.register(botMemoryRoutes(ctx))
  await app.register(pinRoutes(ctx))
  await app.register(groupTabRoutes(ctx))
  app.addHook('onClose', startSyncEngine(ctx))
  await app.register(syncRoutes(ctx))
  await app.register(artifactRoutes(ctx))
  await app.register(siteRoutes(ctx))
  const stopWorkspaceEngine = startWorkspaceEngine(ctx)
  app.addHook('onClose', stopWorkspaceEngine)
  const stopApprovalTimer = startApprovalTimer(ctx)
  app.addHook('onClose', async () => stopApprovalTimer())
  await app.register(approvalRoutes(ctx))
  const stopQuestionTimer = startQuestionTimer(ctx)
  app.addHook('onClose', async () => stopQuestionTimer())
  await app.register(questionRoutes(ctx))
  await app.register(authRoutes(ctx))
  await app.register(feishuAuthRoutes(ctx))
  await app.register(userRoutes(ctx))
  await app.register(avatarRoutes(ctx))
  await app.register(teamRoutes(ctx))
  let terminals!: TerminalService
  const daemonTerminals = new TerminalDaemonTransport(ctx, (sessionId, state) => {
    terminals.update(sessionId, state)
  })
  terminals = new TerminalService(ctx, daemonTerminals)
  const reconcileTerminals = (machineId: string, live: TerminalLive[]) =>
    void terminals.reconcile(machineId, live)
  ctx.hub.on('terminals', reconcileTerminals)
  app.addHook('onClose', async () => void ctx.hub.off('terminals', reconcileTerminals))
  await app.register(terminalRoutes({ ctx, terminals }))
  await app.register(terminalSpaceRoutes({ ctx, terminals }))
  await app.register(
    terminalLinkRoutes({
      user: (req) => requireUser(ctx, req),
      authorize: (userId, groupId, botId) => terminals.authorize(userId, groupId, botId),
      exists: async (target, file) => {
        const { groupId, botId } = target
        const [bot] = await ctx.db.select().from(bots).where(eq(bots.id, botId))
        if (!bot?.machineId) return false
        const repo = await currentRepo(ctx, groupId, botId)
        const binding = await resolveWorkspaceBinding(ctx.db, groupId, botId)
        const workspace = binding
          ? binding.workspaceSpec({ repo, extras: [] })
          : { repo, cdPath: target.cdPath ?? null }
        const result = await ctx.hub.request(
          bot.machineId,
          {
            t: 'files.read',
            requestId: randomUUID(),
            groupId,
            botId,
            workspace,
            path: file.path,
            maxBytes: 0,
          },
          'files.read.result',
          10_000,
        )
        return !!result && !result.error
      },
    }),
  )
  await app.register(machineRoutes(ctx))
  app.addHook('onClose', startAgentLoginRelay(ctx))
  await app.register(connectorCliRoutes(ctx))
  await app.register(providerRoutes(ctx))
  await app.register(botRoutes(ctx))
  await app.register(shareRequestRoutes(ctx))
  await app.register(notificationRoutes(ctx))
  await app.register(workspaceRoutes(ctx))
  await app.register(gitRoutes(ctx))
  app.addHook('onClose', startGitOperationSweep(ctx))
  await app.register(repoRoutes(ctx))
  await app.register(gitAccountRoutes(ctx))
  await backfillRepos(ctx)
  await app.register(usageRoutes(ctx))
  await app.register(conversationStatsRoutes(ctx))
  await app.register(releaseRoutes(ctx))
  await app.register(adminRoutes(ctx))
  await app.register(adminTeamRoutes(ctx))
  await app.register(adminWorkMemberRoutes(ctx))
  await app.register(feishuRoutes(ctx))
  await app.register(feishuCardRoutes(ctx))
  await app.register(feishuChatRoutes(ctx))
  await app.register(feishuProjectRoutes(ctx))
  startFeishuInbound(ctx)
  startFeishuMembers(ctx)
  startFeishuInvite(ctx)
  app.addHook('onClose', startFeishuConfigRetry(ctx))
  app.addHook('onClose', async () => {
    stopFeishuMirror(ctx)
    stopRegister(ctx)
    await feishuIdle(ctx)
  })
  app.addHook('onClose', await startFeishu(ctx))
  app.addHook('onClose', startChatTabSync(ctx))
  // Base-branch mirrors serve both the @ file candidates and ⌘K file search.
  const mirrors = new Mirrors(join(process.env.GONGGONG_DATA_DIR ?? '.gonggong-dev/data', 'mirrors'), ctx.now)
  await migrateMcpSecrets(ctx)
  await app.register(mcpRoutes(ctx))
  await app.register(secretRoutes(ctx))
  await app.register(skillRoutes(ctx))
  await app.register(pluginRoutes(ctx))
  await app.register(marketRoutes(ctx))
  await app.register(agentToolRoutes(ctx))
  await app.register(searchRoutes(ctx, mirrors))
  await app.register(candidateRoutes(ctx, mirrors))
  app.addHook('onClose', startCandidates(ctx))
  return app
}
