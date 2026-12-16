import {
  type BotDto,
  type DirectoryGroupDto,
  type GroupDto,
  type MachineDto,
  type NotifyLevel,
  SECTION_MAX_DEPTH,
  type SidebarSectionDto,
  type TerminalSpaceDto,
} from '@gonggong/protocol'
import {
  type DragEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { botCostume } from '../features/bots/avatars'
import { draftKey } from '../features/chat/MessageComposer'
import { useThreadUnread } from '../features/chat/threadUnread'
import { groupsApi } from '../features/groups/api'
import { channelKind } from '../features/groups/channel'
import { GroupAvatar } from '../features/groups/GroupAvatar'
import { NOTIFY_LEVELS } from '../features/groups/notify'
import { type SidebarDialog, SidebarDialogHost } from '../features/groups/SidebarDialogs'
import { sectionsApi, teamSectionsApi, useSections, useTeamSections } from '../features/groups/sections'
import { middle } from '../features/repos/repo-access'
import { t } from '../i18n'
import { api } from '../lib/api'
import { copyWithToast } from '../lib/clipboard'
import { cx } from '../lib/cx'
import { attempt } from '../lib/errors'
import { plainText } from '../lib/plain'
import { useRealtimeStatus } from '../lib/realtime'
import {
  Avatar,
  Badge,
  Button,
  ConfirmActionDialog,
  ContextMenu,
  type ConversationActivity,
  ConversationContent,
  Icon,
  Presence,
  PullDownButton,
  RollingNumber,
  toast,
} from '../ui'
import { keyNav } from '../ui/im/keynav'
import { useActivityMode } from './activityMode'
import { useIsBuilder } from './builder'
import { activityOf } from './convActivity'
import { useInspector } from './inspector'
import { ReadAllDialog, SetupGuide } from './SidebarExtras'
import { useSelectionCapsule } from './selectionCapsule'
import { useSession } from './session'
import { useHeldOrder, useReorderGlide } from './sidebarOrder'
import { lastText, rowCount, useWorkspace } from './workspace'

export const GROUP_MODE_LABEL = { partition: t('分区模式'), force: t('强制同步') }
const CONN = {
  open: { label: t('已连接'), color: 'var(--system-green)' },
  connecting: { label: t('连接中…'), color: 'var(--system-orange)' },
  closed: { label: t('已断开 · 重连中'), color: 'var(--system-red)' },
}

export interface SidebarProps {
  groups: GroupDto[]
  /** My bots and machines: for the 开始使用 guide and the footer (they are managed in 机器与 Bot). */
  bots: BotDto[]
  machines: MachineDto[]
  /** My machine terminals, listed among the conversations. */
  spaces?: TerminalSpaceDto[]
  /** Toolbar row and search above the list (omitted when the parent mounts a persistent ShellBar). */
  header?: ReactNode
  /** True when ShellBar above already renders the 未读 filter toggle. */
  embedded?: boolean
  /** All lists have arrived: empty states and the 开始使用 guide wait for it so "not yet" never reads as "none". */
  loaded?: boolean
  /** Show the 开始使用 card; off while the main area shows the full first-run welcome. */
  guide?: boolean
  onBindMachine?: () => void
  onNewBot?: () => void
  onNewGroup?: () => void
}

export function SectionHead({
  label,
  onAdd,
  addTitle,
}: {
  label: string
  onAdd?: () => void
  addTitle?: string
}) {
  return (
    <div className="sidebar__head">
      <span>{label}</span>
      {addTitle ? (
        <button type="button" className="sidebar__add" title={addTitle} aria-label={addTitle} onClick={onAdd}>
          <Icon name="plus" size={14} />
        </button>
      ) : null}
    </div>
  )
}

/** Unsent text MessageComposer keeps per group. */
const draftOf = (groupId: string) => {
  try {
    return sessionStorage.getItem(draftKey(groupId)) ?? undefined
  } catch {
    return undefined
  }
}

const LONG_PRESS_MS = 500
/** A finger resting on the glass drifts a few pixels; only moving further (a scroll) cancels the press. */
const LONG_PRESS_SLOP = 10

/** A touch long-press opens the row's context menu, as a right-click does; the tap that follows is swallowed. */
export function useLongPress() {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const fired = useRef(false)
  const from = useRef({ x: 0, y: 0 })
  const cancel = () => clearTimeout(timer.current)
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      fired.current = false
      if (e.pointerType !== 'touch') return
      const { currentTarget: el, clientX, clientY } = e
      from.current = { x: clientX, y: clientY }
      timer.current = setTimeout(() => {
        fired.current = true
        navigator.vibrate?.(10)
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }))
      }, LONG_PRESS_MS)
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > LONG_PRESS_SLOP) cancel()
    },
    onClickCapture: (e: MouseEvent<HTMLElement>) => {
      if (fired.current) e.preventDefault()
    },
  }
}

/** The row's live runs as its tag and preview show them, each bot in its own costume. */
function useActivity(g: GroupDto) {
  const bots = useWorkspace((s) => s.bots)
  const a = activityOf(g.liveRuns)
  if (!a) return { activity: undefined, alert: undefined }
  const bot = (id: string) => bots.find((b) => b.id === id)
  const costume = (id: string) => botCostume(bot(id))
  const activity: ConversationActivity = {
    tone: a.tone,
    label: a.label,
    title: a.title,
    actors: a.actors.map((x) => ({ key: x.runId, action: x.action, costume: costume(x.botId) })),
    more: a.more,
  }
  const alert = a.alert && {
    flag: a.alert.flag,
    text: t('{name}：{line}', { name: bot(a.alert.botId)?.name ?? 'Bot', line: a.alert.title }),
  }
  return { activity, alert: alert ?? undefined }
}

/** Memoized: realtime events keep unchanged groups' identity, so only the changed row re-renders. */
const GroupRow = memo(function GroupRow({
  g,
  current,
  tabStop,
  tagged = true,
  onNewSection,
}: {
  g: GroupDto
  current: boolean
  tabStop: boolean
  /** Off under 私信, whose head already says it. */
  tagged?: boolean
  onNewSection: () => void
}) {
  const dm = g.kind === 'dm'
  const navigate = useNavigate()
  const press = useLongPress()
  const { activity, alert } = useActivity(g)
  const own = useSections((s) => s.sections)
  const filed = own.some((x) => x.id === g.sectionId)
  const teamSections = useTeamSections((s) => s.sections)
  const canFile = useCanFile(g) && teamSections.length > 0
  const me = useSession((s) => s.user?.id)
  const [leaving, setLeaving] = useState(false)
  const admins = g.members.filter((m) => m.isAdmin)
  // The group's only admin hands the role over first (as 群信息 asks).
  const onlyAdmin = admins.length === 1 && admins[0]?.userId === me && g.members.length > 1
  const onMenu = (v: string) => {
    if (v.startsWith('team:')) void attempt(() => teamSectionsApi.file(g.id, v.slice(5) || null))
    else if (v === 'section:new') onNewSection()
    else if (v.startsWith('section:')) {
      const id = v.slice(8) || null
      void attempt(() => groupsApi.prefs(g.id, { sectionId: id, ...(id && { pinned: false }) }))
    } else if (v === 'pin') void attempt(() => groupsApi.prefs(g.id, { pinned: !g.pinned }))
    else if (v.startsWith('notify:'))
      void attempt(() => groupsApi.prefs(g.id, { notifyLevel: v.slice(7) as NotifyLevel }))
    else if (v === 'done') void attempt(() => groupsApi.prefs(g.id, { done: !isDone(g) }))
    else if (v === 'read')
      void attempt(async () =>
        useWorkspace
          .getState()
          .applyEvent({ t: 'group.updated', group: await api.post<GroupDto>(`/groups/${g.id}/read`, {}) }),
      )
    else if (v === 'info') {
      navigate(`/g/${g.id}`)
      useInspector.getState().open('group-info', 'main')
    } else if (v === 'link') void copyWithToast(`${location.origin}/g/${g.id}`, t('链接已复制'))
    else if (v === 'leave') {
      if (!onlyAdmin) return setLeaving(true)
      toast({ type: 'warning', message: t('你是唯一的群管理员，退出前先在「群成员」里指定其他群管理员。') })
      navigate(`/g/${g.id}`)
      useInspector.getState().open('group-info', 'members')
    }
  }
  // The mode lives in the chat header; the second line is the latest message, else what the chat is.
  const where = dm
    ? g.workspacePath
      ? middle(g.workspacePath)
      : t('未选择工作区')
    : t('{n} 人 · {mode}', { n: g.members.length, mode: GROUP_MODE_LABEL[g.mode] })
  const preview = (g.last && plainText(lastText(g))) || where
  return (
    <ContextMenu
      className="sidebar__ctx"
      items={[
        { label: g.pinned ? t('取消星标') : t('加星标'), value: 'pin', icon: 'star' },
        {
          label: t('移到分区'),
          icon: 'folder',
          submenu: [
            ...own.map((x) => ({
              label: pathOfSection(own, x),
              value: `section:${x.id}`,
              checked: g.sectionId === x.id,
            })),
            ...(own.length ? [{ separator: true as const }] : []),
            ...(filed ? [{ label: t('移出分区'), value: 'section:' }] : []),
            { label: t('新建分区…'), value: 'section:new', icon: 'plus' as const },
          ],
        },
        ...(canFile
          ? [
              {
                label: t('归入团队分区'),
                icon: 'person' as const,
                submenu: [
                  ...teamSections.map((x) => ({
                    label: pathOfSection(teamSections, x),
                    value: `team:${x.id}`,
                    checked: g.teamSectionId === x.id,
                  })),
                  ...(g.teamSectionId
                    ? [{ separator: true as const }, { label: t('移出团队分区'), value: 'team:' }]
                    : []),
                ],
              },
            ]
          : []),
        {
          label: t('通知'),
          icon: g.notifyLevel === 'off' ? 'bell-slash' : 'bell',
          submenu: NOTIFY_LEVELS.map((x) => ({
            label: x.label,
            value: `notify:${x.value}`,
            checked: g.notifyLevel === x.value,
          })),
        },
        { label: t('清除未读'), value: 'read', icon: 'check', disabled: !g.unread },
        { label: isDone(g) ? t('移回列表') : t('移出列表'), value: 'done', icon: 'checkmark-circle' },
        { label: dm ? t('私聊设置') : t('打开群信息'), value: 'info', icon: 'info' },
        ...(dm
          ? []
          : [
              { label: t('复制频道链接'), value: 'link', icon: 'link' as const },
              ...(g.members.length > 1
                ? [
                    { separator: true as const },
                    { label: t('离开频道'), value: 'leave', icon: 'arrow-left' as const, destructive: true },
                  ]
                : []),
            ]),
      ]}
      onSelect={onMenu}
    >
      <NavLink
        {...press}
        to={`/g/${g.id}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, g.id)
          e.dataTransfer.effectAllowed = 'move'
          e.currentTarget.dataset.dragging = ''
        }}
        onDragEnd={(e) => delete e.currentTarget.dataset.dragging}
        // Its bot was unshared or deleted: history only, so it steps back behind the live conversations.
        className={cx('pn-conv', dm && !g.botIds.length && 'pn-conv--closed')}
        title={dm ? where : undefined}
        data-testid={`group-item-${g.id}`}
        data-id={g.id}
        tabIndex={tabStop ? 0 : -1}
        onKeyDown={(e) =>
          keyNav(e, e.currentTarget.closest<HTMLElement>('.sidebar__scroll'), '.pn-conv', { select: true })
        }
      >
        <ConversationContent
          item={{
            id: g.id,
            name: g.name,
            group: true,
            avatarNode: <GroupAvatar group={g} size={40} />,
            kind: dm ? undefined : channelKind(g.visibility),
            tags: dm && tagged ? [{ label: 'Bot', tone: 'blue' }] : undefined,
            preview,
            draft: current ? undefined : draftOf(g.id),
            unread: rowCount(g),
            unreadDot: g.unread > 0 && !rowCount(g),
            bold: g.unread > 0 && g.notifyLevel !== 'off',
            mention: !!g.mentionCount,
            muted: g.notifyLevel === 'off',
            activity,
            alert,
          }}
        />
      </NavLink>
      <Presence>
        {leaving ? (
          <ConfirmActionDialog
            title={t('要离开「{name}」吗？', { name: g.name })}
            message={
              g.visibility === 'public'
                ? t('你的 Bot 会一并移出；这是公开频道，之后可在「浏览频道」重新加入。')
                : t('你的 Bot 会一并移出；这是私有群，之后需要成员重新邀请。')
            }
            consequences={[]}
            label={t('离开#leave')}
            done={t('已离开 {name}', { name: g.name })}
            run={() => groupsApi.leave(g.id)}
            onDone={() => {
              setLeaving(false)
              if (current) navigate('/')
            }}
            onClose={() => setLeaving(false)}
          />
        ) : null}
      </Presence>
    </ContextMenu>
  )
})

/** A machine terminal in the conversation list: its machine and directory under its name. */
function SpaceRow({ s, tabStop }: { s: TerminalSpaceDto; tabStop: boolean }) {
  return (
    <NavLink
      to={`/t/${s.id}`}
      className="pn-conv"
      title={s.cwd}
      data-testid={`terminal-item-${s.id}`}
      tabIndex={tabStop ? 0 : -1}
      onKeyDown={(e) =>
        keyNav(e, e.currentTarget.closest<HTMLElement>('.sidebar__scroll'), '.pn-conv', { select: true })
      }
    >
      <ConversationContent
        item={{
          id: s.id,
          name: s.name,
          group: true,
          avatarNode: (
            <span className="sidebar-terminal">
              <Icon name="terminal" size={18} />
            </span>
          ),
          tags: [{ label: t('终端'), tone: 'gray' }],
          preview: `${s.machineName} · ${middle(s.cwd)}`,
        }}
      />
    </NavLink>
  )
}

/** A group filed under a 团队分区 that I have not joined: opens its preview to join or ask to. */
function DirectoryRow({ d, tabStop }: { d: DirectoryGroupDto; tabStop: boolean }) {
  return (
    <NavLink
      to={`/g/${d.id}`}
      className="pn-conv pn-conv--closed"
      data-testid={`directory-item-${d.id}`}
      tabIndex={tabStop ? 0 : -1}
      onKeyDown={(e) =>
        keyNav(e, e.currentTarget.closest<HTMLElement>('.sidebar__scroll'), '.pn-conv', { select: true })
      }
    >
      <ConversationContent
        item={{
          id: d.id,
          name: d.name,
          group: true,
          avatarNode: <Avatar name={d.name} src={d.avatar ?? undefined} shape="square" size={40} />,
          kind: channelKind(d.visibility),
          tags: [{ label: d.requestId ? t('已申请') : t('未加入'), tone: d.requestId ? 'orange' : 'gray' }],
          preview: d.notice || t('{n} 人', { n: d.memberCount }),
        }}
      />
    </NavLink>
  )
}

/** 移出列表: moved out and no message since; a new one brings it back to its list. */
const isDone = (g: GroupDto) => g.doneSeq != null && g.lastSeq <= g.doneSeq

type Row = GroupDto | TerminalSpaceDto
type NavRow = Row | DirectoryGroupDto
const isSpace = (r: NavRow): r is TerminalSpaceDto => 'cwd' in r
const pathOf = (r: NavRow) => (isSpace(r) ? `/t/${r.id}` : `/g/${r.id}`)

/**
 * Groups, DMs and machine terminals together: pinned first, then the latest message (a terminal: its last opening)
 * first; a run waiting on me shows on its row.
 */
export const byPin = <R extends Row>(list: R[]) => {
  const pinned = (r: Row) => !isSpace(r) && r.pinned
  const at = (r: Row) => (isSpace(r) ? r.lastActiveAt : r.lastAt) ?? ''
  return [...list].sort((a, b) => Number(pinned(b)) - Number(pinned(a)) || at(b).localeCompare(at(a)))
}

/** 星标 / 团队分区 / my own sections / 频道 / 私信 hold the conversations; 终端 sits below them. */
type BuiltIn = 'star' | 'group' | 'dm'
type Section = {
  key: string
  label: string
  custom?: boolean
  team?: boolean
  /** My own or a team section; absent for 星标 / 频道 / 私信. */
  sec?: SidebarSectionDto
  depth: number
  children: Section[]
}
const BUILT_IN: Record<BuiltIn, string> = { star: t('星标#section'), group: t('频道'), dm: t('私聊#section') }
const SPACES = 'space'
/** Team sections' keys, apart from my own sections' ids. */
const TEAM = 't:'
const sectionOf = (g: GroupDto, own: Set<string>, team: Set<string>) =>
  g.pinned
    ? 'star'
    : g.sectionId && own.has(g.sectionId)
      ? g.sectionId
      : g.teamSectionId && team.has(g.teamSectionId)
        ? TEAM + g.teamSectionId
        : g.kind === 'dm'
          ? 'dm'
          : 'group'
/** 研发 › 支付线 › 结算: where a nested section sits, for the 移到分区 menus. */
const pathOfSection = (list: SidebarSectionDto[], sec: SidebarSectionDto): string => {
  const parent = sec.parentId && list.find((x) => x.id === sec.parentId)
  return parent ? `${pathOfSection(list, parent)} › ${sec.name}` : sec.name
}

/** Group admins file their group under a 团队分区; team admins file any group. */
const useCanFile = (g: GroupDto) => {
  const me = useSession((s) => s.user?.id)
  const manage = useTeamSections((s) => s.canManage)
  return g.kind === 'group' && (manage || !!g.members.find((m) => m.userId === me)?.isAdmin)
}
const FOLDED_KEY = 'gonggong.sidebarFolded'
const DRAG_TYPE = 'application/x-gg-group'

/**
 * Dropped on a section: 星标 stars it, a 团队分区 files it there for everyone, my section files it there for me,
 * 频道 / 私信 take it back to its default place.
 */
const fileUnder = (g: GroupDto, key: string) =>
  attempt(async () => {
    if (key === 'star') return groupsApi.prefs(g.id, { pinned: true })
    if (key.startsWith(TEAM)) {
      await teamSectionsApi.file(g.id, key.slice(TEAM.length))
      if (g.pinned || g.sectionId) await groupsApi.prefs(g.id, { pinned: false, sectionId: null })
      return
    }
    return groupsApi.prefs(g.id, { pinned: false, sectionId: key === 'group' || key === 'dm' ? null : key })
  })

/** Folded sections, kept in this browser. */
function useFolded() {
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]')
    } catch {
      return []
    }
  })
  const toggle = (key: string) => {
    const next = folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key]
    setFolded(next)
    try {
      localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
    } catch {
      // storage unavailable (private mode): the fold lasts for this page only
    }
  }
  return [folded, toggle] as const
}

/** The collapsed chat (workbench 全屏 mode): messages that arrived since it collapsed, and other chats' unread. */
export function ChatStrip({ group }: { group: GroupDto }) {
  const [seen] = useState(group.lastSeq)
  const others = useWorkspace((s) =>
    s.groups.reduce((n, g) => (g.id === group.id || g.notifyLevel === 'off' ? n : n + rowCount(g)), 0),
  )
  const fresh = group.lastSeq - seen
  return (
    <>
      <span key={group.lastSeq} className={fresh > 0 ? 'chat__strip-flash' : undefined}>
        <GroupAvatar group={group} size={28} />
      </span>
      <Badge count={fresh} />
      <Badge count={others} muted />
    </>
  )
}

/** Connection, my bots online and my machines online, in place of a window status bar. */
export function Footer({ bots, machines }: { bots: BotDto[]; machines: MachineDto[] }) {
  const status = useRealtimeStatus()
  const conn = CONN[status]
  const live = bots.filter((b) => b.presence === 'online' || b.presence === 'running').length
  const online = machines.filter((m) => m.online).length
  return (
    <footer className="sidebar__foot" data-state={status}>
      <span className="sidebar__dot" style={{ background: conn.color }} />
      <span className="sidebar__conn" aria-live="polite">
        {conn.label}
      </span>
      {bots.length ? <span>{t('{n} 个 Bot 在线', { n: live })}</span> : null}
      {machines.length ? <span>{t('{n} 台电脑在线', { n: online })}</span> : null}
    </footer>
  )
}

export function Sidebar({
  groups,
  bots,
  machines,
  spaces = [],
  header,
  embedded = false,
  onNewGroup,
  loaded,
  guide = true,
  onBindMachine,
  onNewBot,
}: SidebarProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const builder = useIsBuilder()
  // A DM with a bot counts: the first conversation is what the last step asks for.
  const chatted = groups.length > 0
  const own = useSections((s) => s.sections)
  const team = useTeamSections()
  const me = useSession((s) => s.user?.id)
  const storeUnread = useActivityMode((s) => s.onlyUnread)
  const setStoreUnread = useActivityMode((s) => s.setOnlyUnread)
  const [localUnread, setLocalUnread] = useState(false)
  const onlyUnread = embedded ? storeUnread : localUnread
  const setOnlyUnread = embedded ? setStoreUnread : setLocalUnread
  const [askingReadAll, setAskingReadAll] = useState(false)
  const [showDone, setShowDone] = useState(false)
  /** 浏览频道, or a section to create (under `parent`), rename, or delete. */
  const [dialog, setDialog] = useState<SidebarDialog | null>(null)
  const [dropAt, setDropAt] = useState('')
  const newSection = useCallback(() => setDialog({ team: false }), [])
  const notifCount = useWorkspace((s) => s.notifCount)
  const threadUnread = useThreadUnread((s) => s.unread)
  const hasAnyUnread = groups.some((g) => g.unread > 0) || notifCount > 0 || threadUnread > 0
  const unreadNow = (g: GroupDto) => g.unread > 0 && g.notifyLevel !== 'off'
  const unreadGroups = groups.filter(unreadNow)
  const anyUnread = unreadGroups.length > 0
  // Reading the last one ends the filter: the whole list comes back.
  if (onlyUnread && !anyUnread) setOnlyUnread(false)
  const openReadAll = useCallback(() => setAskingReadAll(true), [])
  const locateNextUnread = () => {
    const next = unreadGroups.find((g) => pathname !== `/g/${g.id}`) ?? unreadGroups[0]
    if (next) navigate(`/g/${next.id}`)
  }
  // The open conversation stays while it is being read.
  const shown = groups.filter((g) => !onlyUnread || unreadNow(g) || pathname === `/g/${g.id}`)
  const [hovered, setHovered] = useState(false)
  const done = shown.filter(isDone)
  const open = useHeldOrder(byPin(shown.filter((g) => !isDone(g))), hovered)
  const terminals = useHeldOrder(byPin(onlyUnread ? [] : spaces), hovered)
  const glide = useReorderGlide(open.map((g) => g.id).join())
  const [folded, toggleFold] = useFolded()
  /** The section just unfolded: its rows ease in once. */
  const [revealed, setRevealed] = useState('')
  const unfold = (key: string) => {
    setRevealed(folded.includes(key) ? key : '')
    toggleFold(key)
  }
  const ownIds = new Set(own.map((x) => x.id))
  const teamIds = new Set(team.sections.map((x) => x.id))
  const isOpen = (r: NavRow) => pathname === pathOf(r)
  const canFile = (g: GroupDto) =>
    g.kind === 'group' && (team.canManage || !!g.members.find((m) => m.userId === me)?.isAdmin)
  const outside = onlyUnread ? [] : team.directory
  // A folded section still shows what needs reading and the conversation that is open.
  const fold = <R extends Row>(key: string, all: R[]) =>
    folded.includes(key) ? all.filter((r) => isOpen(r) || (!isSpace(r) && r.unread > 0)) : all
  const keyOf = (sec: SidebarSectionDto, isTeam: boolean) => (isTeam ? TEAM + sec.id : sec.id)
  const tree = (
    list: SidebarSectionDto[],
    isTeam: boolean,
    parentId: string | null,
    depth: number,
  ): Section[] =>
    list
      .filter((x) => x.parentId === parentId)
      .map((x) => ({
        key: keyOf(x, isTeam),
        label: x.name,
        team: isTeam || undefined,
        custom: !isTeam || undefined,
        sec: x,
        depth,
        children: tree(list, isTeam, x.id, depth + 1),
      }))
  const roots: Section[] = [
    { key: 'star', label: BUILT_IN.star, depth: 1, children: [] },
    ...tree(team.sections, true, null, 1),
    ...tree(own, false, null, 1),
    { key: 'group', label: BUILT_IN.group, depth: 1, children: [] },
    { key: 'dm', label: BUILT_IN.dm, depth: 1, children: [] },
  ]
  const keysUnder = (sec: Section): string[] => [sec.key, ...sec.children.flatMap(keysUnder)]
  /** Rows filed right here, and the groups I am not in after them. */
  const direct = (key: string) => open.filter((g) => sectionOf(g, ownIds, teamIds) === key)
  const outsideIn = (key: string) => outside.filter((d) => TEAM + d.teamSectionId === key)
  /** Groups in the section and the ones nested under it: joined, and (团队分区) all of them. */
  const countOf = (sec: Section) => {
    const keys = new Set(keysUnder(sec))
    if (sec.team) {
      const joined = groups.filter((g) => g.teamSectionId && keys.has(TEAM + g.teamSectionId)).length
      return `${joined}/${joined + outside.filter((d) => keys.has(TEAM + d.teamSectionId)).length}`
    }
    return String(groups.filter((g) => g.sectionId && keys.has(g.sectionId)).length)
  }
  // 频道 and my own sections stay as places to drop into and to browse from; 团队分区 too for team admins.
  const kept = (sec: Section): boolean =>
    (!onlyUnread && (sec.key === 'group' || !!sec.custom || (!!sec.team && team.canManage))) ||
    keysUnder(sec).some((k) => direct(k).length || outsideIn(k).length)
  type Shown = Section & { rows: GroupDto[]; others: DirectoryGroupDto[]; fold: boolean; nested: Shown[] }
  /** What each section shows; a folded one keeps its whole subtree's unread and open rows, without the heads. */
  const view = (sec: Section): Shown => {
    const fold_ = folded.includes(sec.key)
    const keys = fold_ ? keysUnder(sec) : [sec.key]
    const rows = keys.flatMap(direct)
    const others = keys.flatMap(outsideIn)
    return {
      ...sec,
      fold: fold_,
      rows: fold_ ? rows.filter((g) => isOpen(g) || g.unread > 0) : rows,
      others: fold_ ? others.filter((d) => pathname === `/g/${d.id}`) : others,
      nested: fold_ ? [] : sec.children.filter(kept).map(view),
    }
  }
  const sections = roots.filter(kept).map(view)
  const flat = (sec: Shown): NavRow[] => [...sec.rows, ...sec.others, ...sec.nested.flatMap(flat)]
  const shownSpaces = fold(SPACES, terminals)
  // One tab stop for all conversation rows (the open one, else the first); ↑↓ Home End move and open.
  const rows: NavRow[] = [...sections.flatMap(flat), ...(showDone ? done : []), ...shownSpaces]
  const at = rows.findIndex(isOpen)
  const stop = rows[at]?.id ?? rows[0]?.id
  const layoutKey = `${onlyUnread ? 1 : 0}:${sections.map((s) => `${s.key}:${s.fold ? 1 : 0}:${s.rows.length}`).join(',')}:${showDone ? done.length : 0}`
  const scroll = useSelectionCapsule(pathname, at, layoutKey)
  const anything = open.length || own.length || team.sections.length || terminals.length
  const dropProps = (key: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return
      e.preventDefault()
      e.stopPropagation()
      setDropAt(key)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt('')
    },
    onDrop: (e: DragEvent) => {
      e.stopPropagation()
      setDropAt('')
      const g = groups.find((x) => x.id === e.dataTransfer.getData(DRAG_TYPE))
      if (!g || sectionOf(g, ownIds, teamIds) === key || (key.startsWith(TEAM) && !canFile(g))) return
      void fileUnder(g, key)
    },
  })
  const onSectionMenu = (sec: SidebarSectionDto, isTeam: boolean) => (v: string) => {
    const ops = isTeam ? teamSectionsApi : sectionsApi
    if (v === 'rename') setDialog({ rename: sec, team: isTeam })
    else if (v === 'child') setDialog({ parent: sec, team: isTeam })
    else if (v === 'up' || v === 'down') void attempt(() => ops.move(sec.id, v === 'up' ? -1 : 1))
    else if (v === 'delete') setDialog({ delete: sec, team: isTeam })
  }
  const head = (key: string, label: ReactNode, collapsed: boolean, actions?: ReactNode) => (
    <div className="sidebar__sechead">
      <button
        type="button"
        className="sidebar__head sidebar__fold"
        aria-expanded={!collapsed}
        onClick={() => unfold(key)}
      >
        <Icon name="chevron-right" size={11} className="sidebar__chev" />
        {label}
      </button>
      {actions}
    </div>
  )
  const actionsOf = (sec: Section) => {
    if (sec.key === 'group')
      return (
        <button
          type="button"
          className="sidebar__add"
          title={t('浏览频道')}
          aria-label={t('浏览频道')}
          onClick={() => setDialog('browse')}
        >
          <Icon name="globe" size={13} />
        </button>
      )
    const mine = sec.sec
    if (!mine || (sec.team && !team.canManage)) return null
    const siblings = (sec.team ? team.sections : own).filter((x) => x.parentId === mine.parentId)
    const i = siblings.indexOf(mine)
    return (
      <PullDownButton
        icon="more"
        size="small"
        variant="plain"
        indicator={false}
        align="end"
        portal
        aria-label={t('{name} 分区操作', { name: mine.name })}
        items={[
          { label: t('重命名…'), value: 'rename', icon: 'textformat' },
          ...(sec.depth < SECTION_MAX_DEPTH
            ? [{ label: t('新建子分区…'), value: 'child', icon: 'plus' as const }]
            : []),
          { label: t('上移'), value: 'up', icon: 'chevron-up', disabled: i === 0 },
          { label: t('下移'), value: 'down', icon: 'chevron-down', disabled: i === siblings.length - 1 },
          { separator: true },
          { label: t('删除分区'), value: 'delete', icon: 'trash', destructive: true },
        ]}
        onSelect={onSectionMenu(mine, !!sec.team)}
      />
    )
  }
  const renderSection = (sec: Shown): ReactNode => (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this groups links
    <div
      key={sec.key}
      role="group"
      aria-label={sec.label}
      className={cx('sidebar__section', dropAt === sec.key && 'sidebar__section--drop')}
      style={sec.depth > 1 ? { paddingLeft: (sec.depth - 1) * 12 } : undefined}
      {...dropProps(sec.key)}
    >
      {head(
        sec.key,
        <>
          {sec.label}
          {sec.team && sec.depth === 1 ? <span className="sidebar__teamtag">{t('团队')}</span> : null}
          {sec.sec && loaded ? (
            <span className="sidebar__count">
              <RollingNumber value={countOf(sec)} />
            </span>
          ) : null}
        </>,
        sec.fold,
        actionsOf(sec),
      )}
      <div className={cx('sidebar__list sidebar__list--convs', revealed === sec.key && 'sidebar__reveal')}>
        {sec.rows.map((g) => row(g, sec.key !== 'dm'))}
        {sec.others.map((d) => (
          <DirectoryRow key={d.id} d={d} tabStop={d.id === stop} />
        ))}
        {loaded &&
        sec.sec &&
        !sec.fold &&
        !keysUnder(sec).some((k) => direct(k).length || outsideIn(k).length) ? (
          <div className="sidebar__drophint">{t('把会话拖到这里')}</div>
        ) : null}
      </div>
      {sec.nested.map(renderSection)}
    </div>
  )
  const row = (g: GroupDto, tagged = true) => (
    <GroupRow
      key={g.id}
      g={g}
      current={isOpen(g)}
      tabStop={g.id === stop}
      tagged={tagged}
      onNewSection={newSection}
    />
  )
  const unreadButton = (
    <button
      type="button"
      className={cx(
        'shellbar__unread',
        anyUnread && 'shellbar__unread--any',
        onlyUnread && 'shellbar__unread--on',
      )}
      data-testid="unreads-item"
      aria-pressed={onlyUnread}
      aria-label={t('未读')}
      title={onlyUnread ? t('显示全部会话') : anyUnread ? t('只看有未读的会话') : t('没有未读消息')}
      disabled={!anyUnread && !onlyUnread}
      onClick={() => (anyUnread || onlyUnread) && setOnlyUnread(!onlyUnread)}
    >
      <span>{t('未读')}</span>
      {anyUnread && !onlyUnread ? <span className="shellbar__unread-dot" aria-hidden="true" /> : null}
    </button>
  )
  const body = (
    <>
      {!embedded ? header : null}
      {!embedded && anything ? <div className="sidebar__filter">{unreadButton}</div> : null}
      {onlyUnread ? (
        <div className="sidebar__unreadbar">
          <span>{t('只看未读 · {n}', { n: unreadGroups.length })}</span>
          {unreadGroups.length > 0 ? (
            <span className="sidebar__unread-actions">
              <button type="button" className="sidebar__readall" onClick={locateNextUnread}>
                {t('定位未读')}
              </button>
              <button type="button" className="sidebar__readall" onClick={() => setAskingReadAll(true)}>
                {t('全部已读#action')}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      <div
        ref={scroll}
        className="sidebar__scroll"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        <div>
          {guide && loaded && !(machines.length && bots.length && chatted) ? (
            <SetupGuide
              bound={machines.length > 0}
              hasBot={bots.length > 0}
              chatted={chatted}
              onBindMachine={onBindMachine}
              onNewBot={onNewBot}
              onNewGroup={onNewGroup}
            />
          ) : null}
          <section ref={glide} aria-label={t('会话#list')}>
            {anything ? (
              sections.map(renderSection)
            ) : (
              <div className="sidebar__list sidebar__list--convs">
                {loaded ? (
                  builder && bots.length ? (
                    <div className="sidebar__empty sidebar__empty--action">
                      <span>{t('还没有会话')}</span>
                      <Button size="small" onClick={onNewGroup}>
                        {t('发起会话')}
                      </Button>
                    </div>
                  ) : (
                    <div className="sidebar__empty">{t('被拉进群后，会话会出现在这里')}</div>
                  )
                ) : null}
              </div>
            )}
            {anything && !onlyUnread ? (
              team.canManage ? (
                <div className="sidebar__newsection-menu">
                  <PullDownButton
                    label={t('新建分区')}
                    icon="plus"
                    size="small"
                    variant="plain"
                    indicator={false}
                    items={[
                      { label: t('个人分区…'), value: 'section', icon: 'person' },
                      { label: t('团队分区…'), value: 'teamSection', icon: 'contacts' },
                    ]}
                    onSelect={(v) => setDialog({ team: v === 'teamSection' })}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="sidebar__newsection"
                  onClick={() => setDialog({ team: false })}
                >
                  <Icon name="plus" size={11} />
                  {t('新建分区')}
                </button>
              )
            ) : null}
          </section>
          {done.length ? (
            <section>
              <button
                type="button"
                className="sidebar__head sidebar__fold"
                aria-expanded={showDone}
                onClick={() => setShowDone(!showDone)}
              >
                <Icon name="chevron-right" size={11} className="sidebar__chev" />
                {t('已移出 · {n}', { n: done.length })}
              </button>
              {showDone ? (
                <div className="sidebar__list sidebar__reveal">{done.map((g) => row(g))}</div>
              ) : null}
            </section>
          ) : null}
          {terminals.length ? (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this groups links
            <div role="group" aria-label={t('终端')} className="sidebar__section">
              {head(SPACES, t('终端 · {n}', { n: terminals.length }), folded.includes(SPACES))}
              <div
                className={cx('sidebar__list sidebar__list--convs', revealed === SPACES && 'sidebar__reveal')}
              >
                {shownSpaces.map((s) => (
                  <SpaceRow key={s.id} s={s} tabStop={s.id === stop} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <Footer bots={bots} machines={machines} />
      <SidebarDialogHost dialog={dialog} onClose={() => setDialog(null)} />
      <ReadAllDialog
        open={askingReadAll}
        disabled={!hasAnyUnread}
        onOpen={openReadAll}
        onClose={() => setAskingReadAll(false)}
      />
    </>
  )
  return embedded ? body : <div className="sidebar">{body}</div>
}
