import type { BotDto } from '@gonggong/protocol'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import {
  botUnavailableReason,
  CanvasBotPicker,
  pickDefaultBot,
  useArtifactBots,
} from '../src/features/artifacts/CanvasBotPicker'

const baseBot = (over: Partial<BotDto>): BotDto =>
  ({
    id: 'b1',
    teamId: 't1',
    name: '共字君',
    ownerId: 'u1',
    ownerName: '姜维川',
    ownerRole: 'sysadmin',
    agentKind: 'claude',
    avatar: 'role-gong',
    followAgent: false,
    avatarUrl: null,
    machineId: 'm1',
    machineName: 'Mac',
    binding: 'bound',
    presence: 'online',
    healthError: null,
    systemPrompt: '',
    tier: 'read',
    triggerScope: 'all',
    triggerList: [],
    access: { tier: 'read', canRun: true },
    concurrency: 1,
    createdBy: 'u1',
    agentVersion: '1.0.0',
    agentMinVersion: null,
    groupCount: 1,
    defaultWorkspace: null,
    model: null,
    effort: null,
    catalog: null,
    approval: 'ask',
    allowlist: [],
    alwaysAllow: [],
    aiReview: false,
    gitName: null,
    gitEmail: null,
    gitDefaultEmail: 'bot@example.com',
    agentSettings: {},
    sharedWith: [],
    memoryMaintenanceEnabled: false,
    memoryMaintenanceCron: '0 3 * * *',
    memoryMaintenanceTz: 'Asia/Shanghai',
    inactivityDays: 5,
    memoryCount: 0,
    connectorCount: 0,
    mcpCount: 0,
    skillCount: 0,
    ...over,
  }) as BotDto

afterEach(() => {
  cleanup()
  useWorkspace.setState({ bots: [] })
  useSession.setState({ user: null })
})

describe('CanvasBotPicker: platform bots only, available first, unavailable reasons labeled', () => {
  it('includes platform (sysadmin) bots sorted available-first and excludes regular members personal bots', () => {
    useSession.setState({ user: { id: 'u-me', name: '蒋庆', role: 'member' } as never })
    useWorkspace.setState({
      bots: [
        baseBot({ id: 'b-bill', name: '欠费助手', presence: 'online', healthError: 'billing' }),
        baseBot({
          id: 'b-member',
          name: '张三的 Claude Code',
          ownerId: 'u-member',
          ownerName: '张三',
          ownerRole: 'member',
          presence: 'online',
        }),
        baseBot({ id: 'b-off', name: '离线助手', presence: 'offline' }),
        baseBot({ id: 'b-run', name: '运行中助手', presence: 'running' }),
        baseBot({ id: 'b-susp', name: '停用助手', presence: 'online', healthError: 'suspended' }),
        baseBot({ id: 'b-extra', name: '共字君Codex', presence: 'online' }),
        baseBot({ id: 'b-gz', name: '共字君', presence: 'online' }),
        baseBot({
          id: 'b-priv',
          name: '私有助手',
          ownerId: 'u-other',
          ownerRole: 'sysadmin',
          triggerScope: 'self',
          presence: 'online',
        }),
        baseBot({
          id: 'b-list',
          name: '名单助手',
          ownerId: 'u-other',
          ownerRole: 'sysadmin',
          triggerScope: 'list',
          triggerList: ['u-someone-else'],
          presence: 'online',
        }),
        baseBot({ id: 'b-unbind', name: '未绑助手', binding: 'pending_bind', presence: 'pending_bind' }),
        baseBot({ id: 'b-auth', name: '失效助手', presence: 'online', healthError: 'auth' }),
      ],
    })

    let list: BotDto[] = []
    function Probe() {
      list = useArtifactBots()
      return null
    }
    render(<Probe />)

    expect(list.map((b) => b.id)).toEqual([
      'b-gz',
      'b-extra',
      'b-run',
      'b-off',
      'b-bill',
      'b-susp',
      'b-auth',
      'b-unbind',
      'b-list',
    ])
  })

  it('classifies unavailable reasons accurately', () => {
    expect(botUnavailableReason(baseBot({ presence: 'online' }), 'u2')).toBeNull()
    expect(botUnavailableReason(baseBot({ healthError: 'billing' }), 'u2')).toMatchObject({
      code: 'billing',
      label: '欠费',
      blocked: true,
    })
    expect(botUnavailableReason(baseBot({ healthError: 'suspended' }), 'u2')).toMatchObject({
      code: 'suspended',
      label: '停用',
      blocked: true,
    })
    expect(botUnavailableReason(baseBot({ presence: 'agent_missing' }), 'u2')).toMatchObject({
      code: 'agent_missing',
      label: '停用',
      blocked: true,
    })
    expect(botUnavailableReason(baseBot({ healthError: 'auth' }), 'u2')).toMatchObject({
      code: 'auth',
      label: '登录失效',
      blocked: true,
    })
    expect(
      botUnavailableReason(baseBot({ binding: 'pending_bind', presence: 'pending_bind' }), 'u2'),
    ).toMatchObject({
      code: 'unbound',
      label: '未绑定',
      blocked: true,
    })
    expect(botUnavailableReason(baseBot({ ownerId: 'u1', triggerScope: 'self' }), 'u2')).toMatchObject({
      code: 'forbidden',
      label: '无权限',
      blocked: true,
    })
    expect(botUnavailableReason(baseBot({ ownerId: 'u1', triggerScope: 'self' }), 'u1')).toBeNull()
    expect(botUnavailableReason(baseBot({ presence: 'offline' }), 'u2')).toMatchObject({
      code: 'offline',
      label: '离线',
      blocked: false,
    })
  })

  it('skips hard-blocked bots when picking default even if preferredId points to one', () => {
    const billed = baseBot({ id: 'b-bill', name: '欠费助手', healthError: 'billing' })
    const ok = baseBot({ id: 'b-ok', name: '团队 Codex', presence: 'online' })
    const off = baseBot({ id: 'b-off', name: '离线助手', presence: 'offline' })
    expect(pickDefaultBot([billed, ok, off], 'b-bill')?.id).toBe('b-ok')
    expect(pickDefaultBot([billed], 'b-bill')).toBeNull()
  })

  it('renders available section before unavailable section, labels reasons, and disables hard-blocked bots', () => {
    const onPick = vi.fn()
    const options = [
      baseBot({ id: 'b-gz', name: '共字君', presence: 'online' }),
      baseBot({ id: 'b-codex', name: '团队 Codex', presence: 'running' }),
      baseBot({ id: 'b-off', name: '离线助手', presence: 'offline' }),
      baseBot({ id: 'b-bill', name: '欠费助手', presence: 'online', healthError: 'billing' }),
      baseBot({ id: 'b-susp', name: '停用助手', presence: 'online', healthError: 'suspended' }),
    ]
    render(<CanvasBotPicker bot={options[0]!} options={options} onPick={onPick} />)

    const trigger = screen.getByRole('button', { name: '执行的 Bot' })
    fireEvent.click(trigger)

    const items = screen.getAllByRole('menuitemradio') as HTMLButtonElement[]
    expect(items.map((el) => el.dataset.value)).toEqual(['b-gz', 'b-codex', 'b-off', 'b-bill', 'b-susp'])
    expect(items[0]!.disabled).toBe(false)
    expect(items[1]!.textContent).toContain('运行中')
    expect(items[2]!.textContent).toContain('离线')
    expect(items[3]!.textContent).toContain('欠费')
    expect(items[3]!.disabled).toBe(true)
    expect(items[4]!.textContent).toContain('停用')
    expect(items[4]!.disabled).toBe(true)

    expect(screen.getByText('可用')).toBeTruthy()
    expect(screen.getByText('不可用')).toBeTruthy()

    fireEvent.click(items[1]!)
    expect(onPick).toHaveBeenCalledWith('b-codex')
  })

  it('still opens the menu to show reasons when every team bot is unavailable', () => {
    const options = [baseBot({ id: 'b-bill', name: '欠费助手', presence: 'online', healthError: 'billing' })]
    render(<CanvasBotPicker bot={null} options={options} onPick={() => {}} />)

    const trigger = screen.getByRole('button', { name: '执行的 Bot' }) as HTMLButtonElement
    expect(trigger.disabled).toBe(false)
    expect(trigger.textContent).toContain('暂无可用 Bot')
    fireEvent.click(trigger)
    const item = screen.getByRole('menuitemradio') as HTMLButtonElement
    expect(item.textContent).toContain('欠费助手')
    expect(item.textContent).toContain('欠费')
    expect(item.disabled).toBe(true)
  })
})
