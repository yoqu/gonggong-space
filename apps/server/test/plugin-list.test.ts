import type { MyListingDto, PluginListDto, PublishRes } from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupBots, installs, teamMembers } from '../src/db/schema.js'
import { saveSysParams } from '../src/modules/admin/params.js'
import { enabledSkills } from '../src/modules/skills/service.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const md = (name: string) => `---\nname: ${name}\ndescription: ${name} helper\n---\nDo it.\n`
const skill = (name: string) => [{ path: 'SKILL.md', content: md(name), encoding: 'utf8' }]
const plugin = (
  name: string,
  extra: Record<string, unknown> = {},
  files: { path: string; content: string; encoding: string }[] = [],
) => [
  ...files,
  {
    path: 'gonggong-plugin.json',
    content: JSON.stringify({
      name,
      version: '1.0.0',
      title: `插件 ${name}`,
      description: `${name} 描述`,
      category: 'tool',
      agents: ['claude'],
      minDaemon: '0.5.0',
      entry: name,
      ...extra,
    }),
    encoding: 'utf8',
  },
  { path: `skills/${name}/SKILL.md`, content: md(name), encoding: 'utf8' },
]

/** Team A: bob (team admin), mia (member); eve admin of group A, mia a member of it; root a sysadmin. */
async function world() {
  const bob = await t.seed.user({ name: '鲍勃' })
  const eve = await t.seed.user({ name: '伊芙' })
  const mia = await t.seed.user({ name: '米娅' })
  const root = await t.seed.user({ name: '根', role: 'sysadmin', teamId: null })
  await t.db.update(teamMembers).set({ role: 'admin' }).where(eq(teamMembers.userId, bob.id))
  const group = await t.seed.group({ createdBy: eve.id, name: 'A 群', memberIds: [mia.id] })
  const as = async (u: { id: string }) => client(t, await t.seed.cookie(u.id))
  await saveSysParams(t.ctx, { pluginsEnabled: true }, root.id)
  return {
    bob,
    eve,
    mia,
    root,
    team: group.teamId,
    group,
    api: { bob: await as(bob), eve: await as(eve), mia: await as(mia), root: await as(root) },
  }
}
type World = Awaited<ReturnType<typeof world>>

const teamList = async (w: World, as = w.api.bob) =>
  (await as.get<PluginListDto>(`/api/teams/${w.team}/plugin-list`)).body
const groupList = async (w: World, as = w.api.eve) =>
  (await as.get<PluginListDto>(`/api/groups/${w.group.id}/plugin-list`)).body
const row = (l: PluginListDto, name: string) => l.items.find((i) => i.name === name)
const keyOf = (l: PluginListDto, name: string) => encodeURIComponent(row(l, name)!.key)

describe('team plugin list', () => {
  it('turns a team admin upload on for every group, skill or plugin, and the switch takes it back', async () => {
    const w = await world()
    expect((await w.api.bob.post(`/api/teams/${w.team}/plugin-list`, { files: skill('lint') })).status).toBe(
      200,
    )
    expect((await w.api.bob.post(`/api/teams/${w.team}/plugin-list`, { files: plugin('tidy') })).status).toBe(
      200,
    )

    const team = await teamList(w)
    expect(row(team, 'lint')).toMatchObject({ kind: 'skill', source: 'own', enabled: true, canToggle: true })
    expect(row(team, 'tidy')).toMatchObject({ kind: 'plugin', source: 'own', enabled: true })
    expect(row(team, 'tidy')!.actions).toEqual(['detail', 'delete'])
    expect(Object.keys(await skillsIn(w))).toContain('lint')
    expect(row(await groupList(w), 'tidy')).toMatchObject({ enabled: true, source: 'team' })

    await w.api.bob.put(`/api/teams/${w.team}/plugin-list/${keyOf(team, 'tidy')}`, { enabled: false })
    await w.api.bob.put(`/api/teams/${w.team}/plugin-list/${keyOf(team, 'lint')}`, { enabled: false })
    expect(row(await teamList(w), 'tidy')!.enabled).toBe(false)
    expect(Object.keys(await skillsIn(w))).not.toContain('lint')
    // Off at the team: the groups no longer list it.
    expect(row(await groupList(w), 'tidy')).toBeUndefined()
    expect(row(await groupList(w), 'lint')).toBeUndefined()
  })

  it("lists the team's approved listings off until an admin turns them on; pending ones only counted", async () => {
    const w = await world()
    const ann = await t.seed.user({ name: '安' })
    const annApi = client(t, await t.seed.cookie(ann.id))
    const publish = async (name: string) =>
      (
        await annApi.post<PublishRes>('/api/market', {
          teamId: w.team,
          visibility: 'team',
          files: skill(name),
        })
      ).body.listing
    const submit = (l: MyListingDto) =>
      annApi.post(`/api/market/${l.id}/versions/${l.latest.id}/submit`, { changelog: '首版' })
    const wiki = await publish('wiki')
    await submit(wiki)
    await w.api.bob.post(`/api/market/${wiki.id}/versions/${wiki.latest.id}/review`, { approve: true })
    await submit(await publish('draft'))

    const team = await teamList(w)
    expect(row(team, 'wiki')).toMatchObject({ source: 'own', enabled: false, actions: ['detail'] })
    expect(row(team, 'draft')).toBeUndefined()
    expect(team.reviews).toBe(1)
    expect((await teamList(w, w.api.mia)).reviews).toBe(0)

    await w.api.bob.put(`/api/teams/${w.team}/plugin-list/${keyOf(team, 'wiki')}`, { enabled: true })
    expect(row(await groupList(w), 'wiki')).toMatchObject({ enabled: true, source: 'team' })
    expect(Object.keys(await skillsIn(w))).toContain('wiki')
  })

  it('pins a code-running plugin to the version turned on', async () => {
    const w = await world()
    await saveSysParams(t.ctx, { pluginCodeEnabled: true }, w.root.id)
    const up = await w.api.bob.post(`/api/teams/${w.team}/plugin-list`, {
      files: plugin(
        'runner',
        {
          permissions: ['exec'],
          contributes: {
            mcp: [
              { transport: 'stdio', name: 'run', command: ['{node}', '{pkg}/contrib/mcp/run.js'], env: {} },
            ],
          },
        },
        [{ path: 'contrib/mcp/run.js', content: 'console.log(1)', encoding: 'utf8' }],
      ),
    })
    expect(up.status).toBe(200)
    const [pin] = await t.db
      .select({ pin: installs.pinVersionId })
      .from(installs)
      .where(and(eq(installs.scope, 'team'), eq(installs.scopeId, w.team)))
    expect(pin?.pin).toBeTruthy()
  })

  it('keeps members to reading', async () => {
    const w = await world()
    await w.api.bob.post(`/api/teams/${w.team}/plugin-list`, { files: skill('lint') })
    const team = await teamList(w, w.api.mia)
    expect(row(team, 'lint')).toMatchObject({ canToggle: false, actions: ['detail'] })
    const put = await w.api.mia.put(`/api/teams/${w.team}/plugin-list/${keyOf(team, 'lint')}`, {
      enabled: false,
    })
    expect(put.status).toBe(403)
  })
})

const skillsIn = async (w: World) =>
  Object.fromEntries((await enabledSkills(t.db, w.group.id)).map((s) => [s.name, s.versionId]))

describe('group plugin list', () => {
  it('merges plugins, imports, inherited and local skills into one row per name', async () => {
    const w = await world()
    await w.api.bob.post(`/api/teams/${w.team}/skills`, { enabled: true, files: skill('team-skill') })
    await w.api.eve.post(`/api/groups/${w.group.id}/skills`, { enabled: true, files: skill('own-skill') })
    await w.api.eve.post(`/api/groups/${w.group.id}/plugin-list`, { files: skill('uploaded') })
    await w.api.eve.post(`/api/groups/${w.group.id}/plugin-list`, { files: plugin('tool') })

    const list = await groupList(w)
    expect(Object.fromEntries(list.items.map((i) => [i.name, [i.source, i.enabled]]))).toEqual({
      'team-skill': ['team', true],
      'own-skill': ['own', true],
      uploaded: ['own', true],
      tool: ['own', true],
    })
    expect(row(list, 'own-skill')!.actions).toEqual(['edit', 'history', 'delete'])

    await w.api.eve.put(`/api/groups/${w.group.id}/plugin-list/${keyOf(list, 'team-skill')}`, {
      enabled: false,
    })
    expect(row(await groupList(w), 'team-skill')!.enabled).toBe(false)
    expect(Object.keys(await skillsIn(w))).not.toContain('team-skill')

    const del = await w.api.eve.del(`/api/groups/${w.group.id}/plugin-list/${keyOf(list, 'tool')}`)
    expect(del.status).toBe(200)
    expect(row(await groupList(w), 'tool')).toBeUndefined()

    const asMember = await groupList(w, w.api.mia)
    expect(asMember.items.every((i) => !i.canToggle)).toBe(true)
  })

  it('names only the bots that cannot use a plugin at all, not offline ones', async () => {
    const w = await world()
    await w.api.eve.post(`/api/groups/${w.group.id}/plugin-list`, { files: plugin('tool') })
    for (const [name, agentKind] of [
      ['克劳德', 'claude'],
      ['寇得斯', 'codex'],
    ] as const) {
      const { machine } = await t.seed.machine(w.eve.id)
      const bot = await t.seed.bot({ ownerId: w.eve.id, machineId: machine.id, name, agentKind })
      await t.db.insert(groupBots).values({ groupId: w.group.id, botId: bot.id })
    }
    expect(row(await groupList(w), 'tool')!.unsupported).toEqual([
      expect.objectContaining({ name: '寇得斯', reason: 'agent' }),
    ])
  })

  it('still lists skills while plugins are switched off', async () => {
    const w = await world()
    await w.api.eve.post(`/api/groups/${w.group.id}/plugin-list`, { files: plugin('tool') })
    await w.api.eve.post(`/api/groups/${w.group.id}/skills`, { enabled: true, files: skill('own-skill') })
    await saveSysParams(t.ctx, { pluginsEnabled: false }, w.root.id)
    expect((await groupList(w)).items.map((i) => i.name)).toEqual(['own-skill'])
  })
})
