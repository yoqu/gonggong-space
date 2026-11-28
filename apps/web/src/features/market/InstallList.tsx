import type { InstallableDto, InstallDto, ListingSummary, MarketListingDetailDto } from '@gonggong/protocol'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { attempt } from '../../lib/errors'
import { matchAny } from '../../lib/match'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  Dialog,
  EmptyState,
  GroupBox,
  GroupRow,
  IconButton,
  NoPluginsArt,
  Presence,
  RadioGroup,
  SearchField,
  Spinner,
  Switch,
  Tag,
} from '../../ui'
import '../config/config.css'
import './market.css'
import { useRowLocks } from './rowLocks'
import { newlyRequired } from './SecretSpecs'
import { newerFor, statusNote, TYPE_LABEL, VersionTags } from './status'

const LAYER_LABEL: Record<ListingSummary['layer'], string> = {
  platform: t('平台层'),
  team: t('团队层'),
  group: t('群层'),
}

/**
 * The listings installed into one scope under `base` (`/groups/:id`, `/teams/:id`, `/teams/:id/repos/:repoId`):
 * switch, remove, and import another visible listing.
 */
export function InstallList({
  base,
  readOnly = false,
  emptyArt = false,
  onLeave,
}: {
  base: string
  readOnly?: boolean
  /** Render the full illustrated EmptyState when empty (used on My Skills). */
  emptyArt?: boolean
  /** Offers 打开市场 to browse for more, closing the caller's dialog on the way. */
  onLeave?: (go: () => void) => void
}) {
  const { data, error, loading, reload } = useGet<InstallDto[]>(`${base}/installs`)
  const [importing, setImporting] = useState(false)
  const [removing, setRemoving] = useState<InstallDto | null>(null)
  const locks = useRowLocks()
  const put = async (i: InstallDto, enabled: boolean, pinVersionId = i.pinVersionId) => {
    const id = i.listing.id
    const ok = await locks.run(id, () =>
      attempt(() => api.put(`${base}/installs/${id}`, { enabled, pinVersionId })),
    )
    if (ok) reload()
  }

  return (
    <>
      {error ? (
        <Alert
          variant="error"
          title={t('配置加载失败')}
          description={error}
          retrying={loading}
          onRetry={reload}
        />
      ) : null}
      {!data ? (
        error ? null : (
          <Spinner />
        )
      ) : data.length === 0 ? (
        emptyArt ? (
          <EmptyState
            compact
            illustration={<NoPluginsArt />}
            title={t('还没有引入条目')}
            description={readOnly ? undefined : t('还没有引入条目，可以去市场挑选 Skill 和插件')}
            action={!readOnly && onLeave ? <OpenMarket onLeave={onLeave} /> : undefined}
          />
        ) : (
          <div className="gs-note">
            {readOnly ? t('还没有引入条目') : t('还没有引入条目，可以去市场挑选 Skill 和插件')}
          </div>
        )
      ) : (
        <GroupBox>
          {data.map((i) => {
            const newer = newerFor(i)
            const note = statusNote(i)
            const busy = locks.busy.has(i.listing.id)
            return (
              <GroupRow
                key={i.listing.id}
                className="cfg__item"
                label={
                  <span className="cfg__name-line">
                    <span className="cfg__name">{i.listing.title}</span>
                    <Tag tone="blue">{TYPE_LABEL[i.listing.type]}</Tag>
                    <Tag tone="gray">{LAYER_LABEL[i.listing.layer]}</Tag>
                    <VersionTags install={i} />
                  </span>
                }
                description={
                  <>
                    {i.listing.description}
                    {note ? (
                      <div className={i.listing.status === 'banned' ? 'cfg__danger' : undefined}>{note}</div>
                    ) : null}
                    {newer && !readOnly ? <UpgradeSecrets install={i} /> : null}
                  </>
                }
              >
                {readOnly ? (
                  i.enabled ? null : (
                    <Tag tone="gray">{t('已停用')}</Tag>
                  )
                ) : (
                  <span className="cfg__controls">
                    {newer ? (
                      <Button
                        size="small"
                        disabled={busy}
                        loading={busy}
                        onClick={() => void put(i, i.enabled, i.listing.versionId)}
                      >
                        {t('升级到 r{n}', { n: newer })}
                      </Button>
                    ) : null}
                    {i.listing.status === 'banned' ? (
                      <Button
                        size="small"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => setRemoving(i)}
                      >
                        {t('移除')}
                      </Button>
                    ) : (
                      <IconButton
                        title={t('移除 {name}', { name: i.listing.title })}
                        size="regular"
                        disabled={busy}
                        onClick={() => setRemoving(i)}
                      >
                        {'trash' as const}
                      </IconButton>
                    )}
                    <Switch
                      ariaLabel={t('启用 {name}', { name: i.listing.title })}
                      checked={i.enabled}
                      disabled={busy}
                      onChange={(on) => void put(i, on)}
                    />
                  </span>
                )}
              </GroupRow>
            )
          })}
        </GroupBox>
      )}
      {readOnly || (emptyArt && data?.length === 0) ? null : (
        <div className="cfg__foot">
          <span className="spacer" />
          {onLeave ? <OpenMarket onLeave={onLeave} /> : null}
          <Button disabled={!data} onClick={() => setImporting(true)}>
            {t('从已有条目引入…')}
          </Button>
        </div>
      )}
      <Presence>
        {importing ? (
          <ImportDialog
            base={base}
            onLeave={onLeave}
            onClose={() => setImporting(false)}
            onDone={() => {
              setImporting(false)
              reload()
            }}
          />
        ) : removing ? (
          <ConfirmActionDialog
            title={t('要移除「{name}」吗？', { name: removing.listing.title })}
            message={t('只移除在这里的引入，条目本身保留，可随时再引入。')}
            consequences={[t('相关 Bot 下一轮起不再加载它')]}
            label={t('移除')}
            done={t('已移除 {name}', { name: removing.listing.title })}
            run={() => api.del(`${base}/installs/${removing.listing.id}`)}
            onDone={() => {
              setRemoving(null)
              reload()
            }}
            onClose={() => setRemoving(null)}
          />
        ) : null}
      </Presence>
    </>
  )
}

/**
 * Required secrets the newer version adds, next to 升级到 rN: the upgrade makes no definitions, the layer's 待办条
 * asks for them afterwards (plan Skill密钥声明 §5). Silent while either version can't be read here.
 */
function UpgradeSecrets({ install: i }: { install: InstallDto }) {
  const detail = (versionId: string) => `/market/${i.listing.id}?versionId=${encodeURIComponent(versionId)}`
  const from = useGet<MarketListingDetailDto>(detail(i.resolvedVersionId)).data
  const to = useGet<MarketListingDetailDto>(detail(i.listing.versionId)).data
  const added = from && to ? newlyRequired(from.secretSpecs, to.secretSpecs) : []
  return added.length ? (
    <div className="cfg__danger">
      {t('r{n} 新增必需密钥：{names}，升级后需建好定义并填写', {
        n: i.listing.revision,
        names: added.join(t('、')),
      })}
    </div>
  ) : null
}

/**
 * Opens the market, or one listing's detail there (`?listing=`). `onLeave` closes the caller's dialog and then calls
 * `go` — or not, when the user keeps an unsaved draft.
 */
function OpenMarket({ onLeave, listingId }: { onLeave: (go: () => void) => void; listingId?: string }) {
  const navigate = useNavigate()
  return (
    <Button
      variant="plain"
      icon="tag"
      onClick={() => onLeave(() => navigate(listingId ? `/market?listing=${listingId}` : '/market'))}
    >
      {listingId ? t('在市场中查看详情') : t('打开市场')}
    </Button>
  )
}

/** 「已引入」 under a Skill tab: the scope's installs below its hand-written skills. */
export function InstalledSection({
  base,
  readOnly,
  onLeave,
}: {
  base: string
  readOnly?: boolean
  onLeave?: (go: () => void) => void
}) {
  return (
    <>
      <div className="cfg__eyebrow">{t('已引入')}</div>
      <div className="gs-note">
        {t('引入平台、团队已有的 Skill 与插件；与这一层已有的同名 Skill 不能同时存在。')}
      </div>
      <InstallList base={base} readOnly={readOnly} onLeave={onLeave} />
    </>
  )
}

export type Policy = 'follow' | 'pin'

/** 跟随最新 (default) or pin the version current at install time. */
export function VersionPolicy({
  value,
  onChange,
  revision,
}: {
  value: Policy
  onChange: (p: Policy) => void
  revision?: number
}) {
  return (
    <>
      <div className="cfg__eyebrow">{t('版本')}</div>
      <RadioGroup<Policy>
        aria-label={t('版本')}
        value={value}
        onChange={onChange}
        options={[
          { value: 'follow', label: t('跟随最新') },
          {
            value: 'pin',
            label: revision === undefined ? t('锁定当前版本') : t('锁定当前版本 r{n}', { n: revision }),
          },
        ]}
      />
    </>
  )
}

function ImportDialog({
  base,
  onLeave,
  onClose,
  onDone,
}: {
  base: string
  onLeave?: (go: () => void) => void
  onClose: () => void
  onDone: () => void
}) {
  const { data, error: loadError, loading, reload } = useGet<InstallableDto[]>(`${base}/installable`)
  const [picked, setPicked] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [policy, setPolicy] = useState<Policy>('follow')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const shown = data?.filter((l) => matchAny(q, l.title, l.name, l.description))
  // Only what is on screen can be imported: a pick the search hid is not.
  const listing = shown?.find((l) => l.id === picked)
  const close = busy ? () => {} : onClose
  const submit = async () => {
    if (!listing || busy) return
    setBusy(true)
    setError('')
    try {
      await api.put(`${base}/installs/${listing.id}`, {
        enabled: true,
        pinVersionId: policy === 'pin' ? listing.versionId : null,
      })
      onDone()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      title={t('从已有条目引入')}
      width={520}
      closeOnScrim={false}
      onClose={close}
      actions={[
        { label: t('取消'), disabled: busy, onClick: close },
        {
          label: t('引入'),
          variant: 'primary',
          disabled: !listing || busy,
          loading: busy,
          onClick: () => void submit(),
        },
      ]}
    >
      {loadError && !data ? (
        <Alert variant="error" title={loadError} retrying={loading} onRetry={reload} />
      ) : error ? (
        <Alert variant="error" title={error} />
      ) : null}
      {data?.length === 0 ? (
        <div className="gs-note">{t('没有可引入的条目')}</div>
      ) : data ? (
        <>
          <div className="cfg__eyebrow">{t('条目')}</div>
          <SearchField
            placeholder={t('搜索名称或描述')}
            aria-label={t('搜索条目')}
            value={q}
            onChange={setQ}
          />
          {shown?.length ? (
            <div className="cfg__pick">
              <RadioGroup
                aria-label={t('条目')}
                value={picked ?? undefined}
                onChange={(id) => {
                  setPicked(id)
                  setError('')
                }}
                options={shown.map((l) => ({
                  value: l.id,
                  disabled: l.nameTaken,
                  label: (
                    <>
                      {`${l.title} · ${TYPE_LABEL[l.type]} · ${LAYER_LABEL[l.layer]} · r${l.revision}`}
                      {l.nameTaken ? (
                        <span className="mkt-targets__ask" aria-hidden="true">
                          <Tag tone="red">{t('同名冲突')}</Tag>
                        </span>
                      ) : null}
                      {l.description ? (
                        <span className="cfg__hint cfg__pick-desc">{l.description}</span>
                      ) : null}
                    </>
                  ),
                }))}
              />
            </div>
          ) : (
            <div className="gs-note">{t('没有匹配的条目')}</div>
          )}
          {shown?.some((l) => l.nameTaken) ? (
            <div className="gs-note">
              {t('标「同名冲突」的条目与这里已有的 Skill 同名，先移除那个再引入。')}
            </div>
          ) : null}
          {listing && onLeave ? <OpenMarket onLeave={onLeave} listingId={listing.id} /> : null}
          <VersionPolicy value={policy} onChange={setPolicy} revision={listing?.revision} />
        </>
      ) : null}
    </Dialog>
  )
}
