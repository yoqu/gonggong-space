import {
  AGENT_META,
  type BotDto,
  type FeishuAppView,
  type MachineDto,
  type UserBriefDto,
  type UserDto,
} from '@gonggong/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import {
  AgentIcon,
  Alert,
  Button,
  DiscardChangesDialog,
  GroupBox,
  GroupRow,
  Icon,
  type IconName,
  PopUpButton,
  Presence,
  Switch,
  toast,
} from '../../ui'
import { FeishuAppForm } from '../feishu/FeishuAppForm'
import { feishuAppState } from '../feishu/FeishuAppTag'
import { providerBlocked } from '../machines/providers'
import type { AccessFocus } from './accessScope'
import { BotAvatar } from './avatars'
import { botEngineSummary } from './BotEnginePicker'
import { useMachineProviders } from './BotProvider'
import { BotShares } from './BotShares'
import { DeleteBotDialog } from './DeleteBotDialog'
import {
  agentCliVersion,
  agentOutdated,
  agentsUndetected,
  agentUnavailableText,
  botStateText,
  botsApi,
  confirmBot,
} from './model'
import { accessSummary, BotAccessPanel } from './panels/BotAccessPanel'
import { BotAdvancedPanel } from './panels/BotAdvancedPanel'
import { BotConnectorsPanel } from './panels/BotConnectorsPanel'
import { BotEnginePanel } from './panels/BotEnginePanel'
import { BotIdentityPanel } from './panels/BotIdentityPanel'
import { BotMemoryPanel } from './panels/BotMemoryPanel'
import { BotSchedulePanel, INACTIVITY_OPTIONS, memoryScheduleSummary } from './panels/BotSchedulePanel'
import { BotSkillsPanel } from './panels/BotSkillsPanel'
import { BotSoulPanel } from './panels/BotSoulPanel'
import { BotToolsPanel } from './panels/BotToolsPanel'
import './bot-settings.css'
import './bots.css'

export type BotTab = 'basic' | 'run' | 'access' | 'advanced' | 'feishu' | 'share'

export type BotSettingsPanel =
  | 'identity'
  | 'engine'
  | 'schedule'
  | 'soul'
  | 'memory'
  | 'connectors'
  | 'access'
  | 'tools'
  | 'skills'
  | 'feishu'
  | 'share'
  | 'advanced'

function tabToPanel(tab?: BotTab): BotSettingsPanel | null {
  switch (tab) {
    case 'run':
      return 'engine'
    case 'access':
      return 'access'
    case 'advanced':
      return 'advanced'
    case 'feishu':
      return 'feishu'
    case 'share':
      return 'share'
    default:
      return null
  }
}

const SPLIT_MEDIA = '(min-width: 960px)'

/** True when desktop split layout is requested and the viewport is wide enough for macOS System Settings two-pane mode. */
function useSplitLayout(enabled: boolean): boolean {
  const [wide, setWide] = useState(() =>
    enabled && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(SPLIT_MEDIA).matches
      : false,
  )
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      setWide(false)
      return
    }
    const mq = window.matchMedia(SPLIT_MEDIA)
    setWide(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setWide(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [enabled])
  return enabled && wide
}

function soulPreview(prompt: string): string {
  const first = prompt
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
  if (!first) return t('未设置')
  return first.length > 24 ? `${first.slice(0, 24)}…` : first
}

function warning(bot: BotDto, userName: (id: string) => string, machine: MachineDto | undefined) {
  const agent = AGENT_META[bot.agentKind].name
  if (bot.presence === 'pending_confirm')
    return {
      title: t('等待 {owner} 确认', { owner: bot.ownerName }),
      desc: t('{creator} 为 {owner} 创建并绑定到 {machine}。电脑主人在通知或 Bot 详情中确认后才能使用。', {
        creator: userName(bot.createdBy),
        owner: bot.ownerName,
        machine: bot.machineName ?? '',
      }),
    }
  if (bot.presence === 'pending_bind')
    return {
      title: t('待绑定'),
      desc: t('{owner} 绑定第一台电脑并上报 {agent} 后会自动绑定；此前还不能被触发。', {
        owner: bot.ownerName,
        agent,
      }),
    }
  if (bot.presence === 'agent_missing') {
    const undetected = !!machine && agentsUndetected(machine)
    return {
      title: undetected ? t('{agent} 待检测', { agent }) : t('{agent} 未安装', { agent }),
      desc: agentUnavailableText(machine, agent, machine?.name ?? bot.machineName ?? ''),
    }
  }
  if (agentOutdated(bot))
    return {
      title: t('{agent} 版本过低', { agent }),
      desc: t('{machine} 上的 {cli} 低于需要的 {min}，可能无法正常运行，请升级。', {
        machine: bot.machineName ?? '',
        cli: agentCliVersion(bot),
        min: bot.agentMinVersion ?? '',
      }),
    }
  return null
}

/** Why the Bot cannot run yet; its owner confirms a Bot someone else created for them right here. */
export function BotWarning({ bot, users, owner }: { bot: BotDto; users: UserBriefDto[]; owner: boolean }) {
  const machine = useWorkspace((s) => s.machines.find((m) => m.id === bot.machineId))
  const [confirming, setConfirming] = useState(false)
  const warn = warning(bot, (id) => users.find((u) => u.id === id)?.name ?? '--', machine)
  if (!warn) return null
  const onConfirm = async () => {
    if (confirming) return
    setConfirming(true)
    try {
      await confirmBot(bot.id)
    } finally {
      setConfirming(false)
    }
  }
  return (
    <Alert variant="warning" title={warn.title} description={warn.desc}>
      {bot.presence === 'pending_confirm' && owner ? (
        <div className="bots-detail__confirm">
          <Button
            variant="primary"
            loading={confirming}
            disabled={confirming}
            onClick={() => void onConfirm()}
          >
            {t('确认')}
          </Button>
        </div>
      ) : null}
    </Alert>
  )
}

/**
 * macOS inset-grouped Bot settings with in-panel drill-down navigation.
 * Shared across BotPage, BotDialog, and BotsAdminPage.
 */
export function BotDetail({
  bot: propBot,
  me,
  users,
  plain,
  layout = 'drilldown',
  tab: initialTab = 'basic',
  groupId,
  focus,
  onDirtyChange,
  onChanged,
}: {
  bot: BotDto
  me: UserDto
  users: UserBriefDto[]
  /** Embedded in a dialog or BotPage: no panel chrome. */
  plain?: boolean
  /** Desktop split view (macOS System Settings sidebar + content) vs compact drill-down stack. */
  layout?: 'split' | 'drilldown'
  tab?: BotTab
  groupId?: string
  focus?: AccessFocus
  onDirtyChange?: (dirty: boolean) => void
  onChanged?: () => void
}) {
  const [bot, setBot] = useState(propBot)
  useEffect(() => {
    setBot(propBot)
  }, [propBot])

  const owner = me.id === bot.ownerId
  const canEdit = owner || me.role === 'sysadmin'
  const machine = useWorkspace((s) => s.machines.find((m) => m.id === bot.machineId))
  const providerReason = providerBlocked(me.id, bot.ownerId, machine)
  const [providerView] = useMachineProviders(bot.machineId, !!providerReason)
  const feishuReq = useGet<FeishuAppView>(canEdit ? `/bots/${bot.id}/feishu` : null)
  const feishu = feishuReq.data
  const feishuState = feishuAppState(feishu?.app ?? null)
  const feishuReady = feishu?.app?.status === 'connected' && feishu.app.review === 'approved'

  const splitActive = useSplitLayout(layout === 'split')
  const [panel, setPanel] = useState<BotSettingsPanel | null>(() => tabToPanel(initialTab))
  const [panelDirty, setPanelDirty] = useState(false)
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null)
  const [savingInline, setSavingInline] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const lastRowRef = useRef<BotSettingsPanel | null>(null)
  const scrollTopRef = useRef(0)

  const handleDirtyChange = useCallback(
    (d: boolean) => {
      setPanelDirty(d)
      onDirtyChange?.(d)
    },
    [onDirtyChange],
  )

  const handleChanged = useCallback(() => {
    const latest = useWorkspace.getState().bots.find((b) => b.id === propBot.id)
    if (latest) setBot(latest)
    handleDirtyChange(false)
    onChanged?.()
  }, [propBot.id, handleDirtyChange, onChanged])

  useEffect(() => {
    setPanel(tabToPanel(initialTab))
  }, [initialTab])

  const activeSplitPanel: BotSettingsPanel = panel ?? 'engine'

  const selectSplitPanel = (next: BotSettingsPanel) => {
    if (next === activeSplitPanel) return
    const go = () => {
      handleDirtyChange(false)
      setPanel(next)
    }
    if (panelDirty) {
      setPendingNav(() => go)
      return
    }
    go()
  }

  const openPanel = (next: BotSettingsPanel) => {
    lastRowRef.current = next
    scrollTopRef.current = rootRef.current?.scrollTop ?? 0
    setPanel(next)
  }

  const goBack = () => {
    const go = () => {
      const target = lastRowRef.current
      handleDirtyChange(false)
      setPanel(null)
      requestAnimationFrame(() => {
        if (rootRef.current) rootRef.current.scrollTop = scrollTopRef.current
        if (target) {
          const el = rootRef.current?.querySelector<HTMLElement>(
            `button.bot-settings-row--${target}, .bot-settings-row--${target} .ui-group__main`,
          )
          el?.focus()
        }
      })
    }
    if (panelDirty) {
      setPendingNav(() => go)
      return
    }
    go()
  }

  const toggleMemoryMaintenance = async (enabled: boolean) => {
    if (!canEdit || savingInline) return
    setSavingInline(true)
    try {
      await botsApi.update(bot.id, { memoryMaintenanceEnabled: enabled })
      toast({ type: 'success', message: enabled ? t('已开启记忆维护') : t('已关闭记忆维护') })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setSavingInline(false)
    }
  }

  const updateInactivity = async (raw: string) => {
    const days = Number(raw)
    if (!canEdit || savingInline || Number.isNaN(days) || days === bot.inactivityDays) return
    setSavingInline(true)
    try {
      await botsApi.update(bot.id, { inactivityDays: days })
      toast({ type: 'success', message: t('{name} 已保存', { name: bot.name }) })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setSavingInline(false)
    }
  }

  const PANEL_TITLE: Record<BotSettingsPanel, string> = {
    identity: t('身份'),
    engine: t('模型'),
    schedule: t('记忆维护'),
    soul: t('灵魂'),
    memory: t('记忆'),
    connectors: t('连接器'),
    access: t('谁可以提问'),
    tools: t('工具'),
    skills: t('技能'),
    feishu: t('飞书应用'),
    share: t('共享'),
    advanced: t('高级'),
  }

  const renderPanel = (active: BotSettingsPanel) => {
    switch (active) {
      case 'identity':
        return (
          <BotIdentityPanel
            bot={bot}
            canEdit={canEdit}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
      case 'engine':
        return (
          <BotEnginePanel
            bot={bot}
            owner={owner}
            canEdit={canEdit}
            machine={machine}
            providerView={providerView}
            providerBlockedReason={providerReason}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
      case 'schedule':
        return (
          <BotSchedulePanel
            bot={bot}
            canEdit={canEdit}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
      case 'soul':
        return (
          <BotSoulPanel
            bot={bot}
            canEdit={canEdit}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
      case 'memory':
        return <BotMemoryPanel botId={bot.id} canEdit={canEdit} onDirtyChange={handleDirtyChange} />
      case 'connectors':
        return <BotConnectorsPanel botId={bot.id} machineId={bot.machineId} owner={owner} />
      case 'access':
        return (
          <BotAccessPanel
            bot={bot}
            me={me}
            users={users}
            machine={machine}
            groupId={groupId}
            focus={focus}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
      case 'tools':
        return <BotToolsPanel botId={bot.id} owner={owner} onDirtyChange={handleDirtyChange} />
      case 'skills':
        return <BotSkillsPanel botId={bot.id} machineId={bot.machineId} owner={owner} />
      case 'feishu':
        return (
          <FeishuAppForm
            path={`/bots/${bot.id}/feishu`}
            removeLabel={t('移除飞书应用')}
            onChange={feishuReq.reload}
            onDirtyChange={handleDirtyChange}
          />
        )
      case 'share':
        return <BotShares bot={bot} users={users} />
      case 'advanced':
        return (
          <BotAdvancedPanel
            bot={bot}
            owner={owner}
            canEdit={canEdit}
            machine={machine}
            providerView={providerView}
            providerBlockedReason={providerReason}
            onDirtyChange={handleDirtyChange}
            onChanged={handleChanged}
          />
        )
    }
  }

  const engineText = botEngineSummary({
    agent: bot.agentKind,
    catalog: bot.catalog,
    model: bot.model,
    effort: bot.effort,
  })

  const PANEL_META: Partial<Record<BotSettingsPanel, string>> = {
    identity: botStateText(bot),
    engine: engineText,
    schedule: memoryScheduleSummary(bot),
    memory: bot.memoryCount > 0 ? t('{n} 个文件', { n: bot.memoryCount }) : undefined,
    connectors: bot.connectorCount > 0 ? t('{n} 个', { n: bot.connectorCount }) : undefined,
    access: accessSummary(bot),
    tools: bot.mcpCount > 0 ? t('{n} 个', { n: bot.mcpCount }) : undefined,
    skills: bot.skillCount > 0 ? t('{n} 个', { n: bot.skillCount }) : undefined,
    feishu: feishuState.label,
    share: bot.sharedWith.length ? t('{n} 人', { n: bot.sharedWith.length }) : undefined,
    advanced: bot.machineName ?? undefined,
  }

  type NavTone = 'blue' | 'purple' | 'orange' | 'green' | 'teal' | 'gray'
  interface NavItem {
    id: BotSettingsPanel
    label: string
    icon?: IconName
    tone: NavTone
    badge?: string
    dot?: boolean
  }

  const navGroups: { title?: string; items: NavItem[] }[] = [
    {
      items: [
        { id: 'engine', label: t('模型'), tone: 'blue' },
        { id: 'soul', label: t('灵魂'), icon: 'sparkle', tone: 'purple' },
        {
          id: 'memory',
          label: t('记忆'),
          icon: 'doc-text',
          tone: 'orange',
          badge: bot.memoryCount > 0 ? String(bot.memoryCount) : undefined,
        },
        {
          id: 'schedule',
          label: t('记忆维护'),
          icon: 'clock',
          tone: 'green',
          dot: bot.memoryMaintenanceEnabled,
        },
      ],
    },
    {
      title: t('访问权限'),
      items: [
        {
          id: 'connectors',
          label: t('连接器'),
          icon: 'plug',
          tone: 'teal',
          badge: bot.connectorCount > 0 ? String(bot.connectorCount) : undefined,
        },
        { id: 'access', label: t('谁可以提问'), icon: 'person-2', tone: 'blue' },
        {
          id: 'tools',
          label: t('工具'),
          icon: 'terminal',
          tone: 'gray',
          badge: bot.mcpCount > 0 ? String(bot.mcpCount) : undefined,
        },
        {
          id: 'skills',
          label: t('技能'),
          icon: 'star',
          tone: 'orange',
          badge: bot.skillCount > 0 ? String(bot.skillCount) : undefined,
        },
      ],
    },
    {
      title: t('运行与高级'),
      items: [
        ...(canEdit
          ? [
              {
                id: 'feishu' as const,
                label: t('飞书应用'),
                icon: 'message' as const,
                tone: 'blue' as const,
                dot: feishuReady,
              },
              {
                id: 'share' as const,
                label: t('共享'),
                icon: 'share' as const,
                tone: 'green' as const,
                badge: bot.sharedWith.length ? String(bot.sharedWith.length) : undefined,
              },
            ]
          : []),
        { id: 'advanced', label: t('高级'), icon: 'slider-horizontal', tone: 'gray' },
      ],
    },
  ]

  return (
    <aside
      ref={rootRef}
      className={cx('bots-detail', plain && 'bots-detail--plain', splitActive && 'bots-detail--split')}
      aria-label={t('Bot 详情')}
    >
      <BotWarning bot={bot} users={users} owner={owner} />

      {splitActive ? (
        <div className="bot-settings-split">
          <nav className="bot-settings-nav" aria-label={t('Bot 设置导航')}>
            <button
              type="button"
              className={cx(
                'bot-settings-nav__profile',
                'bot-settings-row--identity',
                activeSplitPanel === 'identity' && 'is-active',
              )}
              aria-current={activeSplitPanel === 'identity' ? 'page' : undefined}
              onClick={() => selectSplitPanel('identity')}
            >
              <BotAvatar id={bot.id} name={bot.name} size={34} />
              <span className="bot-settings-nav__profile-text">
                <span className="bot-settings-nav__profile-name">{bot.name}</span>
                <span className="bot-settings-nav__profile-sub">{botStateText(bot)}</span>
              </span>
            </button>

            {navGroups.map((group, idx) => (
              <div key={group.title ?? idx} className="bot-settings-nav__group">
                {group.title ? <div className="bot-settings-nav__group-title">{group.title}</div> : null}
                {group.items.map((item) => {
                  const active = activeSplitPanel === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={cx(
                        'bot-settings-nav__item',
                        `bot-settings-row--${item.id}`,
                        active && 'is-active',
                      )}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => selectSplitPanel(item.id)}
                    >
                      <span className={cx('bot-settings-nav__icon', `bot-settings-nav__icon--${item.tone}`)}>
                        {item.id === 'engine' ? (
                          <AgentIcon kind={bot.agentKind} size={14} />
                        ) : item.icon ? (
                          <Icon name={item.icon} size={13} />
                        ) : null}
                      </span>
                      <span className="bot-settings-nav__label">{item.label}</span>
                      {item.badge ? <span className="bot-settings-nav__badge">{item.badge}</span> : null}
                      {item.dot ? <span className="bot-settings-nav__dot" aria-hidden="true" /> : null}
                    </button>
                  )
                })}
              </div>
            ))}

            {canEdit ? (
              <div className="bot-settings-nav__footer">
                <button type="button" className="bot-settings-nav__danger" onClick={() => setDeleting(true)}>
                  {t('删除 Bot')}
                </button>
              </div>
            ) : null}
          </nav>

          <div className="bot-settings-pane" key={activeSplitPanel}>
            <div className="bot-settings-pane__head">
              <h2 className="bot-settings-pane__title">{PANEL_TITLE[activeSplitPanel]}</h2>
              {PANEL_META[activeSplitPanel] ? (
                <span className="bot-settings-pane__meta">{PANEL_META[activeSplitPanel]}</span>
              ) : null}
            </div>
            <div className="bot-settings-pane__body">{renderPanel(activeSplitPanel)}</div>
          </div>
        </div>
      ) : panel ? (
        <div className="bot-settings">
          <div className="bot-settings__drill-head">
            <button type="button" className="bot-settings__back" onClick={goBack}>
              <Icon name="chevron-left" size={14} weight={1.8} />
              <span>{t('返回')}</span>
            </button>
            <h2 className="bot-settings__drill-title">{PANEL_TITLE[panel]}</h2>
          </div>
          {renderPanel(panel)}
        </div>
      ) : (
        <div className="bot-settings">
          <section className="bot-settings__section">
            <GroupBox>
              <GroupRow
                className="bot-settings-row--identity"
                icon={<BotAvatar id={bot.id} name={bot.name} size={22} />}
                label={bot.name}
                value={botStateText(bot)}
                onClick={() => openPanel('identity')}
              />
              <GroupRow
                className="bot-settings-row--engine"
                icon={<AgentIcon kind={bot.agentKind} size={16} />}
                label={t('模型')}
                value={botEngineSummary({
                  agent: bot.agentKind,
                  catalog: bot.catalog,
                  model: bot.model,
                  effort: bot.effort,
                })}
                wideValue
                onClick={() => openPanel('engine')}
              />
            </GroupBox>
          </section>

          <section className="bot-settings__section">
            <h3 className="bot-settings__section-title">{t('计划#schedule')}</h3>
            <GroupBox>
              <GroupRow
                className="bot-settings-row--schedule"
                icon="clock"
                label={t('记忆维护')}
                value={memoryScheduleSummary(bot)}
                onClick={() => openPanel('schedule')}
              >
                <Switch
                  aria-label={t('记忆维护')}
                  checked={bot.memoryMaintenanceEnabled}
                  loading={savingInline}
                  disabled={!canEdit || savingInline}
                  onChange={(next) => void toggleMemoryMaintenance(next)}
                />
              </GroupRow>
            </GroupBox>
          </section>

          <section className="bot-settings__section">
            <h3 className="bot-settings__section-title">{t('事项')}</h3>
            <GroupBox>
              <GroupRow icon="calendar" label={t('多久算长期无活动')}>
                <PopUpButton
                  aria-label={t('多久算长期无活动')}
                  value={String(bot.inactivityDays)}
                  disabled={!canEdit || savingInline}
                  options={INACTIVITY_OPTIONS}
                  onChange={(v) => void updateInactivity(v)}
                />
              </GroupRow>
            </GroupBox>
          </section>

          <section className="bot-settings__section">
            <h3 className="bot-settings__section-title">{t('灵魂与记忆')}</h3>
            <GroupBox>
              <GroupRow
                className="bot-settings-row--soul"
                icon="sparkle"
                label={t('灵魂')}
                value={soulPreview(bot.systemPrompt)}
                onClick={() => openPanel('soul')}
              />
              <GroupRow
                className="bot-settings-row--memory"
                icon="doc-text"
                label={t('记忆')}
                value={bot.memoryCount > 0 ? t('{n} 个文件', { n: bot.memoryCount }) : t('无')}
                onClick={() => openPanel('memory')}
              />
            </GroupBox>
          </section>

          <section className="bot-settings__section">
            <h3 className="bot-settings__section-title">{t('访问权限')}</h3>
            <GroupBox>
              <GroupRow
                className="bot-settings-row--connectors"
                icon="plug"
                label={t('连接器')}
                value={bot.connectorCount > 0 ? t('{n} 个', { n: bot.connectorCount }) : t('无')}
                onClick={() => openPanel('connectors')}
              />
              <GroupRow
                className="bot-settings-row--access"
                icon="person-2"
                label={t('谁可以提问')}
                value={accessSummary(bot)}
                onClick={() => openPanel('access')}
              />
              <GroupRow
                className="bot-settings-row--tools"
                icon="terminal"
                label={t('工具')}
                value={bot.mcpCount > 0 ? t('{n} 个', { n: bot.mcpCount }) : t('无')}
                onClick={() => openPanel('tools')}
              />
              <GroupRow
                className="bot-settings-row--skills"
                icon="star"
                label={t('技能')}
                value={bot.skillCount > 0 ? t('{n} 个', { n: bot.skillCount }) : t('无')}
                onClick={() => openPanel('skills')}
              />
            </GroupBox>
          </section>

          <section className="bot-settings__section">
            <h3 className="bot-settings__section-title">{t('运行与高级')}</h3>
            <GroupBox>
              {canEdit ? (
                <GroupRow
                  className="bot-settings-row--feishu"
                  icon="message"
                  label={t('飞书应用')}
                  value={feishuState.label}
                  onClick={() => openPanel('feishu')}
                />
              ) : null}
              {canEdit ? (
                <GroupRow
                  className="bot-settings-row--share"
                  icon="share"
                  label={t('共享')}
                  value={bot.sharedWith.length ? t('{n} 人', { n: bot.sharedWith.length }) : t('未共享')}
                  onClick={() => openPanel('share')}
                />
              ) : null}
              <GroupRow
                className="bot-settings-row--advanced"
                icon="slider-horizontal"
                label={t('高级')}
                value={bot.machineName ?? t('未绑定')}
                onClick={() => openPanel('advanced')}
              />
            </GroupBox>
          </section>

          {canEdit ? (
            <section className="bot-settings__section">
              <GroupBox>
                <GroupRow destructive label={t('删除 Bot')} onClick={() => setDeleting(true)} />
              </GroupBox>
            </section>
          ) : null}
        </div>
      )}

      <Presence>
        {deleting ? (
          <DeleteBotDialog
            bot={bot}
            onDone={() => {
              setDeleting(false)
              handleChanged()
            }}
            onClose={() => setDeleting(false)}
          />
        ) : null}
      </Presence>
      <DiscardChangesDialog
        open={!!pendingNav}
        onCancel={() => setPendingNav(null)}
        onDiscard={() => {
          const fn = pendingNav
          setPendingNav(null)
          fn?.()
        }}
      />
    </aside>
  )
}
