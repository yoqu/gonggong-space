import type {
  BotCapabilitiesDto,
  BotDto,
  BotMemoriesDto,
  BotMemoryDetailDto,
  BotMemoryVersionDto,
  McpServerDto,
  RunStart,
  ServerToDaemon,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DaemonConn } from '../src/daemon/hub.js'
import { groupBots, machines, messages, plugins, pluginVersions, runs } from '../src/db/schema.js'
import { saveSysParams } from '../src/modules/admin/params.js'
import { botMemoryContext } from '../src/modules/bots/memories.js'
import { hostedListingFiles } from '../src/modules/market/service.js'
import { schedule } from '../src/modules/runs/scheduler.js'
import { createTestApp, type TestApp } from './support/app.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const AGENTS = [
  {
    kind: 'claude',
    available: true,
    version: '2.1.4',
    path: '/bin/claude',
    minVersion: '2.0.0',
    catalog: {
      current: 'claude-sonnet-4-6',
      models: [
        {
          value: 'claude-sonnet-4-6',
          name: 'Sonnet 4.6',
          efforts: [{ value: 'high', name: 'High' }],
          effort: 'high',
        },
      ],
      efforts: [{ value: 'high', name: 'High' }],
      effort: 'high',
    },
  },
  {
    kind: 'codex',
    available: true,
    version: '0.114.0',
    path: '/bin/codex',
    minVersion: '0.110.0',
    catalog: {
      current: 'gpt-5.4',
      models: [
        {
          value: 'gpt-5.4',
          name: 'GPT-5.4',
          efforts: [{ value: 'medium', name: 'Medium' }],
          effort: 'medium',
        },
      ],
      efforts: [{ value: 'medium', name: 'Medium' }],
      effort: 'medium',
    },
  },
]

async function actor(o: Parameters<TestApp['seed']['user']>[0] = {}) {
  const user = await t.seed.user(o)
  const cookie = await t.seed.cookie(user.id)
  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } })
  return { user, req }
}

describe('Atomic provider switch & bot capability fields', () => {
  it('supports atomic provider + agentKind + model + effort update and auto-resets provider on agentKind switch', async () => {
    const owner = await actor({ name: '王磊' })
    const admin = await actor({ name: '管理员', role: 'sysadmin' })
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({
      ownerId: owner.user.id,
      machineId: machine.id,
      agentKind: 'claude',
    })

    const sent: ServerToDaemon[] = []
    const conn: DaemonConn = {
      send(msg) {
        sent.push(msg)
        if (msg.t === 'providers.cmd') {
          const catalog = msg.agent === 'codex' ? AGENTS[1]!.catalog : AGENTS[0]!.catalog
          void t.ctx.hub.emit('message', machine.id, {
            t: 'providers.result',
            requestId: msg.requestId,
            ok: true,
            error: null,
            catalog,
          })
        }
      },
      close() {},
    }
    t.ctx.hub.register(machine.id, conn, ['providers', 'codex'])

    // Non-owner (even sysadmin) cannot change provider
    const denied = await admin.req('PATCH', `/api/bots/${bot.id}`, { provider: 'custom-1' })
    expect(denied.statusCode).toBe(403)

    // Atomic provider + agentKind + model + effort update
    const res = await owner.req('PATCH', `/api/bots/${bot.id}`, {
      agentKind: 'codex',
      provider: 'custom-openai',
      model: 'gpt-5.4',
      effort: 'medium',
      systemPrompt: 'x'.repeat(8000),
      memoryMaintenanceEnabled: true,
      memoryMaintenanceCron: '0 4 * * *',
      memoryMaintenanceTz: 'UTC',
      inactivityDays: 7,
    })
    expect(res.statusCode, res.body).toBe(200)
    const dto = res.json<BotDto>()
    expect(dto).toMatchObject({
      agentKind: 'codex',
      model: 'gpt-5.4',
      effort: 'medium',
      memoryMaintenanceEnabled: true,
      memoryMaintenanceCron: '0 4 * * *',
      memoryMaintenanceTz: 'UTC',
      inactivityDays: 7,
    })
    expect(dto.systemPrompt).toHaveLength(8000)
    const useCmds = sent.filter((m) => m.t === 'providers.cmd' && m.action === 'use')
    expect(useCmds).toHaveLength(1)
    expect(useCmds[0]).toMatchObject({ agent: 'codex', botId: bot.id, choice: 'custom-openai' })

    // Switching agentKind without provider auto-resets daemon provider to 'inherit'
    sent.length = 0
    const res2 = await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'claude' })
    expect(res2.statusCode, res2.body).toBe(200)
    const resetCmds = sent.filter((m) => m.t === 'providers.cmd' && m.action === 'use')
    expect(resetCmds).toHaveLength(1)
    expect(resetCmds[0]).toMatchObject({ agent: 'claude', botId: bot.id, choice: 'inherit' })
  })
})

describe('Bot memories API & context injection', () => {
  it('supports CRUD, versions, rollback, BotDto.memoryCount, and botMemoryContext diffs', async () => {
    const owner = await actor({ name: '王磊' })
    const teammate = await actor({ name: '李明' })
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id })

    // Teammate cannot create
    const denied = await teammate.req('POST', `/api/bots/${bot.id}/memories`, {
      title: '偏好',
      body: '用中文回答',
    })
    expect(denied.statusCode).toBe(403)

    // Owner creates pinned memory
    const created = await owner.req('POST', `/api/bots/${bot.id}/memories`, {
      title: '代码风格',
      body: '优先使用早返回，不写冗余注释。',
      tags: ['style'],
      pinned: true,
    })
    expect(created.statusCode, created.body).toBe(201)
    const mem = created.json<BotMemoryDetailDto>()
    expect(mem).toMatchObject({ title: '代码风格', version: 1, pinned: true })

    // Teammate can list; canManage is false
    const listRes = await teammate.req('GET', `/api/bots/${bot.id}/memories`)
    expect(listRes.statusCode).toBe(200)
    expect(listRes.json<BotMemoriesDto>()).toMatchObject({
      canManage: false,
      entries: [{ id: mem.id, title: '代码风格' }],
    })

    // BotDto reflects memoryCount = 1
    const botsRes = await owner.req('GET', '/api/bots')
    const botDto = botsRes.json<BotDto[]>().find((b) => b.id === bot.id)
    expect(botDto?.memoryCount).toBe(1)

    // botMemoryContext returns full block, and null changes when nothing changed since
    const t0 = new Date(Date.now() + 1000)
    const ctx1 = await botMemoryContext(t.db, bot.id, null)
    expect(ctx1.full).toContain('Bot 长期记忆')
    expect(ctx1.full).toContain('优先使用早返回')
    const ctxNoDiff = await botMemoryContext(t.db, bot.id, t0)
    expect(ctxNoDiff.changes).toBeNull()

    // Update creates v2; stale baseVersion returns 409
    const stale = await owner.req('PATCH', `/api/bots/${bot.id}/memories/${mem.id}`, {
      baseVersion: 99,
      body: '冲突内容',
    })
    expect(stale.statusCode).toBe(409)

    const updated = await owner.req('PATCH', `/api/bots/${bot.id}/memories/${mem.id}`, {
      baseVersion: 1,
      body: '优先使用早返回，保持函数简短。',
    })
    expect(updated.statusCode).toBe(200)
    expect(updated.json<BotMemoryDetailDto>().version).toBe(2)

    // Versions + rollback to v1 creates v3
    const vers = await owner.req('GET', `/api/bots/${bot.id}/memories/${mem.id}/versions`)
    expect(vers.json<BotMemoryVersionDto[]>().length).toBe(2)
    const rolled = await owner.req('POST', `/api/bots/${bot.id}/memories/${mem.id}/rollback`, { version: 1 })
    expect(rolled.statusCode).toBe(200)
    expect(rolled.json<BotMemoryDetailDto>()).toMatchObject({
      version: 3,
      body: '优先使用早返回，不写冗余注释。',
    })

    // Delete archives it and drops memoryCount to 0
    const del = await owner.req('DELETE', `/api/bots/${bot.id}/memories/${mem.id}`)
    expect(del.statusCode).toBe(204)
    const botsAfter = await owner.req('GET', '/api/bots')
    expect(botsAfter.json<BotDto[]>().find((b) => b.id === bot.id)?.memoryCount).toBe(0)
  })
})

describe('Bot-scoped MCP, market installs, capabilities & scheduler merge', () => {
  it('enforces owner-only MCP writes, masks secrets for non-owners, authorizes bot skill downloads, and merges into RunStart', async () => {
    const owner = await actor({ name: '王磊' })
    const teammate = await actor({ name: '李明' })
    await saveSysParams(t.ctx, { pluginsEnabled: true }, owner.user.id)
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    await t.db.update(machines).set({ daemonVersion: '1.0.0' }).where(eq(machines.id, machine.id))
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id })

    // 1. Bot-scoped MCP: owner-only write, non-owner gets masked config
    const mcpPayload = {
      enabled: true,
      config: {
        transport: 'http' as const,
        name: 'bot-docs',
        url: 'https://docs.example.com/mcp',
        headers: { Authorization: 'Bearer super-secret-token-1234' },
      },
    }
    expect((await teammate.req('POST', `/api/bots/${bot.id}/mcp`, mcpPayload)).statusCode).toBe(403)
    const mcpCreate = await owner.req('POST', `/api/bots/${bot.id}/mcp`, mcpPayload)
    expect(mcpCreate.statusCode, mcpCreate.body).toBe(201)
    const mcpDto = mcpCreate.json<McpServerDto>()

    const ownerMcp = (await owner.req('GET', `/api/bots/${bot.id}/mcp`)).json<McpServerDto[]>()
    expect(ownerMcp[0]?.config.transport === 'http' && ownerMcp[0].config.url).toBe(
      'https://docs.example.com/mcp',
    )
    const peerMcp = (await teammate.req('GET', `/api/bots/${bot.id}/mcp`)).json<McpServerDto[]>()
    expect(peerMcp[0]?.config.transport === 'http' && peerMcp[0].config.url).toBe('')

    // PUT update works
    const mcpPut = await owner.req('PUT', `/api/bots/${bot.id}/mcp/${mcpDto.id}`, {
      enabled: true,
      config: {
        transport: 'http',
        name: 'bot-docs',
        url: 'https://docs2.example.com/mcp',
        headers: {},
      },
    })
    expect(mcpPut.statusCode).toBe(200)

    // 2. Seed a skill listing & a plugin listing, install both on the bot (while bot is in 0 groups!)
    const [skillListing] = await t.db
      .insert(plugins)
      .values({ scope: 'platform', name: 'bot-skill', type: 'skill', status: 'listed' })
      .returning()
    const [skillVer] = await t.db
      .insert(pluginVersions)
      .values({
        pluginId: skillListing!.id,
        revision: 1,
        files: [
          {
            path: 'SKILL.md',
            encoding: 'utf8',
            content: '---\nname: bot-skill\ndescription: Bot skill\n---\n',
          },
        ],
        manifest: { name: 'bot-skill', description: 'Bot skill' } as never,
        digest: 'sha256:skill1',
        size: 64,
        reviewStatus: 'approved',
      })
      .returning()
    await t.db
      .update(plugins)
      .set({ versionId: skillVer!.id, listedVersionId: skillVer!.id })
      .where(eq(plugins.id, skillListing!.id))

    const [pluginListing] = await t.db
      .insert(plugins)
      .values({ scope: 'platform', name: 'bot-helper', type: 'plugin', status: 'listed' })
      .returning()
    const [pluginVer] = await t.db
      .insert(pluginVersions)
      .values({
        pluginId: pluginListing!.id,
        revision: 1,
        files: [{ path: 'gonggong-plugin.json', encoding: 'utf8', content: '{}' }],
        manifest: {
          schemaVersion: 1,
          name: 'bot-helper',
          version: '1.0.0',
          title: 'Bot Helper',
          description: 'Built-in bot plugin',
          category: 'tool',
          entry: 'helper',
          minDaemon: '0.0.1',
          agents: ['claude'],
          permissions: [],
          secrets: [],
          contributes: { skills: [], commands: [], mcp: [] },
        } as never,
        digest: 'sha256:plugin1',
        size: 128,
        reviewStatus: 'approved',
      })
      .returning()
    await t.db
      .update(plugins)
      .set({ versionId: pluginVer!.id, listedVersionId: pluginVer!.id })
      .where(eq(plugins.id, pluginListing!.id))

    // Non-owner cannot install on bot
    expect(
      (await teammate.req('PUT', `/api/bots/${bot.id}/installs/${skillListing!.id}`, { enabled: true }))
        .statusCode,
    ).toBe(403)
    expect(
      (await owner.req('PUT', `/api/bots/${bot.id}/installs/${skillListing!.id}`, { enabled: true }))
        .statusCode,
    ).toBe(200)
    expect(
      (await owner.req('PUT', `/api/bots/${bot.id}/installs/${pluginListing!.id}`, { enabled: true }))
        .statusCode,
    ).toBe(200)

    // hostedListingFiles authorizes bot's machine for scope='bot' skill
    const files = await hostedListingFiles(t.db, machine.id, skillVer!.id)
    expect(files.some((f) => f.path === 'SKILL.md')).toBe(true)

    // BotDto reflects counts (mcpCount=1, skillCount=1, connectorCount=1)
    const botDto = (await owner.req('GET', '/api/bots')).json<BotDto[]>().find((b) => b.id === bot.id)
    expect(botDto).toMatchObject({ mcpCount: 1, skillCount: 1, connectorCount: 1 })

    // Attach daemon online & check GET /api/bots/:id/capabilities with 0 groups
    const dispatched: RunStart[] = []
    t.ctx.hub.register(
      machine.id,
      {
        send(msg) {
          if (msg.t === 'run.start') dispatched.push(msg)
        },
        close() {},
      },
      ['claude', 'plugins'],
    )
    const capRes = await owner.req('GET', `/api/bots/${bot.id}/capabilities`)
    expect(capRes.statusCode, capRes.body).toBe(200)
    const caps = capRes.json<BotCapabilitiesDto>()
    expect(caps.groups).toHaveLength(0)
    expect(caps.ready.map((c) => `${c.source}:${c.name}`).sort()).toEqual(['bot:bot-helper', 'bot:bot-skill'])

    // 3. Add a bot memory + join a group + schedule a run -> RunStart includes all bot-level capabilities
    await owner.req('POST', `/api/bots/${bot.id}/memories`, {
      title: '长期约定',
      body: '所有回复使用简洁列表。',
      pinned: true,
    })
    const group = await t.seed.group({
      createdBy: owner.user.id,
      memberIds: [owner.user.id],
      botIds: [bot.id],
    })
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/tmp/ws' })
      .where(eq(groupBots.groupId, group.id))
    const [msg] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: '你好' })
      .returning()
    await t.db.insert(runs).values({
      groupId: group.id,
      botId: bot.id,
      triggerMessageId: msg!.id,
      originUserId: owner.user.id,
      status: 'queued',
    })

    await schedule(t.ctx, bot.id)
    expect(dispatched).toHaveLength(1)
    const start = dispatched[0]!
    expect(start.mcpServers.map((m) => m.name)).toContain('bot-docs')
    expect(start.skills.map((s) => s.name)).toContain('bot-skill')
    expect(start.plugins.map((p) => p.name)).toContain('bot-helper')
    expect(start.prompt.context.some((c) => c.body.includes('所有回复使用简洁列表'))).toBe(true)
  })
})
