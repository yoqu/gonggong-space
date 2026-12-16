import type {
  ArtifactDto,
  ArtifactVisibility,
  TrashWorkDto,
  WorkDto,
  WorkGroupDto,
  WorkType,
} from '@gonggong/protocol'
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { create } from 'zustand'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { attempt } from '../../lib/errors'
import { ago, fullTime } from '../../lib/time'
import {
  Alert,
  Avatar,
  Button,
  ConfirmActionDialog,
  EmptyState,
  Icon,
  type IconName,
  NoResultsArt,
  NoWorksArt,
  PopUpButton,
  Presence,
  SearchField,
  SegmentedControl,
  Sidebar,
  Skeleton,
  Spinner,
  Tag,
} from '../../ui'
import { useArtifactBots } from '../artifacts/CanvasBotPicker'
import { ShareDialog } from '../artifacts/share'
import { archiveArtifact, useArtifactPreview } from '../artifacts/store'
import { channelsApi } from '../groups/sections'
import { openTeamOf, otherTeam, switchTeam } from '../teams/store'
import { TeamSwitcher } from '../teams/TeamSwitcher'
import { DesignSystemsView } from './DesignSystemsView'
import { type NewChoice, NewWorkDialog, useNewWork } from './NewWork'
import { WorkEditor } from './WorkEditor'
import { WorkTrashView } from './WorkTrashView'
import { WorkViewersDialog } from './WorkViewersDialog'
import './works.css'

interface Works {
  /** The groups with a creation plugin on; null until loaded. */
  groups: WorkGroupDto[] | null
  list: WorkDto[] | null
  error: string
}
const useWorks = create<Works>()(() => ({ groups: null, list: null, error: '' }))

/** Tests: forget what was loaded. */
export const resetWorks = () => useWorks.setState({ groups: null, list: null, error: '' })

async function loadWorkGroups() {
  try {
    useWorks.setState({ groups: await api.get<WorkGroupDto[]>('/works/groups') })
  } catch {
    useWorks.setState({ groups: [] })
  }
}

async function loadWorks() {
  try {
    useWorks.setState({ list: await api.get<WorkDto[]>('/works'), error: '' })
  } catch (e) {
    useWorks.setState({ error: errorText(e) })
  }
}

/** 作品 shows in the app rail once I can create (an AI open for works, a group with a creation plugin on) or see one. */
export function useWorksShown() {
  const bots = useArtifactBots()
  const groups = useWorks((s) => s.groups)
  const list = useWorks((s) => s.list)
  useEffect(() => {
    if (useWorks.getState().groups === null) void loadWorkGroups()
    if (useWorks.getState().list === null) void loadWorks()
  }, [])
  return !!bots.length || !!groups?.length || !!list?.length
}

type WorkScopeDisplay = { kind: 'public' | 'group' | 'partial' | 'private'; label: string; icon: IconName }

function workVisibilityInfo(w: WorkDto): WorkScopeDisplay {
  const vis = cardVisibility(w)
  if (vis === 'team') return { kind: 'public', label: t('公开#work'), icon: 'globe' }
  if (vis === 'group') return { kind: 'group', label: t('项目组可见'), icon: 'person-2' }
  if ((w.viewerCount ?? 0) > 0) return { kind: 'partial', label: t('部分人员可见'), icon: 'contacts' }
  return { kind: 'private', label: t('仅自己可见'), icon: 'lock' }
}

type Scope = 'all' | 'mine' | 'team'
type Sort = 'recent' | 'created' | 'title'
type Layout = 'grid' | 'list'
type Section = 'all' | WorkType | 'design-systems' | 'trash'

const TYPES: { value: WorkType; label: string; icon: IconName; always?: boolean }[] = [
  { value: 'prototype', label: t('产品原型'), icon: 'smartphone', always: true },
  { value: 'slides', label: t('幻灯片'), icon: 'slides', always: true },
  { value: 'site', label: t('网页'), icon: 'globe', always: true },
  { value: 'whiteboard', label: t('白板'), icon: 'pencil' },
  { value: 'motion', label: t('动效#category'), icon: 'play' },
  { value: 'other', label: t('其他'), icon: 'folder' },
]
const TYPE_LABEL = Object.fromEntries(TYPES.map((x) => [x.value, x.label])) as Record<WorkType, string>
const EMPTY_SECTION: Partial<Record<WorkType, { title: string; description: string }>> = {
  prototype: { title: t('还没有产品原型'), description: t('直接向 AI 描述需求，几分钟生成可点击的产品原型') },
  slides: { title: t('还没有幻灯片'), description: t('挑一套模板，快速做出可翻页的汇报、路演或周报') },
  site: {
    title: t('还没有网页作品'),
    description: t('把 AI 生成的网页托管到这里，随时在线预览与分享，不受电脑开关机影响'),
  },
}

const LAYOUT_KEY = 'gg.works.layout'
const storedLayout = (): Layout => (localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid')
const byTime = (key: 'updatedAt' | 'createdAt') => (a: WorkDto, b: WorkDto) => b[key].localeCompare(a[key])
const SORTS: Record<Sort, (a: WorkDto, b: WorkDto) => number> = {
  recent: byTime('updatedAt'),
  created: byTime('createdAt'),
  title: (a, b) => a.title.localeCompare(b.title, 'zh'),
}

const SHARED_DM = '__dm__'
const SHARED_TASK = '__task__'
const STANDALONE = '__works__'
const isSharedDm = (w: WorkDto) => w.groupKind === 'dm' && w.access === 'view'
const isSharedTask = (w: WorkDto) => w.groupKind === 'task' && w.access === 'view'
const isStandalone = (w: WorkDto) => w.groupKind === 'works'
const sourceKey = (w: WorkDto) =>
  isStandalone(w) ? STANDALONE : isSharedDm(w) ? SHARED_DM : isSharedTask(w) ? SHARED_TASK : w.groupId
const sourceTitle = (w: WorkDto) =>
  isStandalone(w) ? '' : isSharedDm(w) ? t('私聊#work') : isSharedTask(w) ? t('个人任务') : w.groupTitle
const sourceLabel = (w: WorkDto) =>
  isStandalone(w)
    ? t('独立作品')
    : isSharedDm(w)
      ? t('来自私聊')
      : w.groupKind === 'task'
        ? isSharedTask(w)
          ? t('个人任务')
          : w.groupTitle || t('个人任务')
        : w.groupTitle
const cardVisibility = (w: WorkDto): ArtifactVisibility =>
  (w.groupKind === 'dm' || w.groupKind === 'works' || w.groupKind === 'task') && w.visibility === 'group'
    ? 'private'
    : w.visibility

/**
 * Opening `/works/:artifactId` when it is not in the current team's works list: if the caller can read it in
 * another of their teams, switch to that team straight away (like `useGroupOutsideList`).
 */
function useForeignWork(artifactId: string | undefined, missing: boolean) {
  const [checkedId, setCheckedId] = useState<string | null>(null)
  useEffect(() => {
    if (!artifactId || !missing) return
    let live = true
    api.get<ArtifactDto>(`/artifacts/${artifactId}`).then(
      (a) => {
        if (!live) return
        if (otherTeam(a.teamId ?? null) && a.teamId) {
          switchTeam(a.teamId, `/works/${a.id}`)
          return
        }
        void loadWorks().finally(() => {
          if (live) setCheckedId(artifactId)
        })
      },
      () => {
        if (live) setCheckedId(artifactId)
      },
    )
    return () => {
      live = false
    }
  }, [artifactId, missing])
  return !!artifactId && missing && checkedId !== artifactId
}

const COVERS = 6
/** A stable cover tint for a work without a thumbnail, so the grid is not a wall of identical gray boxes. */
const coverOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % COVERS

/** 作品: every artifact I may open in the current team; `/works/:artifactId` views a read-only one. */
export function WorksPage({ onBack }: { onBack?: () => void } = {}) {
  const { artifactId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const me = useSession((s) => s.user?.id)
  const workPerm = useSession((s) => s.tenancy?.workPermission)
  const isWorkAdmin = workPerm?.role === 'admin' && workPerm.allowedTypes.length > 0
  const canCreate = !workPerm || (workPerm.role !== 'reader' && workPerm.allowedTypes.length > 0)
  const activeTeamId = useSession((s) => openTeamOf(s.tenancy?.teams ?? [])?.id)
  const { list, error } = useWorks()
  const [scope, setScope] = useState<Scope>('all')
  const [group, setGroup] = useState('all')
  const [ownerFilter, setOwnerFilter] = useState('all')
  const [sort, setSort] = useState<Sort>('recent')
  const [query, setQuery] = useState('')
  const [trashCount, setTrashCount] = useState<number>(0)
  const [managing, setManaging] = useState<WorkDto | null>(null)
  const [viewingPeople, setViewingPeople] = useState<WorkDto | null>(null)
  const [deleting, setDeleting] = useState<WorkDto | null>(null)
  const initialSection: Section =
    searchParams.get('section') === 'design-systems'
      ? 'design-systems'
      : searchParams.get('section') === 'trash' && isWorkAdmin
        ? 'trash'
        : 'all'
  const [picked, setPicked] = useState<Section>(initialSection)
  useEffect(() => {
    if (searchParams.get('section') === 'design-systems') setPicked('design-systems')
    else if (searchParams.get('section') === 'trash' && isWorkAdmin) setPicked('trash')
  }, [searchParams, isWorkAdmin])
  const setSection = (next: Section) => {
    setPicked(next)
    if (next === 'design-systems' || next === 'trash') setSearchParams({ section: next }, { replace: true })
    else if (searchParams.has('section')) setSearchParams({}, { replace: true })
  }
  const [layout, setLayoutState] = useState<Layout>(storedLayout)
  const setLayout = (v: Layout) => {
    localStorage.setItem(LAYOUT_KEY, v)
    setLayoutState(v)
  }
  const [creating, setCreating] = useState(false)
  const newWork = useNewWork(() => loadWorks())
  const startNew = () => setCreating(true)
  const hadGridRef = useRef(false)
  const prevSigRef = useRef<string | null>(null)
  const gridSettledRef = useRef(false)
  const prevViewRef = useRef<string | null>(null)
  const viewSwappedRef = useRef(false)
  useEffect(() => {
    void loadWorks()
    if (useWorks.getState().groups === null) void loadWorkGroups()
  }, [])
  const loadTrashCount = useCallback(
    (alive?: () => boolean) => {
      if (!isWorkAdmin) {
        setTrashCount(0)
        return
      }
      api.get<TrashWorkDto[]>('/works/trash').then(
        (rows) => (!alive || alive()) && setTrashCount(rows.length),
        () => {},
      )
    },
    [isWorkAdmin],
  )
  useEffect(() => {
    let live = true
    if (activeTeamId !== undefined || isWorkAdmin) loadTrashCount(() => live)
    return () => {
      live = false
    }
  }, [activeTeamId, isWorkAdmin, loadTrashCount])

  const viewing = artifactId ? list?.find((w) => w.id === artifactId) : undefined
  const checkingForeign = useForeignWork(artifactId, list !== null && !viewing)
  const back = useCallback(() => {
    navigate('/works')
    void loadWorks()
    loadTrashCount()
  }, [navigate, loadTrashCount])
  if (artifactId)
    return viewing?.access === 'edit' ? (
      <WorkEditor key={viewing.id} work={viewing} onBack={back} />
    ) : viewing?.access === 'view' ? (
      <WorkViewer work={viewing} onBack={back} />
    ) : (
      <section className="works" aria-label={t('作品')}>
        <div className="works__center">
          {list && !viewing && !checkingForeign ? (
            <EmptyState
              icon="lock"
              title={t('作品不存在或你没有权限查看')}
              action={
                <Button size="small" onClick={() => navigate('/works')}>
                  {t('返回作品')}
                </Button>
              }
            />
          ) : (
            <Spinner />
          )}
        </div>
      </section>
    )

  const all = list ?? []
  const sources = [
    ...new Map(
      all.map((w) => [sourceKey(w), sourceLabel(w)] as const).filter(([, label]) => !!label),
    ).entries(),
  ]
  const owners = [
    ...new Map(
      all
        .filter(
          (w): w is WorkDto & { createdBy: string; creatorName: string } => !!w.createdBy && !!w.creatorName,
        )
        .map((w) => [w.createdBy, w.creatorName] as const),
    ).entries(),
  ]
  const q = query.trim().toLowerCase()
  const counts = new Map<WorkType, number>()
  for (const w of all) counts.set(w.type, (counts.get(w.type) ?? 0) + 1)
  const navTypes = TYPES.filter((x) => x.always || counts.get(x.value))
  // A type only listed while it has works falls back to 全部 once its last one is gone.
  const section: Section =
    picked === 'all' ||
    picked === 'design-systems' ||
    (picked === 'trash' && isWorkAdmin) ||
    navTypes.some((x) => x.value === picked)
      ? picked
      : 'all'
  const filterSig = `${section}|${scope}|${group}|${ownerFilter}|${sort}|${q}|${layout}`
  if (hadGridRef.current && prevSigRef.current !== null && prevSigRef.current !== filterSig) {
    gridSettledRef.current = true
  }
  prevSigRef.current = filterSig
  if (all.length > 0 && section !== 'design-systems' && section !== 'trash') hadGridRef.current = true
  const viewKey = `${section}|${layout}`
  if (prevViewRef.current !== null && prevViewRef.current !== viewKey) {
    // Latch after first switch so subsequent background data refreshes never cancel an active fade.
    viewSwappedRef.current = true
  }
  prevViewRef.current = viewKey
  const shown = all
    .filter(
      (w) =>
        (section === 'all' || section === 'design-systems' || section === 'trash' || w.type === section) &&
        (scope === 'all' || (scope === 'mine' ? w.createdBy === me : w.visibility === 'team')) &&
        (group === 'all' || sourceKey(w) === group) &&
        (ownerFilter === 'all' || w.createdBy === ownerFilter) &&
        (!q || `${w.title} ${sourceTitle(w)} ${w.creatorName ?? ''}`.toLowerCase().includes(q)),
    )
    .sort(SORTS[sort])
  const filtered = group !== 'all' || ownerFilter !== 'all' || !!q
  const sectionEmpty =
    section === 'all' || section === 'design-systems' || section === 'trash'
      ? undefined
      : EMPTY_SECTION[section]
  const newChoice: NewChoice = section === 'slides' || section === 'site' ? section : 'prototype'
  const clear = () => {
    setGroup('all')
    setOwnerFilter('all')
    setQuery('')
  }
  const open = (w: WorkDto) => navigate(`/works/${w.id}`)

  return (
    <section className="works" aria-label={t('作品')}>
      <header className="works__head">
        {onBack ? (
          <button type="button" className="pn-chathead__back" aria-label={t('返回')} onClick={onBack}>
            <Icon name="chevron-left" size={20} weight={1.8} />
          </button>
        ) : null}
        <TeamSwitcher redirectPath="/works" />
        <h1 className="works__title">{t('作品')}</h1>
        {list?.length ? <span className="works__count">{list.length}</span> : null}
        <span className="spacer" />
        {canCreate && (list?.length || (error && !list)) ? (
          <Button size="small" variant="primary" icon="plus" onClick={startNew}>
            {t('新建')}
          </Button>
        ) : null}
      </header>
      <NewWorkDialog
        open={creating}
        initial={newChoice}
        busy={newWork.busy}
        onClose={() => setCreating(false)}
        onCreate={(type, templateId, designSystemId) =>
          void newWork.create(type, templateId, designSystemId).then((done) => done && setCreating(false))
        }
      />
      {error && list ? (
        <div className="works__bar">
          <Alert variant="error" title={t('刷新失败')} description={error} onRetry={() => void loadWorks()} />
        </div>
      ) : null}
      {error && !list ? (
        <div className="works__center">
          <EmptyState
            icon="warning"
            title={error}
            action={
              <Button size="small" onClick={() => void loadWorks()}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      ) : !list ? (
        <Skeleton variant="block" count={6} height={220} className="works__grid" />
      ) : (
        <div className="works__main">
          <Sidebar
            className="works__nav"
            aria-label={t('作品分类')}
            selected={section}
            onSelect={(id) => setSection(id as Section)}
            sections={[
              {
                items: [
                  { id: 'all', label: t('全部作品'), icon: 'apps', badge: all.length || undefined },
                  ...navTypes.map((x) => ({
                    id: x.value,
                    label: x.label,
                    icon: x.icon,
                    badge: counts.get(x.value) || undefined,
                  })),
                ],
              },
              {
                title: t('资产'),
                items: [{ id: 'design-systems', label: t('设计系统'), icon: 'palette' }],
              },
              ...(isWorkAdmin
                ? [
                    {
                      title: t('管理#works'),
                      items: [
                        {
                          id: 'trash',
                          label: t('回收站'),
                          icon: 'trash' as IconName,
                          badge: trashCount || undefined,
                        },
                      ],
                    },
                  ]
                : []),
            ]}
          />
          {section === 'design-systems' ? (
            <DesignSystemsView
              key="design-systems"
              className={viewSwappedRef.current ? 'ui-fade-swap' : undefined}
            />
          ) : section === 'trash' ? (
            <WorkTrashView
              key="trash"
              className={viewSwappedRef.current ? 'ui-fade-swap' : undefined}
              onRestored={() => void loadWorks()}
              onCountChange={setTrashCount}
            />
          ) : !list.length ? (
            <div className="works__pane">
              <div className="works__center">
                <EmptyState
                  illustration={<NoWorksArt />}
                  title={t('还没有作品')}
                  description={
                    canCreate
                      ? t('点下方「新建」直接开始创作，或在群里发起创作，产出的原型和幻灯片会汇总到这里')
                      : undefined
                  }
                  action={
                    canCreate ? (
                      <Button size="small" variant="primary" icon="plus" onClick={startNew}>
                        {t('新建')}
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            </div>
          ) : (
            <div className="works__pane">
              <div className="works__bar">
                <SegmentedControl<Scope>
                  aria-label={t('范围')}
                  size="small"
                  value={scope}
                  onChange={setScope}
                  items={[
                    { value: 'all', label: t('全部') },
                    { value: 'mine', label: t('我创建的') },
                    { value: 'team', label: t('团队共享') },
                  ]}
                />
                {sources.length > 1 ? (
                  <PopUpButton
                    aria-label={t('来源')}
                    size="small"
                    value={group}
                    onChange={setGroup}
                    options={[
                      { value: 'all', label: t('全部来源') },
                      ...sources.map(([id, title]) => ({ value: id, label: title })),
                    ]}
                  />
                ) : null}
                {owners.length > 1 ? (
                  <PopUpButton
                    aria-label={t('归属人')}
                    size="small"
                    value={ownerFilter}
                    onChange={setOwnerFilter}
                    options={[
                      { value: 'all', label: t('全部归属人') },
                      ...owners.map(([id, name]) => ({ value: id, label: name })),
                    ]}
                  />
                ) : null}
                <PopUpButton<Sort>
                  aria-label={t('排序')}
                  size="small"
                  value={sort}
                  onChange={setSort}
                  options={[
                    { value: 'recent', label: t('最近更新') },
                    { value: 'created', label: t('最近创建') },
                    { value: 'title', label: t('按名称') },
                  ]}
                />
                <span className="spacer" />
                <SearchField
                  className="works__search"
                  placeholder={t('搜索作品、群或创建人')}
                  aria-label={t('搜索作品')}
                  value={query}
                  onChange={setQuery}
                />
                <SegmentedControl<Layout>
                  aria-label={t('布局')}
                  size="small"
                  value={layout}
                  onChange={setLayout}
                  items={[
                    { value: 'grid', icon: 'grid', 'aria-label': t('网格视图') },
                    { value: 'list', icon: 'list', 'aria-label': t('列表视图') },
                  ]}
                />
              </div>
              {shown.length ? (
                layout === 'grid' ? (
                  <ul
                    key={`grid:${section}`}
                    className={viewSwappedRef.current ? 'works__grid ui-fade-swap' : 'works__grid'}
                    data-settled={gridSettledRef.current || undefined}
                    aria-label={t('作品')}
                  >
                    {shown.map((w, i) => (
                      <WorkCard
                        key={w.id}
                        work={w}
                        index={i}
                        onOpen={open}
                        onManage={setManaging}
                        onViewers={setViewingPeople}
                        onDelete={setDeleting}
                      />
                    ))}
                  </ul>
                ) : (
                  <ul
                    key={`list:${section}`}
                    className={viewSwappedRef.current ? 'works__list ui-fade-swap' : 'works__list'}
                    aria-label={t('作品')}
                  >
                    {shown.map((w) => (
                      <WorkRow
                        key={w.id}
                        work={w}
                        onOpen={open}
                        onManage={setManaging}
                        onViewers={setViewingPeople}
                        onDelete={setDeleting}
                      />
                    ))}
                  </ul>
                )
              ) : (
                <div className="works__center">
                  <EmptyState
                    illustration={filtered ? <NoResultsArt /> : <NoWorksArt />}
                    title={
                      filtered
                        ? q
                          ? t('没有找到「{query}」相关作品', { query: query.trim() })
                          : t('没有符合条件的作品')
                        : scope === 'team'
                          ? t('还没有团队共享的作品')
                          : scope === 'mine'
                            ? t('你还没有创建作品')
                            : (sectionEmpty?.title ?? t('还没有作品'))
                    }
                    description={
                      filtered
                        ? undefined
                        : scope === 'team'
                          ? t('团队内可见范围设为「公开」的作品会出现在这里')
                          : scope === 'mine'
                            ? t('点右上角「新建」或在群里发起创作，你创建的作品会出现在这里')
                            : sectionEmpty?.description
                    }
                    action={
                      filtered ? (
                        <Button size="small" onClick={clear}>
                          {t('清除筛选')}
                        </Button>
                      ) : canCreate && scope === 'all' && section !== 'all' ? (
                        <Button
                          size="small"
                          variant="primary"
                          icon={section === 'site' ? undefined : 'plus'}
                          onClick={startNew}
                        >
                          {section === 'slides'
                            ? t('新建幻灯片')
                            : section === 'site'
                              ? t('查看托管步骤')
                              : section === 'prototype'
                                ? t('新建原型')
                                : t('新建')}
                        </Button>
                      ) : undefined
                    }
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <Presence>
        {managing ? (
          <ShareDialog
            title={t('权限与分享')}
            artifactId={managing.id}
            groupId={managing.groupId}
            botId={null}
            visibility={managing.visibility}
            createdBy={managing.createdBy}
            canManage={managing.canManage}
            teamId={activeTeamId}
            groupKind={managing.groupKind}
            creatorName={managing.creatorName}
            creatorAvatar={managing.creatorAvatar}
            onChanged={() => void loadWorks()}
            onClose={() => setManaging(null)}
          />
        ) : null}
      </Presence>
      <Presence>
        {viewingPeople ? (
          <WorkViewersDialog
            work={viewingPeople}
            scopeLabel={workVisibilityInfo(viewingPeople).label}
            onManage={viewingPeople.canManage ? () => setManaging(viewingPeople) : undefined}
            onClose={() => setViewingPeople(null)}
          />
        ) : null}
      </Presence>
      <Presence>
        {deleting ? (
          <ConfirmActionDialog
            title={t('要将「{title}」移入回收站吗？', { title: deleting.title })}
            message={t('移入回收站后将停止公开链接访问，仅文档管理员可在回收站中查看或恢复。')}
            consequences={[]}
            label={t('移入回收站')}
            done={t('已将「{title}」移入回收站', { title: deleting.title })}
            run={() => archiveArtifact(deleting.id)}
            onDone={() => {
              setDeleting(null)
              void loadWorks()
              if (isWorkAdmin) setTrashCount((n) => n + 1)
            }}
            onClose={() => setDeleting(null)}
          />
        ) : null}
      </Presence>
    </section>
  )
}

function ViewerStack({ work: w, onClick }: { work: WorkDto; onClick: (w: WorkDto) => void }) {
  const count = w.viewerCount ?? 0
  const list = w.viewers ?? []
  if (!count || !list.length) return null
  const extra = count - list.length
  return (
    <button
      type="button"
      className="works__viewers"
      aria-label={t('查看 {n} 位可见人员', { n: count })}
      title={t('查看全部可见人员')}
      onClick={() => onClick(w)}
    >
      <span className="works__viewers-stack">
        {list.map((v) => (
          <span key={v.userId} className="works__viewers-av" title={v.name}>
            <Avatar name={v.name} src={v.avatar ?? undefined} size={18} />
          </span>
        ))}
      </span>
      {extra > 0 ? <span className="works__viewers-more">+{extra}</span> : null}
    </button>
  )
}

function WorkCard({
  work: w,
  index,
  onOpen,
  onManage,
  onViewers,
  onDelete,
}: {
  work: WorkDto
  index: number
  onOpen: (w: WorkDto) => void
  onManage: (w: WorkDto) => void
  onViewers: (w: WorkDto) => void
  onDelete: (w: WorkDto) => void
}) {
  const scopeInfo = workVisibilityInfo(w)
  const typeTag = w.site ? t('托管网页') : w.pluginTitle
  const hasViewers = (w.viewerCount ?? 0) > 0 && (w.viewers?.length ?? 0) > 0
  return (
    <li className="works__card" style={{ '--i': index } as CSSProperties}>
      <button
        type="button"
        className="works__open"
        aria-label={t('打开 {title}', { title: w.title })}
        onClick={() => onOpen(w)}
      >
        <span className="works__shot" data-cover={w.thumbnailUrl ? undefined : coverOf(w.id)}>
          {w.thumbnailUrl ? (
            <img src={w.thumbnailUrl} alt="" loading="lazy" />
          ) : (
            <span className="works__initial" aria-hidden="true">
              {[...w.title][0]}
            </span>
          )}
          <span className="works__cover-perms">
            <span className="works__badge works__badge--vis" data-vis={scopeInfo.kind}>
              <Icon name={scopeInfo.icon} size={11} />
              <span>{scopeInfo.label}</span>
            </span>
            {w.access === 'view' ? (
              <span className="works__badge works__badge--readonly">
                <Icon name="eye" size={11} />
                <span>{t('只读')}</span>
              </span>
            ) : null}
          </span>
          {typeTag ? <span className="works__cover-type">#{typeTag}</span> : null}
        </span>
        <span className="works__body">
          <strong className="works__name" title={w.title}>
            {w.title}
          </strong>
        </span>
      </button>
      <div className="works__footer">
        <div className="works__people">
          {w.creatorName ? (
            <span className="works__owner" title={w.creatorName}>
              <Avatar name={w.creatorName} src={w.creatorAvatar ?? undefined} size={20} />
              <span className="works__creator">{w.creatorName}</span>
            </span>
          ) : (
            <span className="works__owner works__owner--empty">{t('未归属')}</span>
          )}
          {hasViewers ? (
            <>
              <span className="works__people-sep" aria-hidden="true" />
              <ViewerStack work={w} onClick={onViewers} />
            </>
          ) : null}
        </div>
        <time className="works__time" dateTime={w.updatedAt} title={fullTime(w.updatedAt)}>
          {ago(w.updatedAt)}
        </time>
      </div>
      {w.canManage ? (
        <div className="works__card-actions">
          <button
            type="button"
            className="works__card-action"
            aria-label={t('分配权限')}
            title={t('分配权限与分享')}
            onClick={() => onManage(w)}
          >
            <Icon name="share" size={12} />
            <span>{t('权限')}</span>
          </button>
          <span className="works__card-divider" aria-hidden="true" />
          <button
            type="button"
            className="works__card-action works__card-action--danger"
            aria-label={t('移入回收站')}
            title={t('移入回收站')}
            onClick={() => onDelete(w)}
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
      ) : null}
    </li>
  )
}

/** 列表 layout: one compact row a work, for scanning many. */
function WorkRow({
  work: w,
  onOpen,
  onManage,
  onViewers,
  onDelete,
}: {
  work: WorkDto
  onOpen: (w: WorkDto) => void
  onManage: (w: WorkDto) => void
  onViewers: (w: WorkDto) => void
  onDelete: (w: WorkDto) => void
}) {
  const scopeInfo = workVisibilityInfo(w)
  const source = sourceLabel(w)
  return (
    <li className="works__row">
      <button
        type="button"
        className="works__row-open"
        aria-label={t('打开 {title}', { title: w.title })}
        onClick={() => onOpen(w)}
      >
        <span className="works__thumb" data-cover={w.thumbnailUrl ? undefined : coverOf(w.id)}>
          {w.thumbnailUrl ? <img src={w.thumbnailUrl} alt="" loading="lazy" /> : [...w.title][0]}
        </span>
        <strong className="works__name" title={w.title}>
          {w.title}
        </strong>
        <span className="works__cell">{TYPE_LABEL[w.type]}</span>
        <span className="works__cell works__cell--wide" title={source}>
          {source}
        </span>
        <span className="works__cell">
          {w.creatorName ? (
            <span className="works__owner" title={w.creatorName}>
              <Avatar name={w.creatorName} src={w.creatorAvatar ?? undefined} size={18} />
              <span className="works__creator">{w.creatorName}</span>
            </span>
          ) : null}
        </span>
        <span className="works__cell">
          <Tag tone={scopeInfo.kind === 'public' ? 'blue' : 'gray'} icon={scopeInfo.icon}>
            {w.access === 'view' ? t('只读') : scopeInfo.label}
          </Tag>
        </span>
        <time className="works__time" dateTime={w.updatedAt} title={fullTime(w.updatedAt)}>
          {ago(w.updatedAt)}
        </time>
      </button>
      <ViewerStack work={w} onClick={onViewers} />
      {w.canManage ? (
        <div className="works__row-actions">
          <button
            type="button"
            className="works__row-action"
            aria-label={t('分配权限')}
            title={t('分配权限与分享')}
            onClick={() => onManage(w)}
          >
            <Icon name="share" size={13} />
            <span>{t('权限')}</span>
          </button>
          <button
            type="button"
            className="works__row-action works__row-action--danger"
            aria-label={t('移入回收站')}
            title={t('移入回收站')}
            onClick={() => onDelete(w)}
          >
            <Icon name="trash" size={13} />
          </button>
        </div>
      ) : null}
    </li>
  )
}

/** A work I may only look at (a team member outside its group): its preview, presentable, nothing to edit. */
function WorkViewer({ work, onBack }: { work: WorkDto; onBack: () => void }) {
  const { preview, error, retry } = useArtifactPreview(work.id, null, true)
  const frame = useRef<HTMLIFrameElement>(null)
  const [joining, setJoining] = useState(false)
  const canJoin = work.access === 'view' && work.groupKind === 'group' && work.groupVisibility === 'public'
  const note =
    work.groupKind === 'works'
      ? work.creatorName
        ? t('只读 · {name} 的独立作品（仅创建人与协作者可修改）', { name: work.creatorName })
        : t('只读 · 独立作品（仅创建人与协作者可修改）')
      : work.groupKind === 'dm'
        ? work.creatorName
          ? t('只读 · 来自 {name} 的私聊', { name: work.creatorName })
          : t('只读 · 来自私聊')
        : work.groupKind === 'task'
          ? t('只读 · 个人任务')
          : canJoin
            ? t('只读 · 来自公开群「{group}」，加入后可修改', { group: work.groupTitle })
            : t('只读 · 来自「{group}」（仅群成员可修改）', { group: work.groupTitle })
  const joinAndEdit = async () => {
    setJoining(true)
    const joined = await attempt(() => channelsApi.join(work.groupId))
    setJoining(false)
    if (!joined) return
    void loadWorks()
  }
  return (
    <section className="works works--viewer" aria-label={work.title}>
      <header className="works__head">
        <Button size="small" variant="plain" icon="chevron-left" aria-label={t('返回作品')} onClick={onBack}>
          {t('作品')}
        </Button>
        <div className="works__titles">
          <h1 className="works__title">{work.title}</h1>
          <span className="works__note">{note}</span>
        </div>
        {canJoin ? (
          <Button size="small" variant="primary" loading={joining} onClick={() => void joinAndEdit()}>
            {t('加入群并编辑')}
          </Button>
        ) : null}
        {preview ? (
          <>
            <Button size="small" icon="expand" onClick={() => void frame.current?.requestFullscreen?.()}>
              {t('全屏演示')}
            </Button>
            <Button
              size="small"
              variant="plain"
              icon="external"
              aria-label={t('在新窗口打开')}
              title={t('在新窗口打开')}
              onClick={() => window.open(preview.url, '_blank', 'noopener')}
            />
          </>
        ) : null}
      </header>
      {preview ? (
        <iframe ref={frame} className="works__frame" title={work.title} src={preview.url} allowFullScreen />
      ) : error ? (
        <div className="works__center">
          <EmptyState
            icon="warning"
            title={t('打不开作品预览')}
            description={error}
            action={
              <Button size="small" onClick={retry}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="works__center">
          <Spinner />
        </div>
      )}
    </section>
  )
}
