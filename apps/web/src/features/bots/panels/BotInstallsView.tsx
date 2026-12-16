import type {
  BotCapabilitiesDto,
  BotCapabilityItemDto,
  InstallableDto,
  InstallDto,
  SecretNeedDto,
} from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'
import { t } from '../../../i18n'
import { api, errorText } from '../../../lib/api'
import { toastError } from '../../../lib/errors'
import {
  Alert,
  AlertDialog,
  Button,
  Disclosure,
  GroupBox,
  Presence,
  SearchField,
  Spinner,
  Switch,
  Tag,
  toast,
} from '../../../ui'
import { NeedsDialog } from '../../secrets/SecretNeeds'
import { botCapabilitiesApi } from '../capabilitiesApi'

interface BotInstallsViewProps {
  botId: string
  machineId?: string | null
  owner: boolean
  filterInstall: (item: InstallDto) => boolean
  filterInstallable: (item: InstallableDto) => boolean
  filterInherited: (item: BotCapabilityItemDto) => boolean
  emptyText: string
  addLabel: string
  inheritedLabel: (n: number) => string
}

function RouterBotInstallsView(props: BotInstallsViewProps) {
  const navigate = useNavigate()
  return <BotInstallsViewInner {...props} nav={(to) => navigate(to)} />
}

export function BotInstallsView(props: BotInstallsViewProps) {
  const inRouter = useInRouterContext()
  if (inRouter) return <RouterBotInstallsView {...props} />
  return <BotInstallsViewInner {...props} nav={() => {}} />
}

function BotInstallsViewInner({
  botId,
  machineId,
  owner,
  filterInstall,
  filterInstallable,
  filterInherited,
  emptyText,
  addLabel,
  inheritedLabel,
  nav,
}: BotInstallsViewProps & { nav: (to: string) => void }) {
  const [installs, setInstalls] = useState<InstallDto[] | null>(null)
  const [installable, setInstallable] = useState<InstallableDto[] | null>(null)
  const [caps, setCaps] = useState<BotCapabilitiesDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [installableError, setInstallableError] = useState('')
  const [loadingInstallable, setLoadingInstallable] = useState(false)
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<InstallDto | null>(null)
  const [fillingKey, setFillingKey] = useState<string | null>(null)
  const [fillTarget, setFillTarget] = useState<{
    groupId: string
    missing: string[]
    needs: SecretNeedDto[]
  } | null>(null)
  const [notifyingId, setNotifyingId] = useState<string | null>(null)
  const [notifiedIds, setNotifiedIds] = useState<Record<string, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [own, availRes, assembled] = await Promise.all([
        botCapabilitiesApi.listInstalls(botId),
        owner
          ? botCapabilitiesApi.listInstallable(botId).then(
              (data) => ({ data, err: '' }),
              (e) => ({ data: null, err: errorText(e) }),
            )
          : Promise.resolve({ data: [] as InstallableDto[], err: '' }),
        botCapabilitiesApi.getCapabilities(botId).catch(() => null),
      ])
      setInstalls(own.filter(filterInstall))
      if (availRes.data !== null) {
        setInstallable(availRes.data.filter(filterInstallable))
        setInstallableError('')
      } else {
        setInstallable(null)
        setInstallableError(availRes.err)
      }
      setCaps(assembled)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载失败'))
    } finally {
      setLoading(false)
    }
  }, [botId, owner, filterInstall, filterInstallable])

  const reloadInstallable = useCallback(async () => {
    if (!owner) return
    setLoadingInstallable(true)
    setInstallableError('')
    try {
      const avail = await botCapabilitiesApi.listInstallable(botId)
      setInstallable(avail.filter(filterInstallable))
    } catch (e) {
      setInstallableError(errorText(e))
    } finally {
      setLoadingInstallable(false)
    }
  }, [botId, owner, filterInstallable])

  useEffect(() => {
    void load()
  }, [load])

  const installItem = async (item: InstallableDto) => {
    setBusyId(item.id)
    try {
      await botCapabilitiesApi.putInstall(botId, item.id, { enabled: true })
      toast({ type: 'success', message: t('已添加「{name}」', { name: item.title }) })
      setPicking(false)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const toggleItem = async (item: InstallDto, enabled: boolean) => {
    setBusyId(item.listing.id)
    try {
      await botCapabilitiesApi.putInstall(botId, item.listing.id, {
        enabled,
        pinVersionId: item.pinVersionId,
      })
      setInstalls(
        (prev) => prev?.map((x) => (x.listing.id === item.listing.id ? { ...x, enabled } : x)) ?? null,
      )
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const removeItem = async (item: InstallDto) => {
    if (busyId) return
    setBusyId(item.listing.id)
    try {
      await botCapabilitiesApi.deleteInstall(botId, item.listing.id)
      toast({ type: 'success', message: t('已移除「{name}」', { name: item.listing.title }) })
      setRemoving(null)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const openFill = async (item: BotCapabilityItemDto, groupId: string) => {
    const key = itemKeyOf(item)
    if (fillingKey) return
    setFillingKey(key)
    try {
      const needs = await api.get<SecretNeedDto[]>(`/groups/${groupId}/secret-needs`)
      setFillTarget({ groupId, missing: item.missingSecrets, needs })
    } catch (e) {
      toastError(e)
    } finally {
      setFillingKey(null)
    }
  }

  const itemKeyOf = (item: BotCapabilityItemDto) => `${item.pluginId}:${item.blocker ?? 'none'}`

  const targetGroupOf = (item: BotCapabilityItemDto) => {
    if (item.groupId) {
      const found =
        item.groups.find((g) => g.id === item.groupId) ?? caps?.groups.find((g) => g.id === item.groupId)
      return found ?? { id: item.groupId, name: item.groupId }
    }
    return item.groups[0] ?? caps?.groups[0] ?? null
  }

  const notifyOwner = async (item: BotCapabilityItemDto, action: 'notify_trust' | 'notify_connector') => {
    const targetMachineId = item.machineId ?? machineId
    const key = itemKeyOf(item)
    if (!targetMachineId || notifyingId) return
    const target = targetGroupOf(item)
    setNotifyingId(key)
    try {
      await api.post(`/market/${item.pluginId}/readiness/action`, {
        action,
        machineId: targetMachineId,
        scope: target ? 'group' : undefined,
        scopeId: target?.id,
        versionId: item.versionId ?? undefined,
      })
      setNotifiedIds((prev) => ({ ...prev, [key]: true }))
      toast({
        type: 'success',
        message: item.machineOwnerName
          ? t('已提醒 {owner} 处理「{name}」', { owner: item.machineOwnerName, name: item.title })
          : t('已发送提醒，等待电脑主人处理「{name}」', { name: item.title }),
      })
    } catch (e) {
      toastError(e)
    } finally {
      setNotifyingId(null)
    }
  }

  const renderBlockerAction = (item: BotCapabilityItemDto) => {
    const target = targetGroupOf(item)
    const isOwner = item.machineId ? item.ownMachine : owner
    const key = itemKeyOf(item)
    const notified = !!notifiedIds[key]
    const busy = notifyingId === key

    switch (item.action) {
      case 'fill-secret':
        return (
          <Button
            size="small"
            variant="primary"
            loading={fillingKey === key}
            disabled={!!fillingKey}
            onClick={() => {
              if (target) void openFill(item, target.id)
              else nav('/market?tab=installed')
            }}
          >
            {t('去填写')}
          </Button>
        )
      case 'connect-account':
        if (!isOwner && item.machineOwnerName && item.machineId) {
          return (
            <Button
              size="small"
              disabled={notified || busy}
              loading={busy}
              onClick={() => void notifyOwner(item, 'notify_connector')}
            >
              {notified ? t('已提醒') : t('提醒电脑主人')}
            </Button>
          )
        }
        return (
          <Button
            size="small"
            variant="primary"
            onClick={() =>
              nav(
                target
                  ? `/g/${target.id}?connector=${encodeURIComponent(item.pluginId)}`
                  : '/market?scene=connect',
              )
            }
          >
            {t('去连接')}
          </Button>
        )
      case 'trust-machine': {
        const targetMachineId = item.machineId ?? machineId
        if (isOwner) {
          return (
            <Button
              size="small"
              variant="primary"
              onClick={() => nav(targetMachineId ? `/machine/${targetMachineId}?tab=trusts` : '/machines')}
            >
              {t('去授权')}
            </Button>
          )
        }
        return (
          <Button
            size="small"
            disabled={notified || busy}
            loading={busy}
            onClick={() => void notifyOwner(item, 'notify_trust')}
          >
            {notified ? t('已提醒') : t('提醒电脑主人')}
          </Button>
        )
      }
      case 'upgrade-daemon': {
        const targetMachineId = item.machineId ?? machineId
        return (
          <Button
            size="small"
            onClick={() => nav(targetMachineId ? `/machine/${targetMachineId}` : '/machines')}
          >
            {t('查看电脑')}
          </Button>
        )
      }
      default:
        return null
    }
  }

  const ownBlockers = new Map(
    (caps?.unavailable ?? []).filter((c) => c.source === 'bot').map((c) => [c.pluginId, c] as const),
  )
  const inheritedUnavailable = (caps?.unavailable ?? []).filter(
    (c) => c.source !== 'bot' && filterInherited(c),
  )
  const inheritedReady = (caps?.ready ?? []).filter((c) => c.source !== 'bot' && filterInherited(c))
  const inherited = [...inheritedUnavailable, ...inheritedReady]
  const pendingCount = inheritedUnavailable.length

  const needle = query.trim().toLowerCase()
  const candidates = (installable ?? []).filter(
    (x) =>
      !needle ||
      x.title.toLowerCase().includes(needle) ||
      x.name.toLowerCase().includes(needle) ||
      x.description.toLowerCase().includes(needle),
  )

  return (
    <div className="bot-panel">
      {owner ? (
        <div className="bot-panel__toolbar">
          <span />
          <Button size="small" variant="primary" onClick={() => setPicking((v) => !v)}>
            {picking ? t('取消') : addLabel}
          </Button>
        </div>
      ) : null}

      {picking && owner ? (
        <div className="bot-panel__picker">
          <SearchField
            aria-label={t('搜索可添加条目')}
            placeholder={t('搜索可添加条目')}
            value={query}
            onChange={setQuery}
          />
          {installableError ? (
            <Alert
              variant="error"
              title={t('加载失败')}
              description={installableError}
              retrying={loadingInstallable}
              onRetry={() => void reloadInstallable()}
            />
          ) : loadingInstallable && !installable ? (
            <div className="bot-panel__center">
              <Spinner />
            </div>
          ) : !candidates.length ? (
            <div className="bot-panel__empty">{t('没有可添加的条目')}</div>
          ) : (
            <GroupBox>
              {candidates.map((item) => (
                <div key={item.id} className="bot-cap-row">
                  <div className="bot-cap-row__main">
                    <span className="bot-cap-row__title">{item.title}</span>
                    {item.description ? (
                      <span className="bot-cap-row__excerpt">{item.description}</span>
                    ) : null}
                  </div>
                  <div className="bot-cap-row__actions">
                    <Button
                      size="small"
                      variant="primary"
                      disabled={busyId === item.id || item.nameTaken}
                      loading={busyId === item.id}
                      onClick={() => void installItem(item)}
                    >
                      {t('添加')}
                    </Button>
                  </div>
                </div>
              ))}
            </GroupBox>
          )}
        </div>
      ) : null}

      {error ? (
        <Alert
          variant="error"
          title={t('加载失败')}
          description={error}
          retrying={loading}
          onRetry={() => void load()}
        />
      ) : loading && !installs ? (
        <div className="bot-panel__center">
          <Spinner />
        </div>
      ) : !installs?.length ? (
        <div className="bot-panel__empty">{emptyText}</div>
      ) : (
        <GroupBox>
          {installs.map((item) => {
            const blocker = ownBlockers.get(item.listing.id)
            const blockerAction = blocker ? renderBlockerAction(blocker) : null
            return (
              <div key={item.listing.id} className="bot-cap-row">
                <div className="bot-cap-row__main">
                  <div className="bot-cap-row__head">
                    <span className="bot-cap-row__title">{item.listing.title}</span>
                    {item.listing.status === 'banned' ? <Tag tone="red">{t('已封禁')}</Tag> : null}
                    {blocker ? (
                      <Tag tone={blocker.action === 'none' ? 'gray' : 'orange'}>
                        {blocker.reasonLabel || blocker.statusLabel || t('待处理')}
                      </Tag>
                    ) : null}
                  </div>
                  {blocker?.reason ? (
                    <span className="bot-cap-row__reason">{blocker.reason}</span>
                  ) : item.listing.description ? (
                    <span className="bot-cap-row__excerpt">{item.listing.description}</span>
                  ) : null}
                </div>
                {owner || blockerAction ? (
                  <div className="bot-cap-row__actions">
                    {blockerAction}
                    {owner ? (
                      <>
                        <Switch
                          aria-label={item.listing.title}
                          checked={item.enabled}
                          loading={busyId === item.listing.id}
                          disabled={busyId === item.listing.id}
                          onChange={(next) => void toggleItem(item, next)}
                        />
                        <Button
                          size="small"
                          variant="plain"
                          disabled={busyId === item.listing.id}
                          onClick={() => setRemoving(item)}
                        >
                          {t('移除')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </GroupBox>
      )}

      {inherited.length > 0 ? (
        <Disclosure
          title={inheritedLabel(inherited.length)}
          summary={
            pendingCount > 0 ? <Tag tone="orange">{t('待处理 {n}', { n: pendingCount })}</Tag> : undefined
          }
          defaultOpen={pendingCount > 0}
        >
          <GroupBox>
            {inherited.map((item) => {
              const blockerAction = item.blocker ? renderBlockerAction(item) : null
              return (
                <div
                  key={`${item.source}:${item.pluginId}:${item.blocker ?? 'ready'}`}
                  className="bot-cap-row"
                >
                  <div className="bot-cap-row__main">
                    <div className="bot-cap-row__head">
                      <span className="bot-cap-row__title">{item.title}</span>
                      <Tag tone="gray">{item.sourceLabel}</Tag>
                      {item.blocker ? (
                        <Tag tone={item.action === 'none' ? 'gray' : 'orange'}>
                          {item.reasonLabel || item.statusLabel || t('待处理')}
                        </Tag>
                      ) : null}
                    </div>
                    {item.reason ? (
                      <span className="bot-cap-row__reason">{item.reason}</span>
                    ) : item.description ? (
                      <span className="bot-cap-row__excerpt">{item.description}</span>
                    ) : null}
                  </div>
                  {blockerAction ? <div className="bot-cap-row__actions">{blockerAction}</div> : null}
                </div>
              )
            })}
          </GroupBox>
        </Disclosure>
      ) : null}

      <AlertDialog
        open={!!removing}
        title={t('要移除「{name}」吗？', { name: removing?.listing.title ?? '' })}
        message={t('移除后该 Bot 下一轮运行起不再使用它。')}
        onClose={() => {
          if (!removing || busyId !== removing.listing.id) setRemoving(null)
        }}
        actions={[
          {
            label: t('取消'),
            disabled: !!removing && busyId === removing.listing.id,
            onClick: () => setRemoving(null),
          },
          {
            label: t('移除'),
            variant: 'destructive',
            loading: !!removing && busyId === removing.listing.id,
            disabled: !!removing && busyId === removing.listing.id,
            onClick: () => {
              if (removing) void removeItem(removing)
            },
          },
        ]}
      />
      <Presence>
        {fillTarget ? (
          <NeedsDialog
            groupId={fillTarget.groupId}
            needs={
              fillTarget.missing.length &&
              fillTarget.needs.some((n) => fillTarget.missing.includes(n.spec.name))
                ? fillTarget.needs.filter((n) => fillTarget.missing.includes(n.spec.name))
                : fillTarget.needs
            }
            onDone={() => {
              setFillTarget(null)
              void load()
            }}
            onClose={() => setFillTarget(null)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
