import {
  type AgentCatalog,
  INHERIT_PROVIDER,
  OFFICIAL_PROVIDER,
  type ProviderStoreView,
} from '@gonggong/protocol'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  type BotEngineAgentOption,
  BotEnginePicker,
  BotEngineTrigger,
  type BotEngineValue,
  botEngineSummary,
} from '../src/features/bots/BotEnginePicker'

const claudeCatalog: AgentCatalog = {
  current: 'claude-sonnet-4-5',
  effort: 'medium',
  efforts: [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' },
  ],
  models: [
    {
      value: 'claude-sonnet-4-5',
      name: 'Sonnet 4.5',
      efforts: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
      effort: 'medium',
    },
    {
      value: 'claude-opus-4-1',
      name: 'Opus 4.1',
      efforts: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
      effort: 'high',
    },
    {
      value: 'claude-3-5-sonnet-20241022',
      name: 'Claude 3.5 Sonnet',
      efforts: [],
      effort: null,
    },
  ],
}

const codexCatalog: AgentCatalog = {
  current: 'gpt-5-codex',
  effort: 'medium',
  efforts: [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' },
  ],
  models: [
    {
      value: 'gpt-5-codex',
      name: 'GPT-5 Codex',
      efforts: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
      effort: 'medium',
    },
  ],
}

const agents: BotEngineAgentOption[] = [
  { kind: 'claude', available: true, catalog: claudeCatalog },
  { kind: 'codex', available: true, catalog: codexCatalog },
  { kind: 'gemini', available: false, statusLabel: '未安装', catalog: null },
]

const providerView: ProviderStoreView = {
  machine: {
    claude: { provider: OFFICIAL_PROVIDER, model: null },
  },
  official: {},
  bots: {},
  agentSettings: {},
  cli: {},
  sessions: [],
  providers: [
    {
      id: 'p-kimi',
      name: 'Kimi',
      presetId: null,
      revision: 1,
      apiKey: '****1234',
      proxy: null,
      source: null,
      endpoints: [
        {
          protocol: 'anthropic',
          baseUrl: 'https://api.example.com',
          apiKeyField: 'ANTHROPIC_AUTH_TOKEN',
          wireApi: null,
          model: 'kimi-k2',
          models: null,
          effort: null,
          env: {},
          args: [],
          configDir: null,
          executablePath: null,
          modelOptions: ['kimi-k2'],
        },
      ],
    },
  ],
}

describe('botEngineSummary & BotEngineTrigger', () => {
  it('formats agent, model and effort concisely', () => {
    expect(
      botEngineSummary({
        agent: 'claude',
        catalog: claudeCatalog,
        model: 'claude-sonnet-4-5',
        effort: 'medium',
      }),
    ).toBe('Claude Code · Sonnet 4.5 · 中')
    expect(botEngineSummary({ agent: 'claude', catalog: claudeCatalog, model: null, effort: null })).toBe(
      'Claude Code · 自动',
    )
  })

  it('renders BotEngineTrigger with agent icon and summary text', () => {
    const onClick = vi.fn()
    render(
      <BotEngineTrigger
        agent="claude"
        catalog={claudeCatalog}
        model="claude-sonnet-4-5"
        effort="medium"
        onClick={onClick}
      />,
    )
    const btn = screen.getByRole('button', { name: /Claude Code · Sonnet 4\.5 · 中/ })
    fireEvent.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('BotEnginePicker', () => {
  it('renders agent rail with dimmed uninstalled agent, 自动 row with resolved default, and folded legacy models', () => {
    const value: BotEngineValue = { agent: 'claude', provider: INHERIT_PROVIDER, model: null, effort: null }
    render(<BotEnginePicker value={value} onChange={vi.fn()} agents={agents} catalog={claudeCatalog} />)

    // Agent rail shows runnable agents + dimmed status tag
    expect(screen.getByRole('tab', { name: /Claude Code/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Codex/ })).toBeTruthy()
    const geminiTab = screen.getByRole('tab', { name: /Gemini/ })
    expect(geminiTab.getAttribute('data-dimmed')).toBe('true')
    expect(geminiTab.textContent).toContain('未安装')

    // 自动 row shows resolved default model name in muted text
    const autoRow = screen.getByRole('option', { name: /自动/ })
    expect(autoRow.textContent).toContain('Sonnet 4.5')
    expect(autoRow.getAttribute('aria-selected')).toBe('true')

    // Curated current models visible; legacy model folded behind 旧版模型 toggle
    expect(screen.getByRole('option', { name: /Opus 4\.1/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Claude 3\.5 Sonnet/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /旧版模型/ }))
    expect(screen.getByRole('option', { name: /Claude 3\.5 Sonnet/ })).toBeTruthy()
  })

  it('previews another agent on rail click without committing until a model is chosen', () => {
    const onChange = vi.fn()
    const value: BotEngineValue = { agent: 'claude', provider: INHERIT_PROVIDER, model: null, effort: null }
    render(<BotEnginePicker value={value} onChange={onChange} agents={agents} catalog={claudeCatalog} />)

    fireEvent.click(screen.getByRole('tab', { name: /Codex/ }))
    expect(onChange).not.toHaveBeenCalled()
    const codexModel = screen.getByRole('option', { name: 'GPT-5 Codex' })
    expect(codexModel).toBeTruthy()

    fireEvent.click(codexModel)
    expect(onChange).toHaveBeenCalledWith({
      agent: 'codex',
      provider: INHERIT_PROVIDER,
      model: 'gpt-5-codex',
      effort: null,
    })
  })

  it('searches across all agents when typing in the search field', () => {
    const onChange = vi.fn()
    const value: BotEngineValue = { agent: 'claude', provider: INHERIT_PROVIDER, model: null, effort: null }
    render(<BotEnginePicker value={value} onChange={onChange} agents={agents} catalog={claudeCatalog} />)

    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'gpt-5' } })

    const match = screen.getByRole('option', { name: /GPT-5 Codex/ })
    expect(match.textContent).toContain('Codex')
    fireEvent.click(match)
    expect(onChange).toHaveBeenCalledWith({
      agent: 'codex',
      provider: INHERIT_PROVIDER,
      model: 'gpt-5-codex',
      effort: null,
    })
  })

  it('shows thinking effort SegmentedControl only when the selected model offers effort levels', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <BotEnginePicker
        value={{ agent: 'claude', provider: INHERIT_PROVIDER, model: 'claude-sonnet-4-5', effort: null }}
        onChange={onChange}
        agents={agents}
        catalog={claudeCatalog}
      />,
    )

    const highRadio = screen.getByRole('radio', { name: '高' })
    fireEvent.click(highRadio)
    expect(onChange).toHaveBeenCalledWith({
      agent: 'claude',
      provider: INHERIT_PROVIDER,
      model: 'claude-sonnet-4-5',
      effort: 'high',
    })

    // Switch to a model with no effort levels -> effort control hides
    rerender(
      <BotEnginePicker
        value={{
          agent: 'claude',
          provider: INHERIT_PROVIDER,
          model: 'claude-3-5-sonnet-20241022',
          effort: null,
        }}
        onChange={onChange}
        agents={agents}
        catalog={claudeCatalog}
      />,
    )
    expect(screen.queryByRole('radiogroup', { name: '推理强度' })).toBeNull()
  })

  it('hides provider selection & refresh inside collapsed 供应商与刷新 disclosure and shows override summary', () => {
    const onChange = vi.fn()
    const refresh = { run: vi.fn(), busy: false }
    render(
      <BotEnginePicker
        value={{ agent: 'claude', provider: 'p-kimi', model: null, effort: null }}
        onChange={onChange}
        agents={agents}
        catalog={claudeCatalog}
        providerView={providerView}
        refresh={refresh}
      />,
    )

    // Collapsed by default, showing current non-default provider in summary
    const disclosureBtn = screen.getByRole('button', { name: /供应商与刷新/ })
    expect(disclosureBtn.getAttribute('aria-expanded')).toBe('false')
    expect(disclosureBtn.textContent).toContain('Kimi')
    expect(screen.queryByRole('button', { name: '刷新模型' })).toBeNull()

    // Expanding reveals provider picker and refresh button
    fireEvent.click(disclosureBtn)
    expect(disclosureBtn.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
    expect(refresh.run).toHaveBeenCalledTimes(1)
  })
})
