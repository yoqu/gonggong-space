import type { BotDto, GroupBotStateDto, GroupDto, RunDto, Tier, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { useTeamSections } from '../src/features/groups/sections'
import { mockCrop, uploadAvatar } from './crop'
import { apiError, mockApi } from './mockApi'

const me: UserDto = {
  id: 'u1',
  account: 'wanglei',
  name: '王磊',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const group = (o: Partial<GroupDto> = {}): GroupDto => ({
  id: 'g1',
  teamId: 't1',
  name: '支付服务重构',
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: { url: 'git@git.corp:pay/pay-server.git', branch: 'main' },
  members: [
    { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
    { userId: 'u2', name: '李建国', avatar: null, isAdmin: false },
  ],
  botIds: ['b1', 'b2'],
  unread: 0,
  lastSeq: 1,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
  ...o,
})

const bot = (o: Partial<BotDto>): BotDto => ({
  id: 'b1',
  teamId: 't1',
  name: '小王的 Claude',
  ownerId: 'u1',
  ownerName: '王磊',
  agentKind: 'claude',
  avatar: 'role-no',
  followAgent: false,
  avatarUrl: null,
  machineId: 'mc1',
  machineName: 'wanglei-mbp',
  binding: 'bound',
  presence: 'online',
  systemPrompt: '',
  tier: 'workspace',
  triggerScope: 'all',
  access: { trusted: 'ask', others: 'auto' },
  triggerList: [],
  concurrency: 2,
  createdBy: 'u1',
  agentVersion: null,
  agentMinVersion: null,
  groupCount: 1,
  defaultWorkspace: null,
  gitName: null,
  gitEmail: null,
  gitDefaultEmail: 'b1@bots.gonggong.local',
  sharedWith: [],
  agentSettings: {},
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  model: null,
  effort: null,
  catalog: null,
  ...o,
})
const bots = [
  bot({}),
  bot({ id: 'b2', name: '老李的 Codex', ownerId: 'u2', ownerName: '李建国', agentKind: 'codex' }),
  bot({ id: 'b3', name: '小周的 Codex', ownerId: 'u4', ownerName: '周婷', agentKind: 'codex' }),
]
const users = [
  { id: 'u1', name: '王磊', account: 'wanglei' },
  { id: 'u2', name: '李建国', account: 'lijg' },
  { id: 'u3', name: '赵敏', account: 'zhaomin', avatar: '/avatars/u3.png' },
  { id: 'u4', name: '周芳', account: 'zhoufang' },
]
const params = { approvalTimeoutMin: 30, chainMaxHops: 3, offlineWaitMin: 30 }

const at = '2026-09-23T02:21:00.000Z'
const run = (o: Partial<RunDto>): RunDto => ({
  id: 'r1',
  groupId: 'g1',
  botId: 'b1',
  triggerMessageId: 'm1',
  triggerUserId: 'u1',
  hop: 1,
  status: 'completed',
  step: '已回复',
  filesChanged: 1,
  usage: null,
  newSessionReason: null,
  queuedAt: at,
  startedAt: at,
  endedAt: at,
  lastActivityAt: at,
  parentRunId: null,
  hopMax: 3,
  offlineWaitMin: 30,
  originUserId: 'u1',
  approvals: [],
  questions: [],
  interrupt: null,
  stoppedBy: null,
  delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
  model: null,
  effort: null,
  ...o,
})
const message = {
  id: 'm1',
  seq: 1,
  groupId: 'g1',
  kind: 'user',
  authorId: 'u1',
  authorName: '王磊',
  body: '@小王的 Claude 干活',
  mentions: ['b1'],
  runId: null,
  createdAt: at,
  attachments: [],
  quote: null,
}

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  close() {}
}

const routes = (groups: GroupDto[], extra: Record<string, unknown> = {}) => ({
  'GET /groups': groups,
  'GET /users': users,
  'GET /bots': bots,
  'GET /machines': [],
  'GET /notifications/unread': { n: 0 },
  'GET /groups/g1/timeline?limit=50': { messages: [], runs: [] },
  'GET /groups/g1/bot-states': [],
  'GET /groups/g1/params': params,
  'POST /groups/g1/read': groups[0],
  ...extra,
})

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

async function openDrawer() {
  const main = screen.getByRole('main')
  fireEvent.click(await within(main).findByRole('button', { name: '群设置' }))
  return screen.findByRole('complementary', { name: '群设置' })
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  vi.stubGlobal('WebSocket', FakeSocket)
  useSession.setState({ user: me, status: 'ready', tenancy: null })
  useWorkspace.setState({ groups: [], bots: [], machines: [], activeGroupId: null })
})
afterEach(() => vi.unstubAllGlobals())

describe('group settings inspector', () => {
  it('shows an admin the group card, members, bots, switches and management rows', async () => {
    mockApi(routes([group()]))
    renderAt('/g/g1')
    const d = await openDrawer()
    expect(within(d).getByText('git@git.corp:pay/pay-server.git · main')).toBeTruthy()
    expect(within(within(d).getByRole('region', { name: '群成员' })).getByText('2')).toBeTruthy()
    expect(within(d).getByRole('button', { name: /^Bot.*2 个$/ })).toBeTruthy()
    expect(within(d).getByRole('button', { name: '通知' }).textContent).toContain('仅@')
    expect(within(d).getByText('只对我生效，审批与提问卡片始终展开')).toBeTruthy()
    expect(within(d).getByText('你是群管理员')).toBeTruthy()
    expect(await within(d).findByRole('button', { name: /群级参数\s*审批 30 分 · 接力 3 跳/ })).toBeTruthy()
    expect(within(d).getByRole('button', { name: '退出群' })).toBeTruthy()
    expect(within(d).getByRole('button', { name: '解散群' })).toBeTruthy()
  })

  it('shows the group avatar as a member mosaic in the list, header and inspector', async () => {
    mockApi(routes([group()]))
    renderAt('/g/g1')
    const d = await openDrawer()
    // People show a character; bots (b1, b2) show their SVG art.
    const tiles = (el: Element) =>
      [...el.querySelectorAll('.ui-avatar__tile')].map(
        (t) => t.textContent || t.querySelector('image')?.tagName,
      )
    const want = ['磊', '国', 'image', 'image']
    expect(tiles(screen.getByTestId('group-item-g1'))).toEqual(want)
    expect(tiles(screen.getByRole('main').querySelector('.pn-chathead') as Element)).toEqual(want)
    expect(tiles(d.querySelector('.pn-info__id') as Element)).toEqual(want)
  })

  it('opens the settings read-only for plain members, hides 飞书 and dissolving', async () => {
    const plain = group({
      members: [
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
      ],
    })
    mockApi(routes([plain], { 'GET /groups/g1/secrets': [], 'GET /me/secrets': [] }))
    renderAt('/g/g1')
    const d = await openDrawer()
    expect(within(d).getByText('仅群管理员 · 李建国')).toBeTruthy()
    for (const name of [
      /基本信息/,
      /^成员\s*所有成员可拉人/,
      /仓库与同步/,
      /群级参数/,
      /^插件与能力/,
      /^凭据与授权/,
    ])
      expect(within(d).getByRole('button', { name }).hasAttribute('disabled')).toBe(false)
    expect(within(d).queryByRole('button', { name: /^飞书/ })).toBeNull()
    expect(within(d).queryByRole('button', { name: '解散群' })).toBeNull()

    fireEvent.click(within(d).getByRole('button', { name: /基本信息/ }))
    const dlg = await screen.findByRole('dialog', { name: '基本信息 · 支付服务重构' })
    expect(within(dlg).getByText('仅群管理员可修改')).toBeTruthy()
    expect((within(dlg).getByLabelText('群名称') as HTMLInputElement).readOnly).toBe(true)
    expect(within(dlg).queryByRole('button', { name: '保存' })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: /飞书/ })).toBeNull()

    fireEvent.click(within(dlg).getByRole('button', { name: '群级参数' }))
    expect(((await within(dlg).findByLabelText('接力链长上限（跳）')) as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(within(dlg).queryByRole('button', { name: '保存' })).toBeNull()

    fireEvent.click(within(dlg).getByRole('button', { name: '成员' }))
    expect((within(dlg).getByRole('switch', { name: '仅群管理员可拉人' }) as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(within(dlg).queryByRole('button', { name: '移出' })).toBeNull()

    fireEvent.click(within(dlg).getByRole('button', { name: '仓库与同步' }))
    expect((within(dlg).getByRole('switch', { name: '禁止直推基准分支' }) as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(within(dlg).queryByRole('button', { name: '更换…' })).toBeNull()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Bot' }))
    expect(within(dlg).getByRole('button', { name: '拉入 Bot' })).toBeTruthy()
  })

  it('lets a plain member fill their own value of a group secret from the settings dialog', async () => {
    const secret = {
      id: 's1',
      scope: 'group',
      teamId: 't1',
      groupId: 'g1',
      name: 'JIRA_TOKEN',
      description: '',
      mode: 'personal',
      botIds: null,
      enabled: true,
      expiresAt: null,
      value: null,
      personalFilled: [],
      updatedAt: at,
    }
    mockApi(
      routes(
        [
          group({
            members: [
              { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
              { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
            ],
          }),
        ],
        {
          'GET /groups/g1/secrets': [secret],
          'GET /me/secrets': [{ secret, where: '支付服务重构', mine: null }],
        },
      ),
    )
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /^凭据与授权/ }))
    const dlg = await screen.findByRole('dialog', { name: '凭据与授权 · 支付服务重构' })
    fireEvent.click(within(dlg).getByRole('button', { name: /高级：底层环境变量明细/ }))
    expect(await within(dlg).findByRole('button', { name: '填写我的值…' })).toBeTruthy()
    expect(within(dlg).queryByRole('button', { name: '新建密钥…' })).toBeNull()
  })

  it('shows plain members the MCP and Skill lists read-only inside 开发者高级配置', async () => {
    const http = (name: string) => ({ transport: 'http', name, url: '', headers: {} })
    mockApi(
      routes(
        [
          group({
            members: [
              { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
              { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
            ],
          }),
        ],
        {
          'GET /groups/g1/mcp': [{ id: 'm1', enabled: false, config: http('jira'), updatedAt: at }],
          'GET /groups/g1/inherited-mcp': [
            {
              id: 'm2',
              enabled: true,
              config: http('wiki'),
              updatedAt: at,
              scope: 'team',
              enabledInGroup: true,
            },
          ],
          'GET /groups/g1/skills': [],
          'GET /groups/g1/installs': [],
          'GET /groups/g1/inherited-skills': [
            { name: 'review', description: '代码评审', scope: 'platform', version: 2, enabledInGroup: false },
          ],
        },
      ),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^插件与能力/ }))
    const dlg = await screen.findByRole('dialog', { name: '插件与能力 · 支付服务重构' })
    fireEvent.click(within(dlg).getByRole('button', { name: /开发者高级配置（只读）/ }))
    expect(await within(dlg).findByText('jira')).toBeTruthy()
    expect(within(dlg).getAllByText('仅群管理员可修改').length).toBeGreaterThan(0)
    const row = (name: string) =>
      within(dlg).getAllByText(name).at(-1)!.closest('.ui-group__row') as HTMLElement
    expect(within(row('jira')).getByText('本群')).toBeTruthy()
    expect(within(row('jira')).getByText('已关闭')).toBeTruthy()
    expect(within(row('wiki')).getByText('团队')).toBeTruthy()
    expect(within(row('wiki')).getByText('已开启')).toBeTruthy()
    expect(within(dlg).queryByRole('switch', { name: /jira|wiki/ })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: /添加 MCP/ })).toBeNull()

    expect((await within(dlg).findAllByText('review')).length).toBeGreaterThan(0)
    expect(within(row('review')).getByText('平台')).toBeTruthy()
    expect(within(row('review')).getByText('已关闭')).toBeTruthy()
    expect(within(dlg).queryByRole('switch', { name: /review/ })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '从已有条目引入…' })).toBeNull()
  })

  it('lets plain members invite people and pull in their own bots, unless only admins may invite', async () => {
    const plain = {
      members: [
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
      ],
      botIds: ['b2'],
    }
    mockApi(routes([group(plain)], { 'GET /bots': bots }))
    renderAt('/g/g1')
    const d = await openDrawer()
    expect(within(d).queryByRole('switch', { name: '仅群管理员可拉人' })).toBeNull()
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    expect(within(d).getByRole('button', { name: '添加成员' })).toBeTruthy()
    fireEvent.click(within(d).getByRole('button', { name: '返回' }))
    fireEvent.click(within(d).getByRole('button', { name: /^Bot(?! 与工作区)/ }))
    fireEvent.click(within(d).getByRole('button', { name: '拉入 Bot' }))
    const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
    expect(
      within(pick)
        .getAllByRole('menuitemcheckbox')
        .map((b) => b.textContent),
    ).toEqual([expect.stringContaining('小王的 Claude')])
    expect(within(d).queryByRole('button', { name: '移出' })).toBeNull()
  })

  it('hides inviting from plain members when only admins may invite; an admin flips it', async () => {
    const plain = group({
      adminOnlyInvite: true,
      members: [
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
      ],
    })
    mockApi(routes([plain]))
    const view = renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    expect(within(d).queryByRole('button', { name: '添加成员' })).toBeNull()
    view.unmount()

    const calls = mockApi(
      routes([group()], { 'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>) }),
    )
    renderAt('/g/g1')
    const admin = await openDrawer()
    expect(within(admin).queryByRole('switch', { name: '仅群管理员可拉人' })).toBeNull()
    fireEvent.click(within(admin).getByRole('button', { name: /^成员\s*所有成员可拉人/ }))
    const dlg = await screen.findByRole('dialog', { name: '成员 · 支付服务重构' })
    expect(within(dlg).getByTestId('member-u2')).toBeTruthy()
    expect(within(dlg).queryByRole('button', { name: '拉入 Bot' })).toBeNull()
    fireEvent.click(within(dlg).getByRole('switch', { name: '仅群管理员可拉人' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ adminOnlyInvite: true }),
    )
    fireEvent.click(within(dlg).getByRole('switch', { name: '公开频道' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({ visibility: 'public' }),
    )
  })

  it('files the group under a team section and decides its join requests', async () => {
    useTeamSections.setState({
      sections: [{ id: 'ts1', name: '支付线', parentId: null }],
      canManage: false,
      directory: [],
    })
    let pending = [
      { id: 'r1', groupId: 'g1', userId: 'u5', userName: '赵敏', note: '跟进退款', createdAt: '' },
    ]
    const calls = mockApi(
      routes([group({ teamSectionId: 'ts1' })], {
        'GET /team-sections': { sections: [{ id: 'ts1', name: '支付线', parentId: null }], canManage: false },
        'GET /team-directory': [],
        'GET /groups/g1/join-requests': () => pending,
        'POST /join-requests/r1/approve': () => {
          pending = []
          return group({ teamSectionId: 'ts1' })
        },
        'PUT /groups/g1/team-section': (b: unknown) => group(b as Partial<GroupDto>),
      }),
    )
    renderAt('/g/g1')
    const admin = await openDrawer()
    fireEvent.click(within(admin).getByRole('button', { name: /^成员\s*所有成员可拉人/ }))
    const dlg = await screen.findByRole('dialog', { name: '成员 · 支付服务重构' })
    expect(await within(dlg).findByText('入群申请 · 1')).toBeTruthy()
    expect(within(dlg).getByText('跟进退款')).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '同意' }))
    // Only the clicked button spins; the decided row slides out.
    expect(within(dlg).getByRole('button', { name: '同意' }).getAttribute('aria-busy')).toBe('true')
    expect(within(dlg).getByRole('button', { name: '拒绝' }).hasAttribute('aria-busy')).toBe(false)
    expect(await screen.findByText('已同意 赵敏 入群')).toBeTruthy()
    await waitFor(() => expect(within(dlg).queryByText('入群申请 · 1')).toBeNull())
    expect(calls.some((c) => c.path === '/join-requests/r1/approve')).toBe(true)

    fireEvent.click(within(dlg).getByRole('button', { name: '团队分区' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '不归入' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/g1/team-section')?.body).toEqual({ teamSectionId: null }),
    )
  })

  it('edits the notice in the inspector, then shows the notice bar', async () => {
    const calls = mockApi(
      routes([group()], {
        'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '公告' }))
    expect(within(d).queryByLabelText('群名称')).toBeNull()
    fireEvent.change(within(d).getByLabelText(/群公告/), { target: { value: '每个 Bot 独立分支，走 PR' } })
    fireEvent.click(within(d).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ notice: '每个 Bot 独立分支，走 PR' }),
    )
    expect(await screen.findByText('群公告已发布')).toBeTruthy()
    expect((await screen.findByTestId('group-notice')).textContent).toContain('每个 Bot 独立分支，走 PR')
  })

  it('renames the group from 基本信息 in the settings dialog', async () => {
    const calls = mockApi(
      routes([group()], {
        'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>),
      }),
    )
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /基本信息/ }))
    const dlg = await screen.findByRole('dialog', { name: '基本信息 · 支付服务重构' })
    expect(within(dlg).getByRole('button', { name: '保存' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dlg).getByLabelText('群名称'), { target: { value: '设置后' } })
    fireEvent.keyDown(within(dlg).getByLabelText('群名称'), { key: 'Enter' })
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: '设置后' }))
    expect(await within(screen.getByRole('main')).findByRole('heading', { name: '设置后' })).toBeTruthy()
  })

  it('lets an admin switch 回复风格 in 基本信息; a group without one reads as 技术', async () => {
    const calls = mockApi(
      routes([group()], { 'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>) }),
    )
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /基本信息/ }))
    const dlg = await screen.findByRole('dialog', { name: '基本信息 · 支付服务重构' })
    const style = within(dlg).getByRole('radiogroup', { name: '回复风格' })
    expect(within(style).getByRole('radio', { name: '技术' }).getAttribute('aria-checked')).toBe('true')
    expect(within(dlg).getByText(/Bot 按默认方式回复/)).toBeTruthy()
    fireEvent.click(within(style).getByRole('radio', { name: '业务' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ replyStyle: 'business' }),
    )
    expect(await within(dlg).findByText('先写结论、口语化，不贴表名、代码和 SQL，依据放在末尾')).toBeTruthy()
  })

  it('lets an admin put bot replies into threads in both 群设置 drawer and 基本信息 (plan 话题)', async () => {
    const calls = mockApi(
      routes([group()], { 'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>) }),
    )
    renderAt('/g/g1')
    const drawer = await openDrawer()
    const drawerToggle = within(drawer).getByRole('switch', { name: 'Bot 回复进话题' })
    expect(
      drawerToggle.getAttribute('aria-checked') ?? String((drawerToggle as HTMLInputElement).checked),
    ).toBe('false')
    fireEvent.click(drawerToggle)
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ botRepliesInThread: true }),
    )

    fireEvent.click(within(drawer).getByRole('button', { name: /基本信息/ }))
    const dlg = await screen.findByRole('dialog', { name: '基本信息 · 支付服务重构' })
    const toggle = within(dlg).getByRole('switch', { name: 'Bot 回复进话题' })
    expect(toggle.getAttribute('aria-checked') ?? String((toggle as HTMLInputElement).checked)).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({ botRepliesInThread: false }),
    )
  })

  it('allows enabling Bot 回复进话题 in a DM from both 私聊设置 drawer and 基本信息 dialog', async () => {
    const dm: Partial<GroupDto> = {
      kind: 'dm',
      name: '多 Bot 私聊',
      members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
      botIds: ['b1', 'b2'],
    }
    const calls = mockApi(
      routes([group(dm)], {
        'PATCH /groups/g1': (b: unknown) => group({ ...dm, ...(b as Partial<GroupDto>) }),
      }),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '私聊设置' }))
    const drawer = await screen.findByRole('complementary', { name: '私聊设置' })
    const drawerToggle = within(drawer).getByRole('switch', { name: 'Bot 回复进话题' })
    fireEvent.click(drawerToggle)
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ botRepliesInThread: true }),
    )

    fireEvent.click(within(drawer).getByRole('button', { name: /私聊名称/ }))
    const dlg = await screen.findByRole('dialog', { name: /^基本信息/ })
    const modalToggle = within(dlg).getByRole('switch', { name: 'Bot 回复进话题' })
    expect(
      modalToggle.getAttribute('aria-checked') ?? String((modalToggle as HTMLInputElement).checked),
    ).toBe('true')
  })

  it('words the DM drawer header and fold note for one person', async () => {
    mockApi(
      routes([
        group({
          kind: 'dm',
          repo: null,
          members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
          botIds: ['b1'],
        }),
      ]),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '私聊设置' }))
    const drawer = await screen.findByRole('complementary', { name: '私聊设置' })
    expect(within(drawer).getByText('未绑定仓库 · Bot 使用本机目录')).toBeTruthy()
    expect(within(drawer).getByText('审批与提问卡片始终展开')).toBeTruthy()
    expect(within(drawer).queryByText(/各 Bot|只对我生效/)).toBeNull()
  })

  it('offers 凭据与授权 in a DM from the drawer and as a dialog tab', async () => {
    const dm: Partial<GroupDto> = {
      kind: 'dm',
      members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
    }
    mockApi(routes([group(dm)], { 'GET /groups/g1/secrets': [], 'GET /me/secrets': [] }))
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '私聊设置' }))
    const drawer = await screen.findByRole('complementary', { name: '私聊设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /^凭据与授权/ }))
    const dlg = await screen.findByRole('dialog', { name: '凭据与授权 · 支付服务重构' })
    expect(within(dlg).getByRole('button', { name: '凭据与授权' }).getAttribute('aria-current')).toBe('page')
    expect(await within(dlg).findByRole('heading', { name: '插件用到的凭据与账号' })).toBeTruthy()
    expect(within(dlg).queryByText(/本群/)).toBeNull()
  })

  it('names a DM’s settings 私聊设置 everywhere, with the same entries in drawer and dialog', async () => {
    useSession.setState({
      tenancy: {
        teams: [
          {
            id: 't1',
            name: '支付研发组',
            avatar: null,
            role: 'member',
            archivedAt: null,
            createdAt: '',
            unread: 0,
          },
        ],
        singleTeamMode: true,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: true,
      },
    })
    const dm: Partial<GroupDto> = {
      kind: 'dm',
      members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
    }
    mockApi(routes([group(dm)], { 'GET /groups/g1/secrets': [], 'GET /me/secrets': [] }))
    renderAt('/g/g1')
    const main = await screen.findByRole('main')
    const settings = await within(main).findByRole('button', { name: '私聊设置' })
    expect(within(main).queryByRole('button', { name: '群设置' })).toBeNull()
    fireEvent.click(settings)
    const drawer = await screen.findByRole('complementary', { name: '私聊设置' })
    expect(within(drawer).queryByRole('button', { name: /^群级参数/ })).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: /^参数/ }))
    const dlg = await screen.findByRole('dialog', { name: /^参数 · / })
    const tabs = within(dlg)
      .getAllByRole('button')
      .filter((b) => b.classList.contains('gs-settings__tab'))
      .map((b) => b.textContent)
    expect(tabs).toContain('插件与能力')
    expect(within(drawer).getByRole('button', { name: /^插件与能力/ })).toBeTruthy()
  })

  it('uploads a cropped group avatar from 基本信息 and shows it instead of the mosaic', async () => {
    const image = '/api/avatars/0b7e7c1e-0000-4000-8000-000000000000.png'
    const calls = mockApi(routes([group()], { 'PUT /groups/g1/avatar': group({ avatar: image }) }))
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /基本信息/ }))
    const dlg = await screen.findByRole('dialog', { name: '基本信息 · 支付服务重构' })
    mockCrop()
    await uploadAvatar(dlg)
    expect(calls.some((c) => c.method === 'PUT' && c.path === '/groups/g1/avatar')).toBe(true)
    await waitFor(() => expect(within(dlg).getByRole('button', { name: '恢复默认' })).toBeTruthy())
    expect(
      within(dlg).getByRole('img', { name: '支付服务重构' }).querySelector('img')?.getAttribute('src'),
    ).toBe(image)
  })

  it('hides the banner only for an admin too; removing for everyone stays in 群公告 behind a confirmation', async () => {
    const calls = mockApi(
      routes([group({ notice: '走 PR' })], {
        'PUT /groups/g1/prefs': (b: unknown) => group({ notice: '走 PR', ...(b as object) }),
        'GET /groups/g1/notices': [
          { id: 'n2', body: '走 PR', authorName: '王磊', createdAt: at, removedAt: null },
        ],
        'DELETE /groups/g1/notice': group({ notice: '' }),
      }),
    )
    renderAt('/g/g1')
    const bar = await screen.findByTestId('group-notice')
    expect(within(bar).queryByRole('button', { name: '移除' })).toBeNull()
    fireEvent.click(within(bar).getByRole('button', { name: '不再显示此公告' }))
    await waitFor(() => expect(screen.queryByTestId('group-notice')).toBeNull())
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ noticeHidden: true })
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)

    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^群公告/ }))
    const view = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(await within(view).findByRole('button', { name: '在对话顶部显示' }))
    expect(await screen.findByTestId('group-notice')).toBeTruthy()
    fireEvent.click(within(view).getByRole('button', { name: '移除群公告' }))
    const dialog = await screen.findByRole('dialog', { name: '要移除群公告吗？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(screen.queryByTestId('group-notice')).toBeNull())
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/groups/g1/notice')).toBe(true)
  })

  it('lets a member hide the notice for themselves and bring it back from the history', async () => {
    const member = {
      members: [
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
      ],
    }
    const calls = mockApi(
      routes([group({ ...member, notice: '走 PR' })], {
        'PUT /groups/g1/prefs': (b: unknown) => group({ ...member, notice: '走 PR', ...(b as object) }),
        'GET /groups/g1/notices': [
          { id: 'n2', body: '走 PR', authorName: '李建国', createdAt: at, removedAt: null },
          { id: 'n1', body: '旧公告', authorName: '李建国', createdAt: at, removedAt: at },
        ],
      }),
    )
    renderAt('/g/g1')
    const bar = await screen.findByTestId('group-notice')
    fireEvent.click(within(bar).getByRole('button', { name: '不再显示此公告' }))
    await waitFor(() => expect(screen.queryByTestId('group-notice')).toBeNull())
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ noticeHidden: true })

    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^群公告/ }))
    const view = await screen.findByRole('complementary', { name: '群设置' })
    expect(await within(view).findByText('旧公告')).toBeTruthy()
    fireEvent.click(within(view).getByRole('button', { name: '在对话顶部显示' }))
    expect(await screen.findByTestId('group-notice')).toBeTruthy()
    expect(calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({ noticeHidden: false })
  })

  it('toggles personal prefs; pinned groups sort first and badges of groups with 通知 off turn grey', async () => {
    const other = group({ id: 'g0', name: '官网改版', unread: 2 })
    const calls = mockApi(
      routes([other, group()], {
        'PUT /groups/g1/prefs': (b: unknown) => group(b as Partial<GroupDto>),
        'PUT /groups/g0/prefs': (b: unknown) => ({ ...other, ...(b as object) }),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('switch', { name: '星标' }))
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    await waitFor(() =>
      expect(within(screen.getByRole('group', { name: '星标' })).getByTestId('group-item-g1')).toBeTruthy(),
    )
    const items = within(nav).getAllByTestId(/^group-item-/)
    expect(items.map((i) => i.dataset.testid)).toEqual(['group-item-g1', 'group-item-g0'])
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ pinned: true })

    fireEvent.click(within(d).getByRole('button', { name: '通知' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '全部' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({ notifyLevel: 'all' }),
    )

    useWorkspace
      .getState()
      .applyEvent({ t: 'group.updated', group: { ...other, mentionCount: 2, notifyLevel: 'off' } })
    const badge = await within(screen.getByTestId('group-item-g0')).findByText('2')
    expect(badge.closest('.ui-badge')?.className).toContain('ui-badge--muted')
  })

  it('asks before dissolving, then drops the group', async () => {
    const calls = mockApi(routes([group()], { 'POST /groups/g1/dissolve': { ok: true } }))
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '解散群' }))
    const dlg = await screen.findByRole('alertdialog', { name: '解散群「支付服务重构」？' })
    expect(within(dlg).getByText(/解散后群归档，消息与审计记录保留/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '解散群' }))
    await waitFor(() => expect(screen.queryByTestId('group-item-g1')).toBeNull())
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/dissolve')).toBe(true)
  })

  it('lets dissolving be cancelled from the AlertDialog without sending a request', async () => {
    const calls = mockApi(routes([group()], { 'POST /groups/g1/dissolve': { ok: true } }))
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '解散群' }))
    const dlg = await screen.findByRole('alertdialog', { name: '解散群「支付服务重构」？' })
    fireEvent.click(within(dlg).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.some((c) => c.path === '/groups/g1/dissolve')).toBe(false)
  })

  it('calls a DM deletion 删除私聊, offers no leaving', async () => {
    mockApi(
      routes([
        group({
          kind: 'dm',
          name: '小王的 Claude',
          members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
        }),
      ]),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '私聊设置' }))
    const d = await screen.findByRole('complementary', { name: '私聊设置' })
    expect(within(d).queryByRole('region', { name: '群成员' })).toBeNull()
    expect(within(d).queryByRole('button', { name: '退出群' })).toBeNull()
    fireEvent.click(within(d).getByRole('button', { name: '删除私聊' }))
    const dlg = await screen.findByRole('alertdialog', { name: '删除私聊「小王的 Claude」？' })
    expect(within(dlg).getByRole('button', { name: '删除私聊' })).toBeTruthy()
  })

  it('renames a DM without a notice', async () => {
    const dm: Partial<GroupDto> = {
      kind: 'dm',
      members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
    }
    const calls = mockApi(
      routes([group({ ...dm, name: '小王的 Claude' })], {
        'PATCH /groups/g1': (b: unknown) => group({ ...dm, ...(b as Partial<GroupDto>) }),
      }),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '私聊设置' }))
    const d = await screen.findByRole('complementary', { name: '私聊设置' })
    fireEvent.click(within(d).getByRole('button', { name: /私聊名称/ }))
    const dlg = await screen.findByRole('dialog', { name: /^基本信息/ })
    expect(within(dlg).queryByLabelText(/群公告/)).toBeNull()
    fireEvent.change(within(dlg).getByLabelText('私聊名称'), { target: { value: '重构登录' } })
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ method: 'PATCH', path: '/groups/g1', body: { name: '重构登录' } }),
      ),
    )
    expect(await within(screen.getByRole('main')).findByRole('heading', { name: '重构登录' })).toBeTruthy()
  })

  it('a member confirms leaving', async () => {
    const calls = mockApi(
      routes(
        [
          group({
            members: [
              { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
              { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
            ],
          }),
        ],
        {
          'POST /groups/g1/leave': { ok: true },
        },
      ),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '退出群' }))
    const dlg = await screen.findByRole('alertdialog', { name: '退出群「支付服务重构」？' })
    expect(within(dlg).getByText(/退出后你的 Bot 会一并移出本群/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '退出群' }))
    await waitFor(() => expect(screen.queryByTestId('group-item-g1')).toBeNull())
    expect(calls.some((c) => c.path === '/groups/g1/leave')).toBe(true)
  })

  it('the only admin is sent to 群成员 to appoint a successor', async () => {
    const calls = mockApi(
      routes([group()], {
        'POST /groups/g1/admins/u2': group({
          members: [
            { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
            { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
          ],
        }),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '退出群' }))
    const dlg = await screen.findByRole('alertdialog', { name: '先指定其他群管理员' })
    expect(within(dlg).getByText('你是唯一的群管理员，退出前先在「群成员」里指定其他群管理员。')).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '前往群成员' }))
    expect(await within(d).findByRole('heading', { name: '群成员 · 2' })).toBeTruthy()
    const li = within(d).getByTestId('member-u2')
    expect(within(li).getByText('带入 老李的 Codex')).toBeTruthy()
    fireEvent.click(within(li).getByRole('button', { name: '设为管理员' }))
    await waitFor(() => expect(within(within(d).getByTestId('member-u2')).getByText('群管理员')).toBeTruthy())
    expect(await screen.findByText('已将 李建国 设为管理员')).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/admins/u2')).toBe(true)
    expect(within(d).queryByTestId('member-u1')?.querySelector('button')).toBeNull()
  })

  it('searches members regardless of case and says when nobody matches', async () => {
    mockApi(
      routes([
        group({
          members: [...group().members, { userId: 'u3', name: 'Alice Wu', avatar: null, isAdmin: false }],
        }),
      ]),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    const search = within(d).getByPlaceholderText('搜索成员')
    fireEvent.change(search, { target: { value: 'alice' } })
    expect(within(d).getByTestId('member-u3')).toBeTruthy()
    expect(within(d).queryByTestId('member-u2')).toBeNull()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(within(d).getByText('没有匹配的成员')).toBeTruthy()
  })

  it('adds members and pulls in bots from the sub-views', async () => {
    const calls = mockApi(
      routes([group()], {
        'POST /groups/g1/members': group(),
        'POST /groups/g1/bots': group(),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    fireEvent.click(within(d).getByRole('button', { name: '添加成员' }))
    const people = await screen.findByRole('dialog', { name: '添加成员' })
    const add = within(people).getByRole('button', { name: '添加' })
    expect(add.hasAttribute('disabled')).toBe(true)
    const zhao = within(people).getByRole('menuitemcheckbox', { name: /赵敏/ })
    expect(zhao.querySelector('img')?.getAttribute('src')).toBe('/avatars/u3.png')
    expect(within(people).getByRole('img', { name: '周芳' })).toBeTruthy()
    fireEvent.click(zhao)
    fireEvent.click(within(people).getByRole('menuitemcheckbox', { name: /周芳/ }))
    expect(within(people).getByRole('menuitemcheckbox', { name: /周芳/ }).getAttribute('aria-checked')).toBe(
      'true',
    )
    fireEvent.click(within(people).getByRole('button', { name: '添加 2 人' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/groups/g1/members').map((c) => c.body)).toEqual([
        { userIds: ['u3', 'u4'] },
      ]),
    )
    expect(await screen.findByText('已添加 2 人')).toBeTruthy()

    fireEvent.click(within(d).getByRole('button', { name: '返回' }))
    fireEvent.click(within(d).getByRole('button', { name: /^Bot(?! 与工作区)/ }))
    fireEvent.click(within(d).getByRole('button', { name: '拉入 Bot' }))
    const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
    expect(
      within(pick)
        .getByRole('menuitemcheckbox', { name: /老李的 Codex/ })
        .getAttribute('aria-checked'),
    ).toBe('true')
    const cand = within(pick).getByRole('menuitemcheckbox', { name: /小周的 Codex/ })
    expect(cand.textContent).toContain('主人将一并加入')
    fireEvent.click(cand)
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/g1/bots')?.body).toEqual({ botId: 'b3' }),
    )
    fireEvent.click(within(pick).getByRole('menuitemcheckbox', { name: /老李的 Codex/ }))
    expect(await screen.findByRole('dialog', { name: '移出 Bot 老李的 Codex' })).toBeTruthy()
  })

  it('lists my bots first by last use, then the others by name, and filters by search', async () => {
    mockApi(
      routes([group({ botIds: [] })], {
        'GET /bots': [
          bot({ id: 'b3', name: '小周的 Codex', ownerId: 'u4', ownerName: '周婷', agentKind: 'codex' }),
          bot({}),
          bot({ id: 'b2', name: '老李的 Codex', ownerId: 'u2', ownerName: '李建国', agentKind: 'codex' }),
          bot({ id: 'b5', name: '阿王的备用', ownerId: 'u1' }),
          bot({ id: 'b4', name: '小王的 Codex', ownerId: 'u1', agentKind: 'codex' }),
        ],
        'GET /bots/recent': [
          { botId: 'b4', lastUsedAt: '2026-11-04T08:00:00.000Z' },
          { botId: 'b1', lastUsedAt: '2026-11-03T08:00:00.000Z' },
        ],
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^Bot(?! 与工作区)/ }))
    fireEvent.click(within(d).getByRole('button', { name: '拉入 Bot' }))
    const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
    const names = (box: HTMLElement) =>
      within(box)
        .getAllByRole('menuitemcheckbox')
        .map((b) => b.querySelector('.pick__name')?.textContent)
    await waitFor(() =>
      expect(names(within(pick).getByRole('group', { name: '我的 Bot' }))).toEqual([
        '小王的 Codex',
        '小王的 Claude',
        '阿王的备用',
      ]),
    )
    expect(names(within(pick).getByRole('group', { name: '其他成员的 Bot' }))).toEqual([
      '老李的 Codex',
      '小周的 Codex',
    ])
    fireEvent.change(within(pick).getByRole('searchbox', { name: '搜索 Bot' }), { target: { value: '周婷' } })
    expect(within(pick).queryByRole('group', { name: '我的 Bot' })).toBeNull()
    expect(names(pick)).toEqual(['小周的 Codex'])
  })

  it('the 添加 tile opens 群成员 with the candidates already listed', async () => {
    mockApi(routes([group()]))
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '添加' }))
    expect(await within(d).findByRole('heading', { name: '群成员 · 2' })).toBeTruthy()
    expect(await screen.findByRole('menuitemcheckbox', { name: /赵敏/ })).toBeTruthy()
    fireEvent.click(within(d).getByRole('button', { name: '返回' }))
    expect(within(d).getByRole('heading', { name: '群设置' })).toBeTruthy()
  })

  it('hides leaving when I am the only member; dissolving stays in the danger zone', async () => {
    mockApi(routes([group({ members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }] })]))
    renderAt('/g/g1')
    const d = await openDrawer()
    expect(within(d).queryByRole('button', { name: '退出群' })).toBeNull()
    const dissolve = within(d).getByRole('button', { name: '解散群' })
    expect(dissolve.closest('.pn-info__group--danger')).toBeTruthy()
  })

  it('confirms removing a member, blocks double submits and reports success', async () => {
    const calls = mockApi(
      routes([group()], {
        'DELETE /groups/g1/members/u2': group({
          members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
        }),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    fireEvent.click(within(within(d).getByTestId('member-u2')).getByRole('button', { name: '移出' }))
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    const confirm = await screen.findByRole('dialog', { name: '移出成员 李建国' })
    expect(confirm.textContent).toContain('其 Bot 会一并移出')
    const ok = within(confirm).getByRole('button', { name: '移出' })
    fireEvent.click(ok)
    fireEvent.click(ok)
    expect(await screen.findByText('已移出 李建国')).toBeTruthy()
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '移出成员 李建国' })).toBeNull())
  })

  it('confirms removing a bot and reports success', async () => {
    const calls = mockApi(routes([group()], { 'DELETE /groups/g1/bots/b2': group({ botIds: ['b1'] }) }))
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^Bot(?! 与工作区)/ }))
    fireEvent.click(within(d).getByRole('button', { name: '老李的 Codex 的更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '移出' }))
    const confirm = await screen.findByRole('dialog', { name: '移出 Bot 老李的 Codex' })
    fireEvent.click(within(confirm).getByRole('button', { name: '移出' }))
    expect(await screen.findByText('已移出 老李的 Codex')).toBeTruthy()
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/groups/g1/bots/b2')
  })

  const wsState = (o: Partial<GroupBotStateDto> = {}): GroupBotStateDto => ({
    botId: 'b1',
    workspace: 'managed',
    state: 'ready',
    path: null,
    git: null,
    error: null,
    reason: null,
    tier: null,
    model: null,
    effort: null,
    context: null,
    extraDirs: ['/Users/wl/sdk'],
    repoPaths: {},
    ...o,
  })
  const withExtra = group({
    extraRepos: [{ id: 'x1', url: 'https://git.corp/pay/pay-web.git', branch: 'develop' }],
  })
  const openBots = async () => {
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^Bot/ }))
    return d
  }
  const openWorkspace = async (d: HTMLElement, id: string, name: string) => {
    fireEvent.click(
      within(await within(d).findByTestId(`bot-${id}`)).getByRole('button', { name: '工作区…' }),
    )
    return screen.findByRole('dialog', { name: `${name} 的工作区` })
  }
  const openMine = async () => openWorkspace(await openBots(), 'b1', '小王的 Claude')

  it("lists each bot's extra repo clones and own directories; its owner adds, removes and points a repo at a local clone", async () => {
    const calls = mockApi(
      routes([withExtra], {
        'GET /groups/g1/bot-states': [wsState(), wsState({ botId: 'b2', extraDirs: [] })],
        'PUT /groups/g1/bots/b1/extra-dirs': undefined,
        'PUT /groups/g1/bots/b1/repos/x1': undefined,
        'GET /machines/mc1/dirs': {
          path: '/Users/wl/docs',
          entries: [],
          git: null,
          unusable: null,
          roots: ['/'],
        },
      }),
    )
    renderAt('/g/g1')
    const d = await openBots()
    const other = await openWorkspace(d, 'b2', '老李的 Codex')
    const theirs = await within(other).findByTestId('rw-ws-b2-x1')
    expect(theirs.textContent).toContain('自动克隆 · develop')
    expect(within(theirs).queryByRole('button')).toBeNull()
    expect(within(other).queryByRole('button', { name: '添加目录…' })).toBeNull()
    expect(other.textContent).toContain('仅 Bot 主人 李建国 可修改')
    fireEvent.click(within(other).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '老李的 Codex 的工作区' })).toBeNull())

    const dlg = await openWorkspace(d, 'b1', '小王的 Claude')
    expect(within(dlg).getByTestId('rw-dir-b1').textContent).toContain('/Users/wl/sdk')

    const pick = async (title: RegExp) => {
      const picker = await screen.findByRole('dialog', { name: title })
      await within(picker).findByDisplayValue('/Users/wl/docs')
      fireEvent.click(within(picker).getByRole('button', { name: '选择此目录' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull())
    }
    fireEvent.click(within(dlg).getByRole('button', { name: '添加目录…' }))
    await pick(/为 小王的 Claude 添加目录/)
    fireEvent.click(within(dlg).getByRole('button', { name: '移除 /Users/wl/sdk' }))
    fireEvent.click(
      within(within(dlg).getByTestId('rw-ws-b1-x1')).getByRole('button', { name: '改用本机目录…' }),
    )
    await pick(/在本机的克隆/)
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map(({ path, body }) => ({ path, body }))).toEqual([
        { path: '/groups/g1/bots/b1/extra-dirs', body: { dirs: ['/Users/wl/sdk', '/Users/wl/docs'] } },
        { path: '/groups/g1/bots/b1/extra-dirs', body: { dirs: [] } },
        { path: '/groups/g1/bots/b1/repos/x1', body: { path: '/Users/wl/docs' } },
      ]),
    )
  })

  it('lists the bots needing attention on top; mine waiting for a workspace offers the picker right there', async () => {
    mockApi(
      routes([group()], {
        'GET /groups/g1/bot-states': [
          wsState({ state: 'confirm', extraDirs: [] }),
          wsState({ botId: 'b2', state: 'failed', reason: 'denied', extraDirs: [] }),
        ],
        'GET /machines/mc1/dirs': { path: '/Users/wl', entries: [], git: null, unusable: null, roots: ['/'] },
      }),
    )
    renderAt('/g/g1')
    const d = await openBots()
    const alert = await within(d).findByRole('alert')
    expect(alert.textContent).toContain('2 个 Bot 需要处理')
    expect(alert.textContent).toContain('小王的 Claude · 待主人确认')
    expect(alert.textContent).toContain('老李的 Codex · 已暂停 · 无权限')
    expect(within(within(d).getByTestId('bot-b2')).queryByRole('button', { name: '选择工作区…' })).toBeNull()
    fireEvent.click(within(within(d).getByTestId('bot-b1')).getByRole('button', { name: '选择工作区…' }))
    expect(await screen.findByRole('dialog', { name: '为 小王的 Claude 选择工作区' })).toBeTruthy()
  })

  it("keeps a bot's directories removable but not browsable while its machine is offline", async () => {
    const calls = mockApi(
      routes([withExtra], {
        'GET /bots': bots.map((b) => (b.id === 'b1' ? { ...b, presence: 'offline' } : b)),
        'GET /groups/g1/bot-states': [wsState({ repoPaths: { x1: '/Users/wl/pay-web' } })],
        'PUT /groups/g1/bots/b1/repos/x1': undefined,
      }),
    )
    renderAt('/g/g1')
    const dlg = await openMine()
    const repo = await within(dlg).findByTestId('rw-ws-b1-x1')
    expect(repo.textContent).toContain('/Users/wl/pay-web')
    expect(within(dlg).getByRole('button', { name: '添加目录…' }).hasAttribute('disabled')).toBe(true)
    expect(within(dlg).getByRole('button', { name: '移除 /Users/wl/sdk' }).hasAttribute('disabled')).toBe(
      false,
    )
    fireEvent.click(within(repo).getByRole('button', { name: '改回自动克隆' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
        path: '/groups/g1/bots/b1/repos/x1',
        body: { path: null },
      }),
    )
  })

  it("shows each workspace's branch, how far it is from upstream and uncommitted changes", async () => {
    const repo = (path: string, o: object) => ({
      path,
      kind: 'extra',
      ahead: 0,
      behind: 0,
      dirty: false,
      ...o,
    })
    const git = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      dirty: false,
      workspace: 'managed',
      repos: [
        repo('/Users/wl/sdk', { branch: 'feat/x', ahead: 1, behind: 2, dirty: true }),
        repo('/Users/wl/.gonggong/workspaces/g1/b1/x1/pay-web', { branch: 'develop' }),
      ],
    } as GroupBotStateDto['git']
    mockApi(routes([withExtra], { 'GET /groups/g1/bot-states': [wsState({ git })] }))
    renderAt('/g/g1')
    const dlg = await openMine()
    const dir = await within(dlg).findByTestId('rw-dir-b1')
    expect(within(dir).getByText('feat/x')).toBeTruthy()
    expect(within(dir).getByRole('img', { name: '领先 1 个提交' })).toBeTruthy()
    expect(within(dir).getByRole('img', { name: '落后 2 个提交' })).toBeTruthy()
    expect(within(dir).getByText('未提交')).toBeTruthy()
    const extra = within(dlg).getByTestId('rw-ws-b1-x1')
    expect(within(extra).getByText('develop', { selector: '.rw-git__branch' })).toBeTruthy()
    expect(within(extra).queryByText('未提交')).toBeNull()
  })

  it('marks other workspaces as not synced in a force-sync group', async () => {
    mockApi(routes([{ ...withExtra, mode: 'force' }], { 'GET /groups/g1/bot-states': [wsState()] }))
    renderAt('/g/g1')
    const dlg = await openMine()
    expect(within(await within(dlg).findByTestId('rw-ws-b1-x1')).getByText('不参与同步')).toBeTruthy()
    expect(within(within(dlg).getByTestId('rw-dir-b1')).getByText('不参与同步')).toBeTruthy()
  })

  it('flips a pref at once and rolls it back when saving fails', async () => {
    mockApi(routes([group()], { 'PUT /groups/g1/prefs': () => apiError(500, 'internal', '保存失败') }))
    renderAt('/g/g1')
    const d = await openDrawer()
    const pin = within(d).getByRole('switch', { name: '星标' }) as HTMLInputElement
    fireEvent.click(pin)
    expect(pin.checked).toBe(true)
    expect(pin.getAttribute('aria-busy')).toBe('true')
    await waitFor(() => expect(pin.getAttribute('aria-busy')).toBeNull())
    expect(pin.checked).toBe(false)
    expect(await screen.findByText('保存失败')).toBeTruthy()
  })

  it('shows failed loads inline with a retry', async () => {
    let fail = true
    mockApi(
      routes([group()], {
        'GET /groups/g1/params': () => (fail ? apiError(500, 'internal', 'boom') : params),
        'GET /users': () => (fail ? apiError(500, 'internal', 'boom') : users),
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    expect(await within(d).findByText('群级参数加载失败')).toBeTruthy()
    fail = false
    fireEvent.click(within(d).getByRole('button', { name: '重试' }))
    expect(await within(d).findByRole('button', { name: /群级参数\s*审批 30 分 · 接力 3 跳/ })).toBeTruthy()

    fail = true
    fireEvent.click(within(d).getByRole('button', { name: '查看全部' }))
    fireEvent.click(within(d).getByRole('button', { name: '添加成员' }))
    const pick = await screen.findByRole('dialog', { name: '添加成员' })
    expect(await within(pick).findByText('成员列表加载失败')).toBeTruthy()
    fail = false
    fireEvent.click(within(pick).getByRole('button', { name: '重试' }))
    expect(await within(pick).findByRole('menuitemcheckbox', { name: /赵敏/ })).toBeTruthy()
  })

  it("lets a bot owner set this group's tier; others only read the effective one", async () => {
    const mine = bot({ id: 'b2', name: '小王的 Codex', agentKind: 'codex' })
    const state = (botId: string, tier: Tier | null) => ({
      botId,
      workspace: 'managed',
      state: 'ready',
      path: null,
      git: null,
      error: null,
      tier,
      extraDirs: [],
      repoPaths: {},
    })
    const calls = mockApi(
      routes([group({ botIds: ['b1', 'b2', 'b3'] })], {
        'GET /bots': [...bots.slice(0, 1), mine, bots[2]],
        'GET /groups/g1/bot-states': [state('b3', 'read-only')],
        'PUT /groups/g1/bots/b2/tier': () => undefined,
      }),
    )
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(within(d).getByRole('button', { name: /^Bot(?! 与工作区)/ }))
    await waitFor(() => expect(within(d).getByTestId('bot-b3').textContent).toContain('审批 只读 · 本群'))
    fireEvent.click(within(d).getByRole('button', { name: '小周的 Codex 的更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '移出' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '本群审批方式' })).toBeNull()

    fireEvent.click(within(d).getByRole('button', { name: '小王的 Codex 的更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '本群审批方式' }))
    expect(
      screen.getByRole('menuitemcheckbox', { name: '跟随全局（每次问我）' }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '完全允许' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/bots/b2/tier'))?.body).toEqual({
        tier: 'full',
      }),
    )

    fireEvent.click(within(d).getByRole('button', { name: '小王的 Codex 的更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '全局设置' }))
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    expect(within(detail).getByRole('radio', { name: '每次问我' })).toBeTruthy()
  })
})

describe('group settings dialog', () => {
  it('edits only the P1 group params', async () => {
    const calls = mockApi(routes([group()], { 'PUT /groups/g1/params': (b: unknown) => b }))
    renderAt('/g/g1')
    const d = await openDrawer()
    fireEvent.click(await within(d).findByRole('button', { name: /群级参数/ }))
    const dlg = await screen.findByRole('dialog', { name: '群级参数 · 支付服务重构' })
    expect(within(dlg).queryByText(/\/hold/)).toBeNull()
    const hops = (await within(dlg).findByLabelText('接力链长上限（跳）')) as HTMLInputElement
    expect(hops.value).toBe('3')
    expect((within(dlg).getByLabelText('权限审批等待（分钟）') as HTMLInputElement).value).toBe('30')
    expect((within(dlg).getByLabelText('Bot 离线等待上线（分钟）') as HTMLInputElement).value).toBe('30')
    const saveBtn = within(dlg).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)
    // live Stepper updates dirty immediately while typing, before blur.
    fireEvent.change(hops, { target: { value: '1' } })
    expect(saveBtn.disabled).toBe(false)
    fireEvent.click(saveBtn)
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ ...params, chainMaxHops: 1 }),
    )
    // Stays in dialog, flashes done button state, and toasts.
    expect(screen.getByRole('dialog', { name: '群级参数 · 支付服务重构' })).toBeTruthy()
    const doneBtn = await within(dlg).findByRole('button', { name: '已保存' })
    expect(doneBtn.className).toContain('ui-btn--done')
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true)
    expect(await screen.findByText('群级参数已保存，对新会话生效')).toBeTruthy()
  })

  it('reports invalid params and keeps the dialog open', async () => {
    mockApi(
      routes([group()], { 'PUT /groups/g1/params': () => apiError(400, 'invalid', '参数超出允许范围') }),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(await openDrawer()).findByRole('button', { name: /群级参数/ }))
    const dlg = await screen.findByRole('dialog', { name: '群级参数 · 支付服务重构' })
    const hops = await within(dlg).findByLabelText('接力链长上限（跳）')
    // Out-of-range values clamp to the allowed range.
    fireEvent.change(hops, { target: { value: '0' } })
    fireEvent.blur(hops)
    expect((hops as HTMLInputElement).value).toBe('1')
    fireEvent.change(hops, { target: { value: '11' } })
    fireEvent.blur(hops)
    expect((hops as HTMLInputElement).value).toBe('10')
    // Back to the saved value: nothing unsaved.
    fireEvent.change(hops, { target: { value: '3' } })
    fireEvent.blur(hops)
    expect(within(dlg).queryByText(/有未保存的更改/)).toBeNull()
    fireEvent.change(hops, { target: { value: '5' } })
    fireEvent.blur(hops)
    expect(within(dlg).getByText('有未保存的更改 · 保存后对新会话生效')).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }))
    expect(await screen.findByText('参数超出允许范围')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: '群级参数 · 支付服务重构' })).toBeTruthy()
  })

  it('locks closing and tab switching while params are saving and updates baseline only to submitted values', async () => {
    let resolvePut!: (v: unknown) => void
    mockApi(
      routes([group()], {
        'PUT /groups/g1/params': () =>
          new Promise((r) => {
            resolvePut = r
          }),
      }),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(await openDrawer()).findByRole('button', { name: /群级参数/ }))
    const dlg = await screen.findByRole('dialog', { name: '群级参数 · 支付服务重构' })
    const hops = (await within(dlg).findByLabelText('接力链长上限（跳）')) as HTMLInputElement

    fireEvent.change(hops, { target: { value: '5' } })
    fireEvent.blur(hops)
    const saveBtn = within(dlg).getByRole('button', { name: '保存' })
    fireEvent.click(saveBtn)
    await waitFor(() => expect(saveBtn.getAttribute('aria-busy')).toBe('true'))

    // While saving, closing or switching tabs must be blocked (no DiscardChangesDialog while request is in flight).
    fireEvent.click(within(dlg).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('dialog', { name: '群级参数 · 支付服务重构' })).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '基本信息' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('dialog', { name: '群级参数 · 支付服务重构' })).toBeTruthy()

    // Editing to 7 while save(5) is in flight: when save(5) resolves, 7 remains dirty.
    fireEvent.change(hops, { target: { value: '7' } })
    fireEvent.blur(hops)
    await act(async () => resolvePut({ ...params, chainMaxHops: 5 }))
    await waitFor(() => expect(saveBtn.hasAttribute('aria-busy')).toBe(false))
    expect(hops.value).toBe('7')
    expect(within(dlg).getByText('有未保存的更改 · 保存后对新会话生效')).toBeTruthy()
  })

  it('lets an admin switch 禁止直推基准分支 in the repo tab', async () => {
    const calls = mockApi(
      routes([group()], { 'PATCH /groups/g1': (b: unknown) => group(b as Partial<GroupDto>) }),
    )
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /仓库与同步/ }))
    const dlg = await screen.findByRole('dialog', { name: '仓库与同步 · 支付服务重构' })
    const toggle = within(dlg).getByRole('switch', { name: '禁止直推基准分支' }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ protectBase: true }))
  })

  it('shows the sync mode as partition with the switch to force sync', async () => {
    mockApi(routes([group()]))
    renderAt('/g/g1')
    fireEvent.click(within(await openDrawer()).getByRole('button', { name: /仓库与同步/ }))
    const dlg = await screen.findByRole('dialog', { name: '仓库与同步 · 支付服务重构' })
    expect(within(dlg).getAllByText('分区模式').length).toBeGreaterThan(0)
    expect(within(dlg).getByRole('button', { name: '切换为强制同步' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(within(dlg).getByRole('button', { name: '群级参数' }))
    expect(await screen.findByRole('dialog', { name: '群级参数 · 支付服务重构' })).toBeTruthy()
  })
})

describe('group MCP', () => {
  it('lets a group admin add a group-layer MCP server from the settings dialog', async () => {
    const calls = mockApi(
      routes([group()], {
        'GET /groups/g1/mcp': [],
        'POST /groups/g1/mcp': (b: { config: unknown }) => ({
          id: 'm1',
          enabled: true,
          config: b.config,
          updatedAt: '',
        }),
      }),
    )
    renderAt('/g/g1')
    fireEvent.click(await within(await openDrawer()).findByRole('button', { name: /仓库与同步/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '插件与能力' }))
    const dlg = await screen.findByRole('dialog', { name: '插件与能力 · 支付服务重构' })
    fireEvent.click(within(dlg).getByRole('button', { name: /开发者高级配置（自定义 MCP 服务与本地上传）/ }))
    expect(
      within(dlg).getAllByText('只对本群生效；与团队层、平台层同名时以群层为准。').length,
    ).toBeGreaterThan(0)
    const addBtn = within(dlg).getByRole('button', { name: '添加 MCP…' }) as HTMLButtonElement
    await waitFor(() => expect(addBtn.disabled).toBe(false))
    fireEvent.click(addBtn)
    const add = await screen.findByRole('dialog', { name: '添加 MCP' })
    fireEvent.click(within(add).getByRole('radio', { name: 'HTTP' }))
    fireEvent.change(within(add).getByLabelText('名称'), { target: { value: 'jira' } })
    fireEvent.change(within(add).getByLabelText('URL'), { target: { value: 'https://mcp.corp/jira' } })
    fireEvent.click(within(add).getByRole('button', { name: '添加' }))
    expect(await within(dlg).findByText('群层')).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/mcp')).toBe(true),
    )
    expect(calls.find((c) => c.path === '/groups/g1/mcp' && c.method === 'POST')?.body).toMatchObject({
      enabled: true,
      config: { transport: 'http', name: 'jira', url: 'https://mcp.corp/jira' },
    })
  })
})

describe('run cards folded by default', () => {
  it('folds finished cards for me but keeps approval cards open', async () => {
    mockApi(
      routes([group({ foldRuns: true })], {
        'GET /groups/g1/timeline?limit=50': {
          messages: [message],
          runs: [
            run({}),
            run({
              id: 'r2',
              botId: 'b2',
              status: 'awaiting_approval',
              step: '等待审批',
              queuedAt: '2026-09-23T02:22:00.000Z',
            }),
          ],
        },
      }),
    )
    renderAt('/g/g1')
    const cards = await screen.findAllByTestId('run-card')
    expect(cards).toHaveLength(2)
    expect(within(cards[0]!).queryByText('改动 1 个文件')).toBeNull()
    expect(within(cards[1]!).getByText('改动 1 个文件')).toBeTruthy()
    const toggle = within(cards[0]!).getByRole('button', { name: '展开' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(within(cards[0]!).getByText('改动 1 个文件')).toBeTruthy()
    // Unfolding fades the content in; folding is instant (no height animation), the chevron turns back.
    const body = cards[0]!.querySelector('.run-card__body') as HTMLElement
    expect(body.dataset.state).toBe('open')
    expect(cards[1]!.querySelector('.run-card__body')?.hasAttribute('data-state')).toBe(false)

    fireEvent.click(within(cards[0]!).getByRole('button', { name: '收起' }))
    expect(within(cards[0]!).getByRole('button', { name: '展开' }).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(within(cards[0]!).queryByText('改动 1 个文件')).toBeNull()
  })
})
