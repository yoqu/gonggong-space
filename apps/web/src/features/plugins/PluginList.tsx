import type {
  ConnectorDto,
  PluginListAction,
  PluginListDto,
  PluginListItem,
  PluginListSource,
  SecretNeedDto,
} from '@gonggong/protocol'
import { useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  EmptyState,
  GroupBox,
  GroupRow,
  Icon,
  MenuButton,
  NoPluginsArt,
  Presence,
  Spinner,
  Switch,
  Tag,
} from '../../ui'
import { SkillEditorDialog, SkillHistoryDialog } from '../config/SkillLayer'
import { ConnectorDialog } from '../connectors/ConnectorDialog'
import { connectorStatus, needsConnect } from '../connectors/ConnectorStatus'
import { loadConnectors, useConnectors } from '../connectors/store'
import { actionable, NeedsDialog } from '../secrets/SecretNeeds'
import { previewUrl } from './model'
import { PluginTile } from './PluginTile'
import { PluginUploadDialog } from './PluginUpload'
import { loadPlugins } from './store'
import './plugins.css'

const SOURCE: Record<PluginListSource, string | null> = {
  official: t('官方'),
  team: t('团队'),
  market: t('市场'),
  own: null,
}

const ACTION: Record<PluginListAction, string> = {
  upgrade: t('升级到最新版本'),
  detail: t('查看详情'),
  edit: t('编辑'),
  history: t('历史版本'),
  remove: t('移除'),
  delete: t('删除'),
}

/** 不支持：A、B（需升级客户端）, folding past three. */
export function unsupportedText(u: PluginListItem['unsupported']) {
  const names = u.map((b) => (b.reason === 'daemon' ? t('{name}（需升级客户端）', { name: b.name }) : b.name))
  const shown = names.slice(0, 3).join(t('、'))
  return names.length > 3
    ? t('不支持：{names} 等 {n} 个 Bot', { names: shown, n: names.length })
    : t('不支持：{names}', { names: shown })
}

type Busy = { key: string } | null

type Props = {
  base: string
  /** In a group: connectors' accounts and members' secrets. */
  groupId?: string
  readOnly: boolean
  /** Leaves the dialog for another page once any draft is dropped. */
  onLeave: (go: () => void) => void
  onOpenReviews?: () => void
  onOpenCredentials?: () => void
}

/** In-app navigation under a Router (keeps the page's state), a page load otherwise. */
export function PluginList(props: Props) {
  return useInRouterContext() ? (
    <RoutedList {...props} />
  ) : (
    <List {...props} nav={(to) => window.location.assign(to)} />
  )
}

function RoutedList(props: Props) {
  const navigate = useNavigate()
  return <List {...props} nav={(to) => navigate(to)} />
}

/**
 * 插件: one list for a group or a team (`base` `/groups/:id` or `/teams/:id`) — each plugin or skill with its switch,
 * the bots that cannot use it, what it still needs, and its other actions in ···.
 */
function List({
  base,
  groupId,
  readOnly,
  onLeave,
  onOpenReviews,
  onOpenCredentials,
  nav,
}: Props & { nav: (to: string) => void }) {
  const list = useGet<PluginListDto>(`${base}/plugin-list`)
  const connectors = useConnectors(groupId ?? '', !!groupId)
  const needs = useGet<SecretNeedDto[]>(groupId ? `/groups/${groupId}/secret-needs` : null)
  const [busy, setBusy] = useState<Busy>(null)
  const [uploading, setUploading] = useState(false)
  const [connectorId, setConnectorId] = useState<string | null>(null)
  const [openNeeds, setOpenNeeds] = useState(false)
  const [open, setOpen] = useState<{
    item: PluginListItem
    action: 'edit' | 'history' | 'remove' | 'delete'
  } | null>(null)
  const connectorOf = new Map((connectors ?? []).map((c) => [c.id, c]))
  const items = list.data?.items ?? []
  const url = (i: PluginListItem) => `${base}/plugin-list/${encodeURIComponent(i.key)}`

  const changed = () => {
    list.reload()
    if (groupId) {
      loadPlugins(groupId)
      void loadConnectors(groupId)
      needs.reload()
    }
  }
  const put = (i: PluginListItem, body: { enabled: boolean; upgrade?: boolean }) => {
    setBusy({ key: i.key })
    void attempt(() => api.put(url(i), body))
      .then((ok) => ok && changed())
      .finally(() => setBusy(null))
  }
  const go = (to: string) => onLeave(() => nav(to))
  const act = (i: PluginListItem, a: PluginListAction) => {
    if (a === 'upgrade') return put(i, { enabled: i.enabled, upgrade: true })
    if (a === 'detail') return go(`/market/${i.listingId}`)
    setOpen({ item: i, action: a })
  }
  const connectorNeed = (i: PluginListItem): ConnectorDto | null => {
    const c = i.category === 'connector' && i.listingId ? connectorOf.get(i.listingId) : undefined
    return i.enabled && c && needsConnect(c) ? c : null
  }
  const pending = items.filter((i) => i.enabled && (i.todo || connectorNeed(i))).length
  const enabled = items.filter((i) => i.enabled).length
  const marketUrl = groupId ? `/market?fromGroup=${encodeURIComponent(groupId)}` : '/market'

  return (
    <div className="gs-cap">
      <div className="gs-cap-summary">
        <div className="gs-cap-summary__main">
          <div className="gs-cap-summary__title">
            {pending
              ? t('已开启 {n} 个 · {pending} 个待处理', { n: enabled, pending })
              : t('已开启 {n} 个', { n: enabled })}
          </div>
        </div>
        {readOnly ? null : (
          <Button size="small" icon="upload" onClick={() => setUploading(true)}>
            {t('上传')}
          </Button>
        )}
        <Button
          size="small"
          variant={readOnly ? 'default' : 'primary'}
          icon="plus"
          onClick={() => go(marketUrl)}
        >
          {readOnly ? t('去市场申请') : t('从市场添加')}
        </Button>
      </div>

      {list.data?.reviews && onOpenReviews ? (
        <Button variant="plain" size="small" className="gs-inline-link" onClick={onOpenReviews}>
          {t('{n} 个待审核 → 去处理', { n: list.data.reviews })}
        </Button>
      ) : null}

      {list.error ? (
        <Alert
          variant="error"
          title={t('插件加载失败')}
          description={list.error}
          retrying={list.loading}
          onRetry={list.reload}
        />
      ) : null}

      {!list.data ? (
        list.error ? null : (
          <Spinner />
        )
      ) : items.length === 0 ? (
        <EmptyState compact illustration={<NoPluginsArt />} title={t('还没有插件')} />
      ) : (
        <GroupBox>
          {items.map((i) => {
            const c = i.category === 'connector' && i.listingId ? connectorOf.get(i.listingId) : undefined
            const need = connectorNeed(i)
            const secret = i.enabled && i.todo === 'secret'
            const menu = i.actions.filter((a) => a !== 'detail' || i.listingId)
            return (
              <GroupRow
                key={i.key}
                className="cfg__item"
                label={
                  <div className="gs-cap-row">
                    {i.kind === 'plugin' && i.category ? (
                      <PluginTile
                        m={{ category: i.category }}
                        size={32}
                        src={i.icon && i.listingId ? previewUrl(i.listingId, i.icon) : undefined}
                      />
                    ) : (
                      <span className="gs-cap-tile" aria-hidden="true">
                        <Icon name="sparkle" size={15} />
                      </span>
                    )}
                    <div className="gs-cap-row__text">
                      <span className="gs-cap-row__title">
                        <strong>{i.title}</strong>
                        {SOURCE[i.source] ? <Tag tone="gray">{SOURCE[i.source]}</Tag> : null}
                        {i.banReason !== null ? <Tag tone="red">{t('已封禁')}</Tag> : null}
                        {i.enabled && i.todo === 'trust' ? (
                          <Tag tone="orange">{t('待电脑主人授权')}</Tag>
                        ) : null}
                        {i.enabled && i.todo === 'code' ? (
                          <Tag tone="gray">{t('平台未开启代码插件')}</Tag>
                        ) : null}
                      </span>
                      <span className="gs-desc">
                        {c && i.enabled && connectorStatus(c).tone !== 'ok'
                          ? connectorStatus(c).text
                          : i.description}
                      </span>
                      {i.unsupported.length ? (
                        <span className="gs-desc plg-warn">{unsupportedText(i.unsupported)}</span>
                      ) : null}
                    </div>
                  </div>
                }
              >
                <span className="cfg__controls">
                  {need ? (
                    <Button size="small" onClick={() => setConnectorId(need.id)}>
                      {need.cli ? t('去连接') : t('去填写')}
                    </Button>
                  ) : secret ? (
                    <Button
                      size="small"
                      onClick={() =>
                        needs.data?.some(actionable) ? setOpenNeeds(true) : onOpenCredentials?.()
                      }
                    >
                      {t('去填写')}
                    </Button>
                  ) : null}
                  {readOnly ? null : (
                    <Switch
                      disabled={!i.canToggle || busy?.key === i.key}
                      ariaLabel={t('开启 {name}', { name: i.title })}
                      checked={i.enabled}
                      onChange={(on) => put(i, { enabled: on })}
                    />
                  )}
                  {menu.length ? (
                    <MenuButton
                      className="ui-btn ui-btn--small ui-btn--plain"
                      portal
                      align="end"
                      aria-label={t('更多操作')}
                      items={menu.map((a) => ({ value: a, label: ACTION[a], destructive: a === 'delete' }))}
                      onSelect={(a) => act(i, a as PluginListAction)}
                    >
                      <Icon name="more" size={15} />
                    </MenuButton>
                  ) : (
                    <span className="plg-menu-slot" aria-hidden="true" />
                  )}
                </span>
              </GroupRow>
            )
          })}
        </GroupBox>
      )}

      <Presence>
        {uploading ? (
          <PluginUploadDialog
            base={base}
            onClose={() => setUploading(false)}
            onDone={() => {
              setUploading(false)
              changed()
            }}
          />
        ) : null}
      </Presence>
      <Presence>
        {open && (open.action === 'remove' || open.action === 'delete') ? (
          <ConfirmActionDialog
            title={
              open.action === 'delete'
                ? t('要删除 {name} 吗？', { name: open.item.title })
                : t('要移除 {name} 吗？', { name: open.item.title })
            }
            message={
              open.action === 'delete' ? t('删除后历史版本一并移除，无法恢复。') : t('之后可以再从市场添加。')
            }
            consequences={[t('下一轮起不再加载')]}
            label={ACTION[open.action]}
            done={t('已移除 {name}', { name: open.item.title })}
            run={() => api.del(url(open.item))}
            onDone={() => {
              setOpen(null)
              changed()
            }}
            onClose={() => setOpen(null)}
          />
        ) : null}
      </Presence>
      <Presence>
        {open?.action === 'edit' && open.item.skillId ? (
          <SkillEditorDialog
            base={`${base}/skills`}
            skill={{ id: open.item.skillId, name: open.item.name }}
            onClose={() => setOpen(null)}
            onSaved={() => {
              setOpen(null)
              changed()
            }}
          />
        ) : null}
      </Presence>
      <Presence>
        {open?.action === 'history' && open.item.skillId ? (
          <SkillHistoryDialog
            base={`${base}/skills`}
            skill={{ id: open.item.skillId, name: open.item.name }}
            onClose={() => setOpen(null)}
            onChanged={changed}
          />
        ) : null}
      </Presence>
      <Presence>
        {connectorId && groupId ? (
          <ConnectorDialog
            groupId={groupId}
            id={connectorId}
            inGroup
            onClose={() => {
              setConnectorId(null)
              changed()
            }}
          />
        ) : null}
      </Presence>
      <Presence>
        {openNeeds && groupId && needs.data ? (
          <NeedsDialog
            groupId={groupId}
            needs={needs.data}
            onClose={() => setOpenNeeds(false)}
            onDone={() => {
              setOpenNeeds(false)
              changed()
            }}
          />
        ) : null}
      </Presence>
    </div>
  )
}
