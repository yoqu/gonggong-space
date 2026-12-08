import type { BotCapabilitiesDto, BotCapabilityItemDto, InstallableDto, InstallDto } from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { Alert, Button, Disclosure, GroupBox, SearchField, Spinner, Switch, Tag, toast } from '../../../ui'
import { botCapabilitiesApi } from '../capabilitiesApi'

export function BotInstallsView({
  botId,
  owner,
  filterInstall,
  filterInstallable,
  filterInherited,
  emptyText,
  addLabel,
  inheritedLabel,
}: {
  botId: string
  owner: boolean
  filterInstall: (item: InstallDto) => boolean
  filterInstallable: (item: InstallableDto) => boolean
  filterInherited: (item: BotCapabilityItemDto) => boolean
  emptyText: string
  addLabel: string
  inheritedLabel: (n: number) => string
}) {
  const [installs, setInstalls] = useState<InstallDto[] | null>(null)
  const [installable, setInstallable] = useState<InstallableDto[] | null>(null)
  const [caps, setCaps] = useState<BotCapabilitiesDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [own, avail, assembled] = await Promise.all([
        botCapabilitiesApi.listInstalls(botId),
        owner ? botCapabilitiesApi.listInstallable(botId).catch(() => []) : Promise.resolve([]),
        botCapabilitiesApi.getCapabilities(botId).catch(() => null),
      ])
      setInstalls(own.filter(filterInstall))
      setInstallable(avail.filter(filterInstallable))
      setCaps(assembled)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载失败'))
    } finally {
      setLoading(false)
    }
  }, [botId, owner, filterInstall, filterInstallable])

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
    setBusyId(item.listing.id)
    try {
      await botCapabilitiesApi.deleteInstall(botId, item.listing.id)
      toast({ type: 'success', message: t('已移除「{name}」', { name: item.listing.title }) })
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId(null)
    }
  }

  const inherited = caps
    ? [...caps.ready, ...caps.unavailable].filter((c) => c.source !== 'bot' && filterInherited(c))
    : []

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
          {!candidates.length ? (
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
        <Alert variant="error" title={t('加载失败')} description={error} onRetry={() => void load()} />
      ) : loading && !installs ? (
        <div className="bot-panel__center">
          <Spinner />
        </div>
      ) : !installs?.length ? (
        <div className="bot-panel__empty">{emptyText}</div>
      ) : (
        <GroupBox>
          {installs.map((item) => (
            <div key={item.listing.id} className="bot-cap-row">
              <div className="bot-cap-row__main">
                <div className="bot-cap-row__head">
                  <span className="bot-cap-row__title">{item.listing.title}</span>
                  {item.listing.status === 'banned' ? <Tag tone="red">{t('已封禁')}</Tag> : null}
                </div>
                {item.listing.description ? (
                  <span className="bot-cap-row__excerpt">{item.listing.description}</span>
                ) : null}
              </div>
              {owner ? (
                <div className="bot-cap-row__actions">
                  <Switch
                    aria-label={item.listing.title}
                    checked={item.enabled}
                    disabled={busyId === item.listing.id}
                    onChange={(next) => void toggleItem(item, next)}
                  />
                  <Button
                    size="small"
                    variant="plain"
                    disabled={busyId === item.listing.id}
                    onClick={() => void removeItem(item)}
                  >
                    {t('移除')}
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </GroupBox>
      )}

      {inherited.length > 0 ? (
        <Disclosure title={inheritedLabel(inherited.length)}>
          <GroupBox>
            {inherited.map((item) => (
              <div key={`${item.source}:${item.pluginId}`} className="bot-cap-row">
                <div className="bot-cap-row__main">
                  <div className="bot-cap-row__head">
                    <span className="bot-cap-row__title">{item.title}</span>
                    <Tag tone="gray">{item.sourceLabel}</Tag>
                  </div>
                  {item.description ? <span className="bot-cap-row__excerpt">{item.description}</span> : null}
                </div>
              </div>
            ))}
          </GroupBox>
        </Disclosure>
      ) : null}
    </div>
  )
}
