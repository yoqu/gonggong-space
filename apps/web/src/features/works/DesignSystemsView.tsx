import { type BuiltinDesignSystemDto, compileDesignMdTokens, type DesignSystemDto } from '@gonggong/protocol'
import { type ChangeEvent, type CSSProperties, useMemo, useRef, useState } from 'react'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { errorText } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { ago, fullTime } from '../../lib/time'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  Dialog,
  DropZone,
  EmptyState,
  Icon,
  Presence,
  SearchField,
  SegmentedControl,
  Spinner,
  Tabs,
  Tag,
  Textarea,
  TextField,
  toast,
  useDiscardGuard,
} from '../../ui'
import { DesignSystemNode } from '../artifacts/DesignSystemNode'
import { frontMatterName, renderableMd } from '../artifacts/designMd'
import { parseTokens } from '../artifacts/tokens'
import { Markdown } from '../chat/Markdown'
import {
  ImportDesignDialog,
  normalizeDesignUrl,
  normalizeDesignUrlOnBlur,
} from '../plugins/ImportDesignDialog'
import {
  createTeamDesignSystem,
  deleteTeamDesignSystem,
  promoteDesignSystem,
  updateTeamDesignSystem,
  useTeamDesignSystems,
} from '../plugins/store'
import { openTeamOf } from '../teams/store'
import './design-systems.css'

type Filter = 'all' | 'team' | 'builtin' | 'legacy'
type DetailTarget =
  | { kind: 'preset'; item: BuiltinDesignSystemDto }
  | { kind: 'team'; item: DesignSystemDto }
  | { kind: 'legacy'; item: DesignSystemDto }

function useIsTeamAdmin() {
  const role = useSession((s) => openTeamOf(s.tenancy?.teams ?? [])?.role)
  return role === 'owner' || role === 'admin'
}

const matchQuery = (q: string, title: string, desc?: string | null, extra?: string | null) =>
  !q || `${title} ${desc ?? ''} ${extra ?? ''}`.toLowerCase().includes(q)

export function DesignSystemsView({ className }: { className?: string } = {}) {
  const { catalog, loaded, loading, error, reload } = useTeamDesignSystems()
  const user = useSession((s) => s.user)
  const me = user?.id
  const isSysAdmin = user?.role === 'sysadmin'
  const isTeamAdmin = useIsTeamAdmin()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [detail, setDetail] = useState<DetailTarget | null>(null)

  const q = query.trim().toLowerCase()
  const teamItems = useMemo(
    () =>
      filter === 'all' || filter === 'team'
        ? catalog.team.filter((d) => matchQuery(q, d.title, d.description, `${d.url ?? ''} ${d.repo ?? ''}`))
        : [],
    [catalog.team, filter, q],
  )
  const presetItems = useMemo(
    () =>
      filter === 'all' || filter === 'builtin'
        ? catalog.presets.filter((p) => matchQuery(q, p.title, p.description, p.category))
        : [],
    [catalog.presets, filter, q],
  )
  const legacyItems = useMemo(
    () =>
      filter === 'all' || filter === 'legacy'
        ? catalog.legacyGroups.filter((d) =>
            matchQuery(q, d.title, d.groupTitle, `${d.url ?? ''} ${d.repo ?? ''}`),
          )
        : [],
    [catalog.legacyGroups, filter, q],
  )

  const totalShown = teamItems.length + presetItems.length + legacyItems.length
  const hadCardsRef = useRef(false)
  const prevFilterRef = useRef(`${filter}|${q}`)
  const settledRef = useRef(false)
  if (hadCardsRef.current && prevFilterRef.current !== `${filter}|${q}`) settledRef.current = true
  prevFilterRef.current = `${filter}|${q}`
  if (totalShown > 0) hadCardsRef.current = true
  const filterItems = [
    { value: 'all' as const, label: t('全部') },
    { value: 'team' as const, label: t('团队共享') },
    { value: 'builtin' as const, label: t('系统内置') },
    ...(catalog.legacyGroups.length ? [{ value: 'legacy' as const, label: t('群内导入') }] : []),
  ]

  return (
    <div className={cx('works__pane', className)}>
      <div className="works__bar">
        <SegmentedControl<Filter>
          aria-label={t('筛选设计系统')}
          size="small"
          value={filter}
          onChange={setFilter}
          items={filterItems}
        />
        <span className="spacer" />
        <SearchField
          className="works__search"
          placeholder={t('搜索设计系统')}
          aria-label={t('搜索设计系统')}
          value={query}
          onChange={setQuery}
        />
        <Button size="small" variant="primary" icon="plus" onClick={() => setImporting(true)}>
          {t('导入设计系统')}
        </Button>
      </div>

      {!loaded && error ? (
        <div className="works__center">
          <EmptyState
            icon="warning"
            title={error}
            action={
              <Button size="small" onClick={() => void reload()}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      ) : !loaded && loading ? (
        <div className="works__center">
          <Spinner />
        </div>
      ) : (
        <>
          {error ? (
            <div className="works__bar">
              <Alert
                variant="error"
                title={t('刷新失败')}
                description={error}
                retrying={loading}
                onRetry={() => void reload()}
              />
            </div>
          ) : null}
          {totalShown === 0 ? (
            <div className="works__center">
              <EmptyState
                icon="palette"
                title={q ? t('没有找到匹配的设计系统') : t('还没有自定义设计系统')}
                action={
                  q ? (
                    <Button size="small" onClick={() => setQuery('')}>
                      {t('清除筛选')}
                    </Button>
                  ) : (
                    <Button size="small" variant="primary" icon="plus" onClick={() => setImporting(true)}>
                      {t('导入设计系统')}
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <ul
              className="ds-grid"
              aria-label={t('设计系统列表')}
              data-settled={settledRef.current || undefined}
            >
              {teamItems.map((d, i) => (
                <li key={`team:${d.id}`} className="ds-card" style={{ '--i': i } as CSSProperties}>
                  <button
                    type="button"
                    className="ds-card__btn"
                    onClick={() => setDetail({ kind: 'team', item: d })}
                  >
                    <PaletteBanner swatches={d.swatches} />
                    <div className="ds-card__body">
                      <div className="ds-card__head">
                        <strong className="ds-card__title" title={d.title}>
                          {d.title}
                        </strong>
                        <Tag tone="blue">{t('团队共享')}</Tag>
                      </div>
                      <p className="ds-card__desc">{d.description || d.url || d.repo || 'DESIGN.md'}</p>
                      <div className="ds-card__meta">
                        <span>{d.creatorName ?? ''}</span>
                        <time dateTime={d.updatedAt} title={fullTime(d.updatedAt)}>
                          {ago(d.updatedAt)}
                        </time>
                      </div>
                    </div>
                  </button>
                </li>
              ))}

              {presetItems.map((p, i) => (
                <li
                  key={`preset:${p.id}`}
                  className="ds-card"
                  style={{ '--i': teamItems.length + i } as CSSProperties}
                >
                  <button
                    type="button"
                    className="ds-card__btn"
                    onClick={() => setDetail({ kind: 'preset', item: p })}
                  >
                    <PaletteBanner swatches={p.swatches} />
                    <div className="ds-card__body">
                      <div className="ds-card__head">
                        <strong className="ds-card__title" title={p.title}>
                          {p.title}
                        </strong>
                        <Tag tone="gray">{t('系统内置')}</Tag>
                      </div>
                      <p className="ds-card__desc">{p.description}</p>
                      <div className="ds-card__meta">
                        <span>{p.pluginTitle}</span>
                        {p.category ? <span>{p.category}</span> : null}
                      </div>
                    </div>
                  </button>
                </li>
              ))}

              {legacyItems.map((d, i) => (
                <li
                  key={`legacy:${d.id}`}
                  className="ds-card"
                  style={{ '--i': teamItems.length + presetItems.length + i } as CSSProperties}
                >
                  <button
                    type="button"
                    className="ds-card__btn"
                    onClick={() => setDetail({ kind: 'legacy', item: d })}
                  >
                    <PaletteBanner swatches={d.swatches} />
                    <div className="ds-card__body">
                      <div className="ds-card__head">
                        <strong className="ds-card__title" title={d.title}>
                          {d.title}
                        </strong>
                        <Tag tone="gray">
                          {d.groupTitle ? t('群 · {name}', { name: d.groupTitle }) : t('群内导入')}
                        </Tag>
                      </div>
                      <p className="ds-card__desc">{d.description || d.url || d.repo || 'DESIGN.md'}</p>
                      <div className="ds-card__meta">
                        <span>{d.creatorName ?? ''}</span>
                        <time dateTime={d.createdAt} title={fullTime(d.createdAt)}>
                          {ago(d.createdAt)}
                        </time>
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <Presence>
        {importing ? (
          <ImportDesignDialog
            scope="team"
            onClose={() => setImporting(false)}
            onImported={(ds, meta) => {
              setImporting(false)
              if (!meta?.overwritten) {
                toast({ type: 'success', message: t('已导入团队设计系统「{name}」', { name: ds.title }) })
              }
            }}
          />
        ) : null}
      </Presence>

      <Presence>
        {detail ? (
          <DesignSystemDetailDialog
            target={detail}
            canEdit={
              detail.kind === 'team' &&
              Boolean(me && (isSysAdmin || isTeamAdmin || detail.item.createdBy === me))
            }
            onSwitch={setDetail}
            onClose={() => setDetail(null)}
          />
        ) : null}
      </Presence>
    </div>
  )
}

function PaletteBanner({ swatches }: { swatches: string[] }) {
  if (!swatches.length)
    return (
      <div className="ds-card__banner ds-card__banner--empty" aria-hidden="true">
        <Icon name="palette" size={22} />
      </div>
    )
  return (
    <div className="ds-card__banner" aria-hidden="true">
      {swatches.slice(0, 5).map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: swatch colours may repeat
        <i key={i} style={{ background: c }} />
      ))}
    </div>
  )
}

function DesignSystemDetailDialog({
  target,
  canEdit,
  onSwitch,
  onClose,
}: {
  target: DetailTarget
  canEdit: boolean
  onSwitch: (next: DetailTarget) => void
  onClose: () => void
}) {
  const { catalog } = useTeamDesignSystems()
  const [tab, setTab] = useState<'preview' | 'md' | 'css'>('preview')
  const prevTabRef = useRef(tab)
  const tabSwappedRef = useRef(false)
  if (prevTabRef.current !== tab) {
    prevTabRef.current = tab
    tabSwappedRef.current = true
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)

  const initial = target.item
  const [title, setTitle] = useState(initial.title)
  const [description, setDescription] = useState(initial.description)
  const [designMd, setDesignMd] = useState(initial.designMd ?? '')
  const [tokensCss, setTokensCss] = useState(initial.tokensCss ?? '')
  const [url, setUrl] = useState(target.kind === 'preset' ? '' : (target.item.url ?? ''))
  const [repo, setRepo] = useState(target.kind === 'preset' ? '' : (target.item.repo ?? ''))

  const trimmedTitle = title.trim()
  const editDup =
    target.kind === 'team' && canEdit && trimmedTitle
      ? catalog.team.find(
          (x) => x.id !== target.item.id && x.title.trim().toLowerCase() === trimmedTitle.toLowerCase(),
        )
      : undefined
  const legacyDup =
    target.kind === 'legacy'
      ? catalog.team.find((x) => x.title.trim().toLowerCase() === target.item.title.trim().toLowerCase())
      : undefined

  const compiledCss = useMemo(() => {
    const raw = tokensCss.trim()
    if (raw) return raw
    return designMd.trim() ? compileDesignMdTokens(designMd) : null
  }, [tokensCss, designMd])

  const parsedTokens = useMemo(() => {
    if (!compiledCss) return null
    const tk = parseTokens(compiledCss)
    return tk.vars.length ? { ...tk, name: title || frontMatterName(designMd) } : null
  }, [compiledCss, title, designMd])

  const dirty =
    target.kind === 'team' &&
    (title !== target.item.title ||
      description !== target.item.description ||
      designMd !== (target.item.designMd ?? '') ||
      tokensCss !== (target.item.tokensCss ?? '') ||
      url !== (target.item.url ?? '') ||
      repo !== (target.item.repo ?? ''))

  const guard = useDiscardGuard(canEdit && dirty && !busy, onClose)

  const syncFields = (item: DesignSystemDto) => {
    setTitle(item.title)
    setDescription(item.description)
    setDesignMd(item.designMd ?? '')
    setTokensCss(item.tokensCss ?? '')
    setUrl(item.url ?? '')
    setRepo(item.repo ?? '')
  }

  const forkPreset = async () => {
    if (target.kind !== 'preset') return
    setBusy(true)
    setError('')
    try {
      const copy = await createTeamDesignSystem({
        title: t('{name} 副本', { name: target.item.title }),
        description: target.item.description || undefined,
        designMd: target.item.designMd ?? undefined,
        tokensCss: target.item.tokensCss ?? undefined,
      })
      toast({ type: 'success', message: t('已复制为团队设计系统「{name}」', { name: copy.title }) })
      onSwitch({ kind: 'team', item: copy })
      syncFields(copy)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const saveTeam = async () => {
    if (target.kind !== 'team') return
    const nextTitle = title.trim()
    if (!nextTitle) return
    setBusy(true)
    setError('')
    try {
      const updated = await updateTeamDesignSystem(target.item.id, {
        title: nextTitle,
        description: description.trim(),
        designMd: designMd.trim() || null,
        tokensCss: tokensCss.trim() || null,
        url: normalizeDesignUrl(url) ?? null,
        repo: repo.trim() || null,
      })
      toast({ type: 'success', message: t('设计系统已保存') })
      onSwitch({ kind: 'team', item: updated })
      syncFields(updated)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const promoteLegacy = async () => {
    if (target.kind !== 'legacy') return
    setBusy(true)
    setError('')
    try {
      const promoted = await promoteDesignSystem(target.item.id)
      toast({ type: 'success', message: t('已升级为团队共享设计系统') })
      onSwitch({ kind: 'team', item: promoted })
      syncFields(promoted)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const actions =
    target.kind === 'preset'
      ? [
          { label: t('关闭#close'), onClick: onClose, disabled: busy },
          {
            label: t('复制为团队设计系统'),
            variant: 'primary' as const,
            loading: busy,
            onClick: () => void forkPreset(),
          },
        ]
      : target.kind === 'legacy'
        ? [
            { label: t('关闭#close'), onClick: onClose, disabled: busy },
            {
              label: t('升级为团队共享'),
              variant: 'primary' as const,
              loading: busy,
              onClick: () => void promoteLegacy(),
            },
          ]
        : [
            ...(canEdit
              ? [
                  {
                    label: t('删除'),
                    variant: 'destructive' as const,
                    disabled: busy,
                    onClick: () => setDeleting(true),
                  },
                ]
              : []),
            {
              label: canEdit ? t('取消') : t('关闭#close'),
              onClick: guard.requestClose,
              disabled: busy,
            },
            ...(canEdit
              ? [
                  {
                    label: t('保存'),
                    variant: 'primary' as const,
                    loading: busy,
                    disabled: !dirty || !title.trim() || busy,
                    onClick: () => void saveTeam(),
                  },
                ]
              : []),
          ]

  return (
    <>
      <Dialog
        open
        width={760}
        title={initial.title}
        onClose={busy ? () => {} : guard.requestClose}
        closeOnScrim={false}
        actions={actions}
      >
        <div className="ds-detail">
          <Tabs
            aria-label={t('设计系统详情')}
            value={tab}
            onChange={setTab}
            items={[
              { value: 'preview', label: t('视觉预览') },
              { value: 'md', label: 'DESIGN.md' },
              { value: 'css', label: 'tokens.css' },
            ]}
          />
          {error ? <Alert variant="error" description={error} /> : null}
          {legacyDup ? (
            <Alert
              variant="warning"
              description={t('团队已有同名设计系统「{name}」，升级后请注意区分名称。', {
                name: legacyDup.title,
              })}
            />
          ) : null}
          {tab === 'preview' ? (
            <div key="preview" className={cx('ds-detail__scroll', tabSwappedRef.current && 'ui-fade-swap')}>
              {canEdit ? (
                <div className="ds-detail__fields">
                  <TextField
                    label={t('名称')}
                    value={title}
                    disabled={busy}
                    onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                      setTitle(e.target.value)
                    }
                  />
                  {editDup ? (
                    <Alert
                      variant="warning"
                      description={t('团队已有同名设计系统「{name}」，建议换个名称以免混淆。', {
                        name: editDup.title,
                      })}
                    />
                  ) : null}
                  <TextField
                    label={t('描述')}
                    value={description}
                    disabled={busy}
                    onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                      setDescription(e.target.value)
                    }
                  />
                  <TextField
                    label={t('参考网站')}
                    placeholder="https://example.com"
                    value={url}
                    disabled={busy}
                    onBlur={() => setUrl((v) => normalizeDesignUrlOnBlur(v))}
                    onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                      setUrl(e.target.value)
                    }
                  />
                  <TextField
                    label={t('参考仓库')}
                    placeholder={t('https://github.com/owner/repo 或工作区路径')}
                    value={repo}
                    disabled={busy}
                    onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                      setRepo(e.target.value)
                    }
                  />
                </div>
              ) : null}
              {parsedTokens ? (
                <div className="ds-detail__node">
                  <DesignSystemNode tokens={parsedTokens} />
                </div>
              ) : (
                <EmptyState
                  compact
                  icon="palette"
                  title={t('暂无可视令牌预览')}
                  description={t('在 DESIGN.md 中添加色板与字体定义，或补充 tokens.css 后即可实时预览')}
                />
              )}
            </div>
          ) : tab === 'md' ? (
            <div key="md" className={cx('ds-detail__scroll', tabSwappedRef.current && 'ui-fade-swap')}>
              {canEdit ? (
                <>
                  <DropZone
                    compact
                    accept=".md,text/markdown,text/plain"
                    aria-label={t('上传 DESIGN.md 文件')}
                    title={t('拖入 DESIGN.md 文件替换内容')}
                    onFiles={([f]) => f?.text().then(setDesignMd, toastError)}
                  />
                  <Textarea
                    className="ds-detail__code"
                    aria-label="DESIGN.md"
                    spellCheck={false}
                    rows={14}
                    value={designMd}
                    disabled={busy}
                    onChange={(e) => setDesignMd(e.target.value)}
                  />
                </>
              ) : designMd ? (
                <div className="art-dsp__md">
                  <Markdown text={renderableMd(designMd)} />
                </div>
              ) : (
                <EmptyState compact icon="palette" title={t('没有 DESIGN.md')} />
              )}
            </div>
          ) : (
            <div key="css" className={cx('ds-detail__scroll', tabSwappedRef.current && 'ui-fade-swap')}>
              {canEdit ? (
                <Textarea
                  className="ds-detail__code"
                  aria-label="tokens.css"
                  spellCheck={false}
                  rows={14}
                  placeholder={t('留空时自动从 DESIGN.md 的 front matter 编译生成')}
                  value={tokensCss}
                  disabled={busy}
                  onChange={(e) => setTokensCss(e.target.value)}
                />
              ) : compiledCss ? (
                <pre className="ds-detail__pre">{compiledCss}</pre>
              ) : (
                <EmptyState compact icon="palette" title={t('没有 tokens.css')} />
              )}
            </div>
          )}
        </div>
      </Dialog>
      <Presence>
        {deleting && target.kind === 'team' ? (
          <ConfirmActionDialog
            title={t('要删除设计系统「{title}」吗？', { title: target.item.title })}
            message={t('删除后将从团队设计系统列表中移除，不影响已生成的作品。')}
            consequences={[]}
            label={t('删除')}
            done={t('已删除')}
            run={() => deleteTeamDesignSystem(target.item.id)}
            onDone={() => {
              setDeleting(false)
              onClose()
            }}
            onClose={() => setDeleting(false)}
          />
        ) : null}
      </Presence>
      {guard.dialog}
    </>
  )
}
