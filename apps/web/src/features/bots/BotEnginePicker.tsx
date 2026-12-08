import {
  AGENT_KINDS,
  type AgentCatalog,
  type AgentKind,
  agentMeta,
  compareVersions,
  effortName,
  endpointFor,
  INHERIT_PROVIDER,
  type MachineDto,
  type ModelChoice,
  modelEfforts,
  modelName,
  OFFICIAL_PROVIDER,
  type ProviderStoreView,
} from '@gonggong/protocol'
import { useEffect, useMemo, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { AgentIcon, Button, Disclosure, Icon, PopUpButton, SearchField, SegmentedControl } from '../../ui'
import { machineDefault, OFFICIAL_NAME, providerName, runnableAgents, whyNot } from '../agents/model'
import { type CatalogRefresh, withModel } from './AgentConfig'
import { agentsUndetected } from './model'
import './bot-settings.css'

export interface BotEngineValue {
  agent: AgentKind
  /** Provider id, `official`, or `inherit`. */
  provider: string
  model: string | null
  effort: string | null
}

export interface BotEngineAgentOption {
  kind: AgentKind
  /** True when installed and runnable on the machine. */
  available: boolean
  /** Compact status tag when unavailable or outdated (e.g. 未安装, 需升级, 待检测). */
  statusLabel?: string
  /** Agent's reported model catalog (for rail preview & cross-agent search). */
  catalog?: AgentCatalog | null
}

export interface BotEngineSummaryInput {
  agent: AgentKind
  catalog?: AgentCatalog | null
  model: string | null
  effort: string | null
}

/** Concise one-line engine label, e.g. `Claude Code · Sonnet 4.5 · 中` or `Claude Code · 自动`. */
export function botEngineSummary({ agent, catalog = null, model, effort }: BotEngineSummaryInput): string {
  const parts = [agentMeta(agent).name, model ? modelName(catalog, model) : t('自动')]
  if (effort) parts.push(t.text({ key: effortName(effort) }))
  return parts.join(' · ')
}

/** Build ordered agent rail options from a machine's reported agents (available first, unavailable dimmed after). */
export function buildAgentOptions(machine?: MachineDto | null): BotEngineAgentOption[] {
  const kinds = machine ? runnableAgents(machine.features, machine.agents) : [...AGENT_KINDS]
  const items = kinds.map((kind): BotEngineAgentOption => {
    if (!machine) return { kind, available: true, catalog: null }
    const reported = machine.agents.find((a) => a.kind === kind)
    if (reported?.available) {
      const outdated =
        !!reported.version &&
        !!reported.minVersion &&
        compareVersions(reported.version, reported.minVersion) < 0
      return {
        kind,
        available: true,
        statusLabel: outdated ? t('需升级') : undefined,
        catalog: reported.catalog,
      }
    }
    return {
      kind,
      available: false,
      statusLabel: agentsUndetected(machine) ? t('待检测') : t('未安装'),
      catalog: null,
    }
  })
  return [...items.filter((a) => a.available), ...items.filter((a) => !a.available)]
}

const LEGACY_MODEL_RE =
  /(?:legacy|deprecated|旧版|claude-3(?:[.-](?:5|7))?-|gpt-3\.5|gpt-4o(?:$|[-.])|gpt-4-|o1-|o3-mini|gemini-1\.|gemini-2\.0)/i

function isLegacyModel(
  m: Pick<ModelChoice, 'value' | 'name' | 'description'> & { legacy?: boolean },
): boolean {
  if (m.legacy === true) return true
  return (
    LEGACY_MODEL_RE.test(m.value) ||
    LEGACY_MODEL_RE.test(m.name) ||
    (!!m.description && LEGACY_MODEL_RE.test(m.description))
  )
}

export interface BotEngineTriggerProps extends BotEngineSummaryInput {
  disabled?: boolean
  expanded?: boolean
  onClick?: () => void
  className?: string
}

/** Compact single-face trigger: `[AgentIcon] Claude Code · Sonnet 4.5 · 中 [>]`. */
export function BotEngineTrigger({
  agent,
  catalog,
  model,
  effort,
  disabled,
  expanded,
  onClick,
  className,
}: BotEngineTriggerProps) {
  const label = botEngineSummary({ agent, catalog, model, effort })
  return (
    <button
      type="button"
      className={cx('bot-engine-trigger', className)}
      disabled={disabled}
      aria-expanded={expanded}
      onClick={onClick}
    >
      <AgentIcon kind={agent} size={16} />
      <span className="bot-engine-trigger__label">{label}</span>
      <Icon name="chevron-right" size={12} weight={1.8} className="bot-engine-trigger__chevron" />
    </button>
  )
}

export interface BotEnginePickerProps {
  value: BotEngineValue
  onChange: (next: BotEngineValue) => void
  /** Agents to display in the rail; defaults to all AGENT_KINDS. */
  agents?: BotEngineAgentOption[]
  /** Effective catalog for the selected agent + provider. */
  catalog: AgentCatalog | null
  /** Machine provider store for the collapsed 供应商与刷新 disclosure. */
  providerView?: ProviderStoreView | null
  /** Reason why provider selection is disabled (e.g. offline, non-owner). */
  providerDisabledReason?: string | null
  /** Disables switching to another agent (e.g. non-owner). */
  agentDisabled?: boolean
  /** Disables all controls (e.g. machine offline). */
  disabled?: boolean
  /** Optional catalog refresh handler. */
  refresh?: CatalogRefresh
  /** Compact density for dialogs such as NewBotDialog. */
  compact?: boolean
  className?: string
}

interface SearchMatch {
  agent: AgentKind
  value: string
  name: string
  catalog: AgentCatalog | null
}

/**
 * Unified progressive-disclosure engine picker:
 * 1. Agent rail (click to preview models without committing)
 * 2. Searchable model list (cross-agent search, 自动 first, folded 旧版模型)
 * 3. Conditional thinking effort SegmentedControl
 * 4. Collapsed 供应商与刷新 Disclosure
 */
export function BotEnginePicker({
  value,
  onChange,
  agents,
  catalog,
  providerView,
  providerDisabledReason,
  agentDisabled,
  disabled,
  refresh,
  compact,
  className,
}: BotEnginePickerProps) {
  const agentOptions = useMemo<BotEngineAgentOption[]>(
    () =>
      agents && agents.length > 0
        ? agents
        : AGENT_KINDS.map((kind) => ({
            kind,
            available: true,
            catalog: kind === value.agent ? catalog : null,
          })),
    [agents, catalog, value.agent],
  )

  const [browsedAgent, setBrowsedAgent] = useState<AgentKind>(value.agent)
  const [query, setQuery] = useState('')
  const [showLegacy, setShowLegacy] = useState(false)

  useEffect(() => {
    setBrowsedAgent(value.agent)
  }, [value.agent])

  const catalogFor = (kind: AgentKind): AgentCatalog | null => {
    if (kind === value.agent) return catalog ?? agentOptions.find((a) => a.kind === kind)?.catalog ?? null
    return agentOptions.find((a) => a.kind === kind)?.catalog ?? null
  }

  const activeCatalog = catalogFor(browsedAgent)
  const trimmedQuery = query.trim().toLowerCase()
  const searching = trimmedQuery.length > 0

  const { currentModels, legacyModels, staleModel } = useMemo(() => {
    const models = activeCatalog?.models ?? []
    const current: ModelChoice[] = []
    const legacy: ModelChoice[] = []
    for (const m of models) {
      if (isLegacyModel(m)) legacy.push(m)
      else current.push(m)
    }
    const useSplit = current.length > 0 && legacy.length > 0
    const stale =
      browsedAgent === value.agent && value.model && !models.some((m) => m.value === value.model)
        ? value.model
        : null
    return {
      currentModels: useSplit ? current : models,
      legacyModels: useSplit ? legacy : [],
      staleModel: stale,
    }
  }, [activeCatalog, browsedAgent, value.agent, value.model])

  const selectedIsLegacy =
    browsedAgent === value.agent && !!value.model && legacyModels.some((m) => m.value === value.model)
  const legacyExpanded = showLegacy || selectedIsLegacy

  const searchMatches = useMemo<SearchMatch[]>(() => {
    if (!searching) return []
    const out: SearchMatch[] = []
    for (const opt of agentOptions) {
      if (agentDisabled && opt.kind !== value.agent) continue
      const cat = opt.kind === value.agent ? (catalog ?? opt.catalog ?? null) : (opt.catalog ?? null)
      const agentName = agentMeta(opt.kind).name.toLowerCase()
      for (const m of cat?.models ?? []) {
        if (
          m.name.toLowerCase().includes(trimmedQuery) ||
          m.value.toLowerCase().includes(trimmedQuery) ||
          (m.description?.toLowerCase().includes(trimmedQuery) ?? false) ||
          agentName.includes(trimmedQuery)
        ) {
          out.push({ agent: opt.kind, value: m.value, name: m.name, catalog: cat })
        }
      }
    }
    return out
  }, [agentDisabled, agentOptions, catalog, searching, trimmedQuery, value.agent])

  const matchedAgents = useMemo(() => new Set(searchMatches.map((m) => m.agent)), [searchMatches])

  const selectModel = (agent: AgentKind, model: string | null, modelCatalog: AgentCatalog | null) => {
    if (disabled) return
    if (agentDisabled && agent !== value.agent) return
    const sameAgent = agent === value.agent
    const nextConfig = sameAgent ? withModel(modelCatalog, value.effort, model) : { model, effort: null }
    onChange({
      agent,
      provider: sameAgent ? value.provider : INHERIT_PROVIDER,
      model: nextConfig.model,
      effort: nextConfig.effort,
    })
    if (searching) {
      setQuery('')
      setBrowsedAgent(agent)
    }
  }

  const effortItems = useMemo(() => {
    if (searching || browsedAgent !== value.agent || !activeCatalog) return []
    const m = modelEfforts(activeCatalog, value.model)
    if (!m?.efforts?.length) return []
    return [
      { value: '', label: t('默认'), disabled },
      ...m.efforts.map((e) => ({
        value: e.value,
        label: t.text({ key: effortName(e.value) }),
        disabled,
      })),
    ]
  }, [activeCatalog, browsedAgent, disabled, searching, value.agent, value.model])

  const providerOptions = useMemo(() => {
    if (!providerView) return []
    const def = machineDefault(providerView, value.agent)
    const defLabel = providerName(providerView, def.provider)
    const out: { value: string; label: string; description?: string; disabled?: boolean }[] = [
      { value: INHERIT_PROVIDER, label: t('使用电脑默认（当前：{name}）', { name: defLabel }) },
      { value: OFFICIAL_PROVIDER, label: OFFICIAL_NAME },
    ]
    for (const p of providerView.providers) {
      const compatible = !!endpointFor(p, value.agent)
      out.push({
        value: p.id,
        label: p.name,
        description: compatible ? undefined : (whyNot(p, value.agent) ?? undefined),
        disabled: !compatible,
      })
    }
    if (!out.some((o) => o.value === value.provider)) {
      out.push({ value: value.provider, label: providerName(providerView, value.provider) })
    }
    return out
  }, [providerView, value.agent, value.provider])

  const providerSummary =
    value.provider !== INHERIT_PROVIDER && providerView
      ? providerName(providerView, value.provider)
      : undefined
  const showFooter = providerView !== undefined || providerDisabledReason != null || refresh != null

  const defaultModelName = activeCatalog?.current ? modelName(activeCatalog, activeCatalog.current) : null
  const isAutoSelected = browsedAgent === value.agent && value.model === null

  return (
    <div className={cx('bot-engine', compact && 'bot-engine--compact', className)}>
      <div className="bot-engine__rail" role="tablist" aria-label={t.text({ key: '选择 Agent' })}>
        {agentOptions.map((opt) => {
          const meta = agentMeta(opt.kind)
          const active = opt.kind === browsedAgent
          const dimmed = !opt.available || !!opt.statusLabel
          const tabDisabled = disabled || (agentDisabled && opt.kind !== value.agent)
          return (
            <button
              key={opt.kind}
              type="button"
              role="tab"
              aria-selected={active}
              data-dimmed={dimmed ? 'true' : undefined}
              disabled={tabDisabled}
              className={cx(
                'bot-engine__agent',
                active && 'bot-engine__agent--active',
                dimmed && 'bot-engine__agent--dimmed',
              )}
              onClick={() => {
                setBrowsedAgent(opt.kind)
                if (searching) setQuery('')
              }}
            >
              <AgentIcon kind={opt.kind} size={18} />
              <span className="bot-engine__agent-name">{meta.name}</span>
              {opt.statusLabel ? <span className="bot-engine__agent-status">{opt.statusLabel}</span> : null}
              {searching && matchedAgents.has(opt.kind) ? (
                <span className="bot-engine__agent-dot" aria-hidden="true" />
              ) : null}
            </button>
          )
        })}
      </div>

      <div className="bot-engine__body">
        <SearchField
          className="bot-engine__search"
          placeholder={t.text({ key: '搜索模型' })}
          value={query}
          onChange={setQuery}
        />

        <div className="bot-engine__list" role="listbox" aria-label={t('模型')}>
          {searching ? (
            searchMatches.length > 0 ? (
              searchMatches.map((item) => {
                const selected = item.agent === value.agent && item.value === value.model
                return (
                  <button
                    key={`${item.agent}:${item.value}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={disabled}
                    className={cx('bot-engine__option', selected && 'bot-engine__option--selected')}
                    onClick={() => selectModel(item.agent, item.value, item.catalog)}
                  >
                    <span className="bot-engine__option-main">
                      <AgentIcon kind={item.agent} size={14} />
                      <span className="bot-engine__option-name">{item.name}</span>
                    </span>
                    <span className="bot-engine__option-meta">{agentMeta(item.agent).name}</span>
                    <span className="bot-engine__check" aria-hidden="true">
                      {selected ? <Icon name="check" size={12} weight={2.2} /> : null}
                    </span>
                  </button>
                )
              })
            ) : (
              <div className="bot-engine__empty">{t.text({ key: '没有匹配的模型' })}</div>
            )
          ) : (
            <>
              <button
                type="button"
                role="option"
                aria-selected={isAutoSelected}
                disabled={disabled}
                className={cx('bot-engine__option', isAutoSelected && 'bot-engine__option--selected')}
                onClick={() => selectModel(browsedAgent, null, activeCatalog)}
              >
                <span className="bot-engine__option-main">
                  <span className="bot-engine__option-name">{t('自动')}</span>
                </span>
                {defaultModelName ? (
                  <span className="bot-engine__option-meta">{defaultModelName}</span>
                ) : null}
                <span className="bot-engine__check" aria-hidden="true">
                  {isAutoSelected ? <Icon name="check" size={12} weight={2.2} /> : null}
                </span>
              </button>

              {currentModels.map((m) => {
                const selected = browsedAgent === value.agent && value.model === m.value
                return (
                  <button
                    key={m.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={disabled}
                    className={cx('bot-engine__option', selected && 'bot-engine__option--selected')}
                    onClick={() => selectModel(browsedAgent, m.value, activeCatalog)}
                  >
                    <span className="bot-engine__option-main">
                      <span className="bot-engine__option-name">{m.name}</span>
                    </span>
                    <span className="bot-engine__check" aria-hidden="true">
                      {selected ? <Icon name="check" size={12} weight={2.2} /> : null}
                    </span>
                  </button>
                )
              })}

              {staleModel ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={true}
                  disabled={disabled}
                  className="bot-engine__option bot-engine__option--selected"
                  onClick={() => selectModel(browsedAgent, staleModel, activeCatalog)}
                >
                  <span className="bot-engine__option-main">
                    <span className="bot-engine__option-name">{staleModel}</span>
                  </span>
                  <span className="bot-engine__check" aria-hidden="true">
                    <Icon name="check" size={12} weight={2.2} />
                  </span>
                </button>
              ) : null}

              {legacyModels.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="bot-engine__legacy-toggle"
                    aria-expanded={legacyExpanded}
                    onClick={() => setShowLegacy((v) => !v)}
                  >
                    <Icon
                      name="chevron-right"
                      size={11}
                      weight={2}
                      className={cx(
                        'bot-engine__legacy-chev',
                        legacyExpanded && 'bot-engine__legacy-chev--open',
                      )}
                    />
                    <span>{t.text({ key: '旧版模型' })}</span>
                    <span className="bot-engine__option-meta">{legacyModels.length}</span>
                  </button>
                  {legacyExpanded
                    ? legacyModels.map((m) => {
                        const selected = browsedAgent === value.agent && value.model === m.value
                        return (
                          <button
                            key={m.value}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            disabled={disabled}
                            className={cx('bot-engine__option', selected && 'bot-engine__option--selected')}
                            onClick={() => selectModel(browsedAgent, m.value, activeCatalog)}
                          >
                            <span className="bot-engine__option-main">
                              <span className="bot-engine__option-name">{m.name}</span>
                            </span>
                            <span className="bot-engine__check" aria-hidden="true">
                              {selected ? <Icon name="check" size={12} weight={2.2} /> : null}
                            </span>
                          </button>
                        )
                      })
                    : null}
                </>
              ) : null}
            </>
          )}
        </div>

        {effortItems.length > 0 ? (
          <div className="bot-engine__effort">
            <span className="bot-engine__effort-label">{t('推理强度')}</span>
            <SegmentedControl
              aria-label={t('推理强度')}
              size="small"
              items={effortItems}
              value={value.effort ?? ''}
              onChange={(next) => {
                if (disabled) return
                onChange({ ...value, effort: next || null })
              }}
            />
          </div>
        ) : null}

        {showFooter ? (
          <div className="bot-engine__footer">
            <Disclosure title={t.text({ key: '供应商与刷新' })} summary={providerSummary}>
              <div className="bot-engine__provider-row">
                {providerDisabledReason ? (
                  <>
                    <PopUpButton
                      aria-label={t('供应商')}
                      value={null}
                      placeholder="--"
                      disabled
                      options={[]}
                    />
                    <span className="bot-engine__provider-reason">{providerDisabledReason}</span>
                  </>
                ) : providerView !== undefined ? (
                  <PopUpButton
                    aria-label={t('供应商')}
                    value={providerView ? value.provider : null}
                    placeholder={t('读取中…')}
                    disabled={disabled || !providerView}
                    options={providerOptions}
                    onChange={(nextProvider) => {
                      if (nextProvider === value.provider) return
                      onChange({ ...value, provider: nextProvider, model: null, effort: null })
                    }}
                  />
                ) : null}
                {refresh ? (
                  <Button size="small" loading={refresh.busy} disabled={disabled} onClick={refresh.run}>
                    {t('刷新模型')}
                  </Button>
                ) : null}
              </div>
            </Disclosure>
          </div>
        ) : null}
      </div>
    </div>
  )
}
