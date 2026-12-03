import type {
  AgentState,
  AnnotationDto,
  MachineAgentsDto,
  MachineDto,
  MessageDto,
  ProviderStoreView,
  UserDto,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { AgentsPanel } from '../src/features/agents/AgentsPanel'
import type { AgentLoginDriver, AgentLoginEvent, AgentsSource } from '../src/features/agents/source'
import { TitleField } from '../src/features/artifacts/ArtifactTab'
import { PageDocNode } from '../src/features/artifacts/pageDoc'
import { type PageRulesProps, PageRulesSection } from '../src/features/artifacts/pageRules'
import { ThreadTitle } from '../src/features/chat/ThreadTitle'
import { AgentLoginDialog } from '../src/features/machines/AgentLoginDialog'
import { mockApi } from './mockApi'

beforeEach(() => {
  useSession.setState({ user: { id: 'u1', name: '王磊', role: 'member' } as UserDto, status: 'ready' })
  useWorkspace.setState({ machines: [], bots: [] })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const deferred = () => {
  let resolve: (ok: boolean) => void = () => {}
  const promise = new Promise<boolean>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('页面文档: what was just written stays shown while it saves', () => {
  const doc = (o: Partial<Parameters<typeof PageDocNode>[0]> = {}) => (
    <PageDocNode
      screenId="home"
      title="首页"
      md="旧文档"
      start={false}
      canEdit
      notes={[]}
      version="v2"
      ai={null}
      onSave={vi.fn(async () => true)}
      onAi={vi.fn()}
      onStatus={vi.fn()}
      onDelete={vi.fn()}
      onSendNotes={vi.fn()}
      onFocusNote={vi.fn()}
      zoom={1}
      onResize={vi.fn()}
      onMove={vi.fn()}
      {...o}
    />
  )

  it('shows the new text, not the old one, until the new version arrives', async () => {
    const save = deferred()
    const onSave = vi.fn(() => save.promise)
    const { rerender } = render(doc({ onSave }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面文档' }), { target: { value: '新文档' } })
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    expect(onSave).toHaveBeenCalledWith('新文档')
    expect(screen.getByText('新文档')).toBeTruthy()
    expect(screen.queryByText('旧文档')).toBeNull()
    await act(async () => save.resolve(true))
    // Saved, the new version still loading: no flash back to the old text.
    expect(screen.getByText('新文档')).toBeTruthy()
    rerender(doc({ onSave, md: '新文档' }))
    expect(screen.getByText('新文档')).toBeTruthy()
  })

  it('a first document does not flash 还没有文档 while it saves', () => {
    const save = deferred()
    render(doc({ md: '', start: true, onSave: () => save.promise }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面文档' }), { target: { value: '目标' } })
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    expect(screen.getByText('目标')).toBeTruthy()
    expect(screen.queryByText(/还没有文档/)).toBeNull()
  })

  it('a failed save goes back to the typing', async () => {
    render(doc({ onSave: vi.fn(async () => false) }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面文档' }), { target: { value: '新文档' } })
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    expect(((await screen.findByRole('textbox', { name: '页面文档' })) as HTMLTextAreaElement).value).toBe(
      '新文档',
    )
  })
})

describe('页面文档: one save per edit; what shows is what editing starts from', () => {
  const doc = (o: Partial<Parameters<typeof PageDocNode>[0]> = {}) => (
    <PageDocNode
      screenId="home"
      title="首页"
      md="旧文档"
      start={false}
      canEdit
      notes={[]}
      version="v2"
      ai={null}
      onSave={vi.fn(async () => true)}
      onAi={vi.fn()}
      onStatus={vi.fn()}
      onDelete={vi.fn()}
      onSendNotes={vi.fn()}
      onFocusNote={vi.fn()}
      zoom={1}
      onResize={vi.fn()}
      onMove={vi.fn()}
      {...o}
    />
  )

  it('完成 (which blurs the box first) saves once', async () => {
    const onSave = vi.fn(async () => true)
    render(doc({ onSave }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    const box = screen.getByRole('textbox', { name: '页面文档' })
    fireEvent.change(box, { target: { value: '新文档' } })
    const finish = screen.getByRole('button', { name: '完成' })
    await act(async () => {
      fireEvent.blur(box)
      fireEvent.click(finish)
    })
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('editing again after a save starts from the saved text, not the old one', async () => {
    const onSave = vi.fn(async () => true)
    render(doc({ onSave }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面文档' }), { target: { value: '新文档' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '完成' })))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    expect((screen.getByRole('textbox', { name: '页面文档' }) as HTMLTextAreaElement).value).toBe('新文档')
    // Unchanged: nothing to save again.
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '完成' })))
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('a failed save lets the old text show again once back from editing', async () => {
    const save = deferred()
    render(doc({ onSave: () => save.promise }))
    fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面文档' }), { target: { value: '新文档' } })
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await act(async () => save.resolve(false))
    const box = screen.getByRole('textbox', { name: '页面文档' }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '旧文档' } })
    fireEvent.blur(box)
    expect(screen.getByText('旧文档')).toBeTruthy()
  })

  it('an empty document says so and offers to write it, nothing more', () => {
    const onAi = vi.fn()
    render(doc({ md: '', onAi }))
    expect(screen.getByText('还没有文档')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'AI 帮我写' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'AI 帮我写' }))
    expect(onAi).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '写文档' }))
    expect(screen.getByRole('textbox', { name: '页面文档' })).toBeTruthy()
  })

  it('a reader sees only 还没有文档', () => {
    render(doc({ md: '', canEdit: false }))
    expect(screen.getByText('还没有文档')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  describe('删除批注 asks in place, and takes it back', () => {
    const note = {
      id: 'n1',
      artifactId: 'a1',
      versionId: 'v2',
      file: 'home.html',
      ggId: null,
      selector: null,
      rect: null,
      snippet: '',
      note: '按钮太小',
      status: 'open',
      authorId: 'u1',
      authorName: '王磊',
      createdAt: '2026-11-28T00:00:00Z',
      updatedAt: '2026-11-28T00:00:00Z',
    } as unknown as AnnotationDto
    const arm = () => {
      const onDelete = vi.fn()
      render(doc({ notes: [note], onDelete }))
      fireEvent.click(screen.getByRole('button', { name: '删除' }))
      const confirm = screen.getByRole('button', { name: '确认删除' })
      return { onDelete, confirm }
    }

    it('is a destructive button', () => {
      expect(arm().confirm.className).toContain('destructive')
    })

    it('a press elsewhere takes it back', () => {
      const { onDelete } = arm()
      fireEvent.pointerDown(document.body)
      expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull()
      expect(screen.getByRole('button', { name: '删除' })).toBeTruthy()
      expect(onDelete).not.toHaveBeenCalled()
    })

    it('Esc takes it back', () => {
      arm()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull()
    })

    it('pressing it still deletes', () => {
      vi.useFakeTimers()
      try {
        const { onDelete, confirm } = arm()
        fireEvent.pointerDown(confirm)
        fireEvent.click(confirm)
        act(() => vi.advanceTimersByTime(400))
        expect(onDelete).toHaveBeenCalledWith('n1')
      } finally {
        vi.useRealTimers()
      }
    })
  })
})

describe('页面规则: edited rules stay shown while they save', () => {
  const rules = (o: Partial<PageRulesProps> = {}): PageRulesProps => ({
    page: {
      title: null,
      md: '1. **标题**：加粗',
      rules: [{ label: '标题', anchor: null, text: '加粗', pending: false }],
    },
    selected: null,
    select: vi.fn(),
    editing: null,
    edit: vi.fn(),
    adding: null,
    add: vi.fn(),
    create: vi.fn(async () => true),
    cancelAdd: vi.fn(),
    saveMd: vi.fn(async () => true),
    complete: vi.fn(),
    ai: null,
    gone: () => false,
    openShared: vi.fn(),
    ...o,
  })

  it('lists the edited rules, not the old ones, until the new version arrives', async () => {
    const save = deferred()
    render(<PageRulesSection rules={rules({ saveMd: () => save.promise })} canEdit />)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面规则' }), {
      target: { value: '1. **按钮**：圆角\n2. **列表**：分页' },
    })
    fireEvent.blur(screen.getByRole('textbox', { name: '页面规则' }))
    expect(screen.getByText('页面规则（2）')).toBeTruthy()
    expect(screen.getByRole('button', { name: '按钮' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '标题' })).toBeNull()
    await act(async () => save.resolve(true))
    expect(screen.getByRole('button', { name: '按钮' })).toBeTruthy()
  })
})

describe('页面规则: one save per edit; empty says only that', () => {
  const rules = (o: Partial<PageRulesProps> = {}): PageRulesProps => ({
    page: {
      title: null,
      md: '1. **标题**：加粗',
      rules: [{ label: '标题', anchor: null, text: '加粗', pending: false }],
    },
    selected: null,
    select: vi.fn(),
    editing: null,
    edit: vi.fn(),
    adding: null,
    add: vi.fn(),
    create: vi.fn(async () => true),
    cancelAdd: vi.fn(),
    saveMd: vi.fn(async () => true),
    complete: vi.fn(),
    ai: null,
    gone: () => false,
    openShared: vi.fn(),
    ...o,
  })

  it('a blur and a second finish of the same edit save once', async () => {
    const saveMd = vi.fn(async () => true)
    render(<PageRulesSection rules={rules({ saveMd })} canEdit />)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    const box = screen.getByRole('textbox', { name: '页面规则' })
    fireEvent.change(box, { target: { value: '1. **按钮**：圆角' } })
    await act(async () => {
      fireEvent.blur(box)
      fireEvent.blur(box)
    })
    expect(saveMd).toHaveBeenCalledTimes(1)
  })

  it('editing again after a save starts from the saved rules', async () => {
    render(<PageRulesSection rules={rules()} canEdit />)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox', { name: '页面规则' }), {
      target: { value: '1. **按钮**：圆角' },
    })
    await act(async () => fireEvent.blur(screen.getByRole('textbox', { name: '页面规则' })))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect((screen.getByRole('textbox', { name: '页面规则' }) as HTMLTextAreaElement).value).toBe(
      '1. **按钮**：圆角',
    )
  })

  it('no rules: 还没有规则 and the one 添加规则', () => {
    const add = vi.fn()
    render(<PageRulesSection rules={rules({ page: null, add })} canEdit />)
    expect(screen.getByText('还没有规则')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '添加规则' }))
    expect(add).toHaveBeenCalled()
  })
})

describe('产物名称: leaving the field saves; the name typed is never lost', () => {
  it('keeps the typed name in the field while saving and after a failed save', async () => {
    const save = deferred()
    const onDone = vi.fn(() => save.promise)
    render(<TitleField title="旧名" onDone={onDone} />)
    const field = screen.getByRole('textbox', { name: '产物名称' }) as HTMLInputElement
    fireEvent.change(field, { target: { value: '新名' } })
    fireEvent.blur(field)
    expect(onDone).toHaveBeenCalledWith('新名')
    await act(async () => save.resolve(false))
    // Failed: still there with the typed name, Enter tries again.
    expect(field.value).toBe('新名')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onDone).toHaveBeenCalledTimes(2)
  })

  it('Enter while an input method composes (Safari 229) does not save', () => {
    const onDone = vi.fn(async () => true)
    render(<TitleField title="旧名" onDone={onDone} />)
    fireEvent.keyDown(screen.getByRole('textbox', { name: '产物名称' }), { key: 'Enter', keyCode: 229 })
    expect(onDone).not.toHaveBeenCalled()
  })
})

describe('话题改名: input method guard', () => {
  it('Enter with keyCode 229 (Safari composing) does not save', () => {
    const calls = mockApi({})
    const root = {
      id: 'm1',
      groupId: 'g1',
      authorName: '王磊',
      body: '首条',
      threadTitle: '原名',
      thread: { replyCount: 1, lastReplyAt: '2026-11-28T00:00:00Z', participants: [] },
    } as unknown as MessageDto
    render(<ThreadTitle root={root} readOnly={false} />)
    fireEvent.click(screen.getByRole('button', { name: /话题名称/ }))
    const field = screen.getByRole('textbox', { name: '话题名称' })
    fireEvent.change(field, { target: { value: '新名' } })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
  })
})

const agent = (kind: AgentState['kind'], o: Partial<AgentState> = {}): AgentState => ({
  kind,
  available: true,
  version: '2.186.0',
  path: `/tools/${kind}`,
  minVersion: null,
  catalog: null,
  latest: '2.186.0',
  managed: true,
  upgradeCommand: null,
  installCommand: null,
  ...o,
})

const mac = {
  id: 'm1',
  ownerId: 'u1',
  name: 'mac',
  os: 'macos',
  arch: 'arm64',
  online: true,
  agents: [],
  daemonVersion: '0.4.35',
  features: ['tools', 'providers', 'agent_login', 'terminal_dir'],
  lastSeenAt: null,
  hostname: 'mac',
  system: null,
  boundAt: '2026-10-01T00:00:00Z',
  createdAt: '2026-10-01T00:00:00Z',
} as unknown as MachineDto

describe('Agent 登录: a failed one-click login on the web still has a way through', () => {
  it('offers 在终端中手动登录 after the web ACP login fails', async () => {
    let emit: (e: AgentLoginEvent) => void = () => {}
    const driver: AgentLoginDriver = {
      mode: 'web',
      supportsAcp: true,
      startAcp: vi.fn(async () => ({ opId: 'op-1' })),
      cancelAcp: vi.fn(async () => {}),
      subscribeAcp: (cb) => {
        emit = cb
        return () => {}
      },
    }
    render(
      <AgentLoginDialog
        machine={mac}
        agent="codebuddy"
        agentState={agent('codebuddy', { loginState: 'logged_out', loginFlow: 'acp' })}
        loginDriver={driver}
        onClose={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: /登录 CodeBuddy/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '开始登录授权' }))
    await waitFor(() => expect(driver.startAcp).toHaveBeenCalled())
    act(() => emit({ t: 'agent.login.result', opId: 'op-1', kind: 'codebuddy', ok: false, error: '超时' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '在终端中手动登录' }))
    expect(within(dialog).getByText('codebuddy')).toBeTruthy()
  })
})

describe('Agent 登录: every state has a way out and back', () => {
  const acpDriver = () => {
    let emit: (e: AgentLoginEvent) => void = () => {}
    const driver: AgentLoginDriver = {
      mode: 'web',
      supportsAcp: true,
      startAcp: vi.fn(async () => ({ opId: 'op-1' })),
      cancelAcp: vi.fn(async () => {}),
      subscribeAcp: (cb) => {
        emit = cb
        return () => {}
      },
    }
    return {
      driver,
      fail: () =>
        emit({ t: 'agent.login.result', opId: 'op-1', kind: 'codebuddy', ok: false, error: '超时' }),
    }
  }
  const failed = async (onClose = vi.fn()) => {
    const { driver, fail } = acpDriver()
    render(
      <AgentLoginDialog
        machine={mac}
        agent="codebuddy"
        agentState={agent('codebuddy', { loginState: 'logged_out', loginFlow: 'acp' })}
        loginDriver={driver}
        onClose={onClose}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: /登录 CodeBuddy/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '开始登录授权' }))
    await waitFor(() => expect(driver.startAcp).toHaveBeenCalled())
    act(() => fail())
    await within(dialog).findByText('登录失败')
    return dialog
  }

  it('a failed login can be closed from the footer', async () => {
    const onClose = vi.fn()
    const dialog = await failed(onClose)
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('manual login leads back to the one-click one', async () => {
    const dialog = await failed()
    fireEvent.click(within(dialog).getByRole('button', { name: '在终端中手动登录' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '返回' }))
    expect(within(dialog).getByRole('button', { name: '开始登录授权' })).toBeTruthy()
  })

  it('manual login without a one-click one has no 返回', () => {
    render(
      <AgentLoginDialog
        machine={mac}
        agent="claude"
        agentState={agent('claude', { loginState: 'logged_out', loginFlow: 'terminal' })}
        onClose={() => {}}
      />,
    )
    expect(screen.queryByRole('button', { name: '返回' })).toBeNull()
  })

  it('not logged in yet: 关闭, not 完成', () => {
    render(
      <AgentLoginDialog
        machine={mac}
        agent="claude"
        agentState={agent('claude', { loginState: 'logged_out', loginFlow: 'terminal' })}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '完成' })).toBeNull()
  })

  it('logged in: 完成', () => {
    render(
      <AgentLoginDialog
        machine={mac}
        agent="claude"
        agentState={agent('claude', { loginState: 'logged_in', loginFlow: 'terminal' })}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '完成' })).toBeTruthy()
  })

  it('the desktop terminal launcher carries no implementation note', () => {
    render(
      <AgentLoginDialog
        agent="claude"
        agentState={agent('claude', { loginState: 'logged_out', loginFlow: 'terminal' })}
        loginDriver={{ mode: 'desktop', supportsAcp: false, launchTerminal: vi.fn(async () => {}) }}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '打开终端登录' })).toBeTruthy()
    expect(screen.queryByText(/共工托管的 Node.js/)).toBeNull()
  })
})

describe('Agent 详情: one 去登录 on screen', () => {
  it('does not repeat 去登录 in the expanded details when the row already has it', async () => {
    const cb = agent('codebuddy', { loginState: 'logged_out', loginFlow: 'acp' })
    const state: MachineAgentsDto = {
      node: { installed: true, version: '22.3.0', latest: '22.3.0', managed: true, path: '/n' },
      agents: [cb],
      settings: { mirror: { kind: 'npmmirror' } },
    }
    const view: ProviderStoreView = {
      machine: {},
      official: {},
      bots: {},
      providers: [],
      sessions: [],
      agentSettings: {},
      cli: {},
    }
    const source: AgentsSource = {
      key: 'local',
      features: ['tools', 'providers'],
      loadAgents: vi.fn(async () => state),
      runTool: vi.fn(async () => null),
      loadProviders: vi.fn(async () => view),
      presets: vi.fn(async () => []),
      saveProvider: vi.fn(),
      removeProvider: vi.fn(),
      setDefault: vi.fn(async () => view),
      saveOfficial: vi.fn(),
      saveAgentSettings: vi.fn(),
      importLink: vi.fn(),
      renderLogin: () => null,
    }
    render(
      <MemoryRouter>
        <AgentsPanel source={source} bots={[]} initialOpen="codebuddy" />
      </MemoryRouter>,
    )
    const rowBtn = await screen.findByRole('button', { name: /^CodeBuddy/ })
    const block = rowBtn.closest('.ag-agent') as HTMLElement
    await within(block).findByText('登录')
    expect(within(block).getAllByRole('button', { name: '去登录' })).toHaveLength(1)
  })
})
