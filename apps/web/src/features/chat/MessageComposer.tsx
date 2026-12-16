import type { BotDto, GroupDto, MessageDto } from '@gonggong/protocol'
import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useSession } from '../../app/session'
import { useIsMobile } from '../../app/viewport'
import { useWorkbench } from '../../app/workbench'
import { useWorkspace } from '../../app/workspace'
import { cx } from '../../lib/cx'
import { Checkbox, Composer, Presence, toast, useEscape, useOutsidePress, usePresence } from '../../ui'
import { sendCommand } from '../artifacts/actions'
import { CanvasBotPicker, useArtifactBots, useCanvasBot } from '../artifacts/CanvasBotPicker'
import { CanvasPageChips, ContextChips, ForegroundChip } from '../artifacts/ContextChips'
import { useCanvasChat } from '../artifacts/chatRoot'
import {
  artifactContextOf,
  type CanvasContext,
  clearContext,
  requestDesignPanel,
  useCanvasContext,
} from '../artifacts/context'
import { setEditing, useEditing, useEditingOf } from '../artifacts/editing'
import { useGroupArtifacts } from '../artifacts/groupArtifacts'
import { setArtifactPage, useShownPage } from '../artifacts/page'
import { useArtifactCommands } from '../artifacts/pluginCommands'
import { artifactSlash, commandSelection, parseArtifactSlash, selectedScreenIds } from '../artifacts/slash'
import { useArtifactEntry } from '../artifacts/store'
import { AttachmentChips, FilePickers, QuoteChip, useUploads } from '../attachments/ComposerAttachments'
import { useQuote } from '../attachments/quote'
import { ConnectorDialog } from '../connectors/ConnectorDialog'
import { ConnectorHints } from '../connectors/ConnectorHints'
import { ConnectorMenu } from '../connectors/ConnectorMenu'
import { useConnectors } from '../connectors/store'
import { tryDraft } from '../connectors/tryDraft'
import { openCreation, useCreationPlugins } from '../plugins/store'
import { AppendBanner } from '../runs/AppendBanner'
import { appendsHere, useAppend } from '../runs/append'
import { BotPresenceHint } from './BotPresenceHint'
import {
  type Candidate,
  CandidatePopover,
  placeCommand,
  type Section,
  useCandidates,
} from './ComposerCandidates'
import { ComposerPerch } from './ComposerPerch'
import { useCite } from './cite'
import { startEditing } from './editing'
import { mentions, useMention } from './mention'
import { pendingOwner, reusedClientId, type SendBody, sendPending, usePending } from './pending'
import { mentionedBots, type Picks, RunConfigChips, TaskBotPicker } from './RunConfigChips'
import { useRecalled } from './recalled'
import { filterTaskBots } from './TaskShareDialog'
import './composer.css'
import { t } from '../../i18n'

/** The input grows with its content up to this height (and 40% of the window), then scrolls. */
const MAX_INPUT_PX = 240
// Same rule as the server's mentionsAll, minus the code-span exclusion.
const MENTIONS_ALL = /(^|[^A-Za-z0-9._%+-])@所有人/

/** Bare `@` / `/` only open the candidate list; they are not a message. */
const hasText = (value: string) => !['', '@', '/'].includes(value.trim())

/** The artifact the composer works on: the canvas selection's, else the group's active artifact tab's. */
function useArtifactTarget(groupId: string, editing: CanvasContext | null) {
  const canvas = useCanvasContext((s) => (s.context?.groupId === groupId ? s.context : null)) ?? editing
  const active = useWorkbench((s) => s.benches[groupId]?.active ?? null)
  const tabId = active?.startsWith('artifact:') ? active.slice('artifact:'.length) : ''
  const entry = useArtifactEntry(canvas?.artifactId ?? tabId)
  if (canvas) return { artifactId: canvas.artifactId, botId: canvas.botId }
  return tabId ? { artifactId: tabId, botId: entry?.artifact?.botId ?? null } : null
}

/** The artifact tab in front of the group's workbench: the soft 正在看 hint of an @Bot message (plan 原型协作 P1). */
function useForeground(groupId: string) {
  return useWorkbench((s) => {
    if (!s.open || s.groupId !== groupId) return null
    const bench = s.benches[groupId]
    const tab = bench?.tabs.find((x) => x.kind === 'artifact' && `artifact:${x.artifactId}` === bench.active)
    return tab?.kind === 'artifact' ? tab : null
  })
}

/** sessionStorage key of a group's (or one of its threads') unsent draft. */
export const draftKey = (groupId: string, thread?: string) =>
  `gonggong:draft:${groupId}${thread ? `:${thread}` : ''}`
function loadDraft(key: string) {
  try {
    return sessionStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
const taskBotKey = (groupId: string) => `gg.task.bot:${groupId}`
function loadTaskBot(groupId: string): string | null {
  try {
    return localStorage.getItem(taskBotKey(groupId))
  } catch {
    return null
  }
}
function rememberTaskBot(groupId: string, botId: string) {
  try {
    localStorage.setItem(taskBotKey(groupId), botId)
  } catch {}
}
/** After a send: drops the stored draft unless it was edited meanwhile, also when the composer is already gone. */
function dropDraft(key: string, sent: string) {
  try {
    if (sessionStorage.getItem(key) === sent) sessionStorage.removeItem(key)
  } catch {}
}

/** UUID v4 without crypto.randomUUID, which only exists in secure contexts (plain-http LAN access lacks it). */
export function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export type CanvasChatTarget = {
  rootId: string
  artifactId: string
  botId: string | null
  designSystem?: boolean
}

export const MessageComposer = memo(function MessageComposer({
  group,
  onSent,
  dropFiles,
  thread,
  canvasChat,
  lastEditable,
  initialConnector,
  onConnectorOpened,
  addressee,
  onMentions,
  replyInThread = false,
}: {
  group: GroupDto
  onSent: (m: MessageDto) => void
  /** Filled with the upload entry point, so files dropped anywhere on the chat attach here. */
  dropFiles?: RefObject<((files: File[]) => void) | null>
  /**
   * Replies in the thread of this root (plan 话题). Cited text and the canvas belong to the main composer, so this
   * one leaves them alone; 打断并追加 goes to the composer of the run's own conversation.
   */
  thread?: string
  /**
   * The canvas's own composer: everything typed here goes to the artifact's 画布 AI 对话 (its bot unless another is
   * @-ed), never to the group. It owns the canvas selection while the canvas is in front. `designSystem`: the
   * canvas has a design-system panel, opened from under the input.
   */
  canvasChat?: CanvasChatTarget
  /** ↑ in the empty composer edits this message (my latest, while still editable). */
  lastEditable?: () => MessageDto | undefined
  /** `?connector=<id>` deep link (e.g. connector_expiring notification): opens its dialog once loaded. */
  initialConnector?: string | null
  onConnectorOpened?: () => void
  /** A message @-ing no bot goes to this one, as if it were @-ed (主页 and its threads). */
  addressee?: BotDto | null
  onMentions?: (ids: string[]) => void
  /** Bot replies to a main-timeline message open a thread of it (主页). */
  replyInThread?: boolean
}) {
  const mobile = useIsMobile()
  /** The conversation this composer writes to: drafts, quotes and @s are per conversation. */
  const scope = thread ?? canvasChat?.rootId
  const chatRoot = canvasChat?.rootId
  const key = draftKey(group.id, scope)
  const [prevKey, setPrevKey] = useState(key)
  const [draft, setDraft] = useState(() => loadDraft(key))
  if (key !== prevKey) {
    setPrevKey(key)
    setDraft(loadDraft(key))
  }
  const [prevGroupId, setPrevGroupId] = useState(group.id)
  const [pickedTaskBotId, setPickedTaskBotId] = useState<string | null>(() => loadTaskBot(group.id))
  if (group.id !== prevGroupId) {
    setPrevGroupId(group.id)
    setPickedTaskBotId(loadTaskBot(group.id))
  }
  const [alsoSent, setAlsoSent] = useState(false)
  /** The group's composer-wide stores (cite, 正在编辑) speak to the main composer only. */
  const main = scope ? '' : group.id
  /** The canvas selection goes to the canvas's own composer while one is in front, else to the main composer. */
  const canvasInFront = useCanvasChat((s) => !!s.byGroup[group.id])
  const canvasScope = canvasChat ? group.id : main && !canvasInFront ? group.id : ''
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(0)
  /** A refused send or artifact command shakes the box (the toast says why; the draft is back for another Enter). */
  const [shake, setShake] = useState(false)
  const [picks, setPicks] = useState<Picks>({})
  /** Variations ×n: the next message asks for n variations of the selected screens. */
  const [variations, setVariations] = useState<number | null>(null)
  /** Member dismissed implicit canvas Bot routing for this message (keeps selection chips intact). */
  const [bypassCanvasBot, setBypassCanvasBot] = useState(false)
  const meId = useSession((s) => s.user?.id)
  const allBots = useWorkspace((s) => s.bots)
  const groupBotStates = useWorkspace((s) => s.botStates[group.id])
  const groupBots = allBots.filter((b) => group.botIds.includes(b.id))
  const isTask = group.kind === 'task'
  const taskBots = isTask ? filterTaskBots(group, allBots, meId, groupBotStates) : []
  const selectedTaskBot = isTask
    ? (taskBots.find((b) => b.id === pickedTaskBotId) ??
      taskBots.find((b) => group.botIds.includes(b.id)) ??
      taskBots.find((b) => b.presence === 'online' || b.presence === 'running') ??
      taskBots[0] ??
      null)
    : null
  const hasTaskBot = !isTask || !!selectedTaskBot
  const artifactBots = useArtifactBots()
  const plugins = useCreationPlugins(group.id)
  const pluginsOn = useSession((s) => !!s.tenancy?.pluginsEnabled)
  // Loaded up front too: the run's process names a connector's MCP calls by its title (mcpLabel).
  const connectors = useConnectors(group.id, pluginsOn)
  const [connectorMenu, setConnectorMenu] = useState(false)
  const [connectorId, setConnectorId] = useState<string | null>(null)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const appending = useAppend((s) => appendsHere(s.target, group.id, scope))
  const mentioned = mentionedBots(draft, groupBots)
  // Mirrors the server: a dm with a single bot needs no @ (appends excepted); run options skip commands.
  const soleDm = group.kind === 'dm' && groupBots.length === 1 && !appending
  const command = draft.trimStart().startsWith('/')
  const selection = useCanvasContext((s) => (s.context?.groupId === canvasScope ? s.context : null))
  // 正在编辑: without a canvas selection, the whole artifact goes along with every message.
  const editing = useEditingOf(main)
  const groupArtifacts = useGroupArtifacts(group.id)
  const edited = editing ? groupArtifacts.find((a) => a.id === editing.artifactId) : undefined
  const editingContext: CanvasContext | null =
    editing && !selection
      ? {
          groupId: main,
          artifactId: editing.artifactId,
          title: edited?.title ?? editing.title,
          botId: edited?.botId ?? null,
          items: [],
        }
      : null
  const canvas = selection ?? editingContext
  const canvasKey = canvas ? `${canvas.artifactId}:${canvas.items.map((i) => i.key).join(',')}` : ''
  // …and a plain message sent with the canvas selected goes to the artifact's bot; from the canvas's composer, to the
  // AI picked under its input.
  const canvasPick = useCanvasBot(canvasChat?.artifactId ?? '')
  const botOfCanvas = canvasChat ? (canvasPick.bot?.id ?? null) : canvas ? canvas.botId : undefined
  const rawCanvasBot =
    botOfCanvas !== undefined && !appending && !command && !mentioned.length && !soleDm
      ? canvasChat
        ? canvasPick.bot
        : (groupBots.find((b) => b.id === botOfCanvas) ?? null)
      : null
  const canvasBotBypassed = bypassCanvasBot && !canvasChat && !!rawCanvasBot
  const canvasBot = canvasBotBypassed ? null : rawCanvasBot
  const addressed =
    addressee && !mentioned.length && !soleDm && !command && !appending && !canvasBot ? addressee : null
  const targets =
    !mentioned.length && soleDm && !command
      ? groupBots
      : canvasBot
        ? [canvasBot]
        : isTask && !mentioned.length && !command && selectedTaskBot
          ? [selectedTaskBot]
          : addressed
            ? [addressed]
            : mentioned
  const mentionKey =
    onMentions && !command && !appending && !canvasBot ? mentioned.map((b) => b.id).join(',') : ''
  useLayoutEffect(() => {
    onMentions?.(mentionKey ? mentionKey.split(',') : [])
  }, [mentionKey, onMentions])
  const target = useArtifactTarget(canvasChat ? '' : canvasScope, editingContext)
  const artifact =
    canvasChat && !selection
      ? { artifactId: canvasChat.artifactId, botId: canvasChat.botId }
      : (selection ?? target)
  const front = useForeground(canvasChat ? '' : group.id)
  const frontEntry = useArtifactEntry(front?.artifactId ?? '')
  /** The foreground artifact the member removed from the next message; another one in front shows again. */
  const [noFront, setNoFront] = useState<string | null>(null)
  const foreground =
    front && !canvas && mentioned.length && !command && !appending && noFront !== front.artifactId
      ? {
          artifactId: front.artifactId,
          title:
            groupArtifacts.find((a) => a.id === front.artifactId)?.title ||
            frontEntry?.artifact?.title ||
            front.title ||
            t('作品'),
        }
      : null
  // The canvas's own composer: the one page or folder opened in its list is what the message is about, short of a selection.
  const chatManifest = useArtifactEntry(canvasChat?.artifactId ?? '')?.artifact?.manifest
  const chatPage = useShownPage(canvasChat?.artifactId ?? '', chatManifest)
  const soloPage = chatManifest?.screens.find((x) => x.id === chatPage) ?? null
  const soloFolder = chatManifest?.groups?.find((x) => x.id === chatPage) ?? null
  const soloTitle = soloPage?.title ?? soloFolder?.title ?? null
  const hasCanvasBot =
    !canvasChat ||
    !!canvasPick.bot ||
    (!!canvasChat.botId && allBots.some((b) => b.id === canvasChat.botId)) ||
    groupBots.length > 0
  const artifactBot =
    mentioned[0] ??
    (canvasChat ? canvasBot : null) ??
    allBots.find((b) => b.id === artifact?.botId) ??
    groupBots[0] ??
    artifactBots[0] ??
    null
  const hasScreens = selectedScreenIds(canvas).length > 0
  const slashList = artifactSlash(useArtifactCommands(artifact?.artifactId))
  const artifactCandidates: Candidate[] = artifact
    ? slashList.map((c) => {
        const off = c.needsScreen && !hasScreens
        return {
          key: `artifact:${c.command}`,
          icon: 'grid',
          label: `/${c.label}`,
          mono: false,
          hint: off ? t('先在画布上选中页面') : c.hint,
          insert: `/${c.label}`,
          ...(off ? { disabled: true } : {}),
        }
      })
    : []
  const sending = useRef(false)
  const uploads = useUploads(group.id)
  useEffect(() => {
    if (dropFiles) dropFiles.current = uploads.add
  })
  const quote = useQuote((s) =>
    s.quote?.groupId === group.id && s.quote.threadRootId === scope ? s.quote : null,
  )
  const canvasFocus = useCanvasContext((s) => s.focus)
  const editingFocus = useEditing((s) => s.focus)
  const wrapRef = useRef<HTMLDivElement>(null)
  const imagePicker = useRef<HTMLInputElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const listId = useId()
  /** Caret to restore right after a picked candidate is rendered, before any further keystroke. */
  const pendingCaret = useRef<number | null>(null)

  // Drafts survive switching groups (ChatView remounts per group) and reloads of the tab.
  useEffect(() => {
    try {
      if (draft) sessionStorage.setItem(key, draft)
      else sessionStorage.removeItem(key)
    } catch {
      // Storage can be unavailable (private mode, quota); the draft then lives only in memory.
    }
  }, [key, draft])

  // Deep link `?connector=<id>`: open ConnectorDialog once loaded, then strip query param.
  useEffect(() => {
    if (!initialConnector || !pluginsOn || connectors === undefined) return
    if (connectors.some((c) => c.id === initialConnector)) setConnectorId(initialConnector)
    else toast({ type: 'error', message: t('无法打开连接器，请确认已在市场安装并启用') })
    onConnectorOpened?.()
  }, [initialConnector, pluginsOn, connectors, onConnectorOpened])

  // The canvas selection belongs to its group: switching groups drops it.
  useEffect(() => {
    const c = useCanvasContext.getState().context
    if (c && c.groupId !== group.id) clearContext()
  }, [group.id])
  useEffect(() => {
    if (!canvas) setVariations(null)
  }, [canvas])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset bypass whenever canvas selection or artifact changes
  useEffect(() => {
    setBypassCanvasBot(false)
  }, [canvasKey])
  // 继续对话 hands the focus over; an artifact deleted meanwhile ends its 正在编辑.
  useEffect(() => {
    if (editingFocus && main) input.current?.focus()
  }, [editingFocus, main])
  useEffect(() => {
    if (editing && groupArtifacts.length && !edited) setEditing(main, null)
  }, [editing, groupArtifacts, edited, main])
  // Add to Chat (⌘L) hands the focus over.
  useEffect(() => {
    if (canvasFocus && canvasScope && useCanvasContext.getState().context?.groupId === canvasScope)
      input.current?.focus()
  }, [canvasFocus, canvasScope])

  useLayoutEffect(() => {
    const pos = pendingCaret.current
    if (pos === null || !input.current) return
    pendingCaret.current = null
    input.current.focus()
    input.current.setSelectionRange(pos, pos)
  })

  const {
    token,
    names,
    sections,
    items: candidates,
    empty,
  } = useCandidates(group, dismissed ? null : draft.slice(0, caret), plugins, artifactCandidates, !!scope)
  const current = Math.min(active, candidates.length - 1)
  const open = sections.length > 0
  const popoverShown = Boolean(token && (open || empty))
  const popPresence = usePresence(popoverShown)
  const lastPop = useRef<{
    char: '@' | '/' | '#'
    sections: Section[]
    empty: string | null
    active: Candidate | undefined
  } | null>(null)
  if (popoverShown && token)
    lastPop.current = { char: token.char, sections, empty, active: candidates[current] }

  useEscape(() => setDismissed(true), popoverShown)
  useOutsidePress([wrapRef], () => setDismissed(true), popoverShown)
  useEscape(() => setConnectorMenu(false), connectorMenu)
  useOutsidePress([wrapRef], () => setConnectorMenu(false), connectorMenu)

  const focused = () => (document.activeElement === input.current ? input.current : null)

  const change = (value: string, at?: number) => {
    // Toolbar buttons edit while the input may not be focused: put the caret right after their insert.
    const typed = at === undefined && focused() !== null
    const pos = at ?? (typed ? (input.current?.selectionStart ?? value.length) : value.length)
    if (!typed) pendingCaret.current = pos
    if (connectorMenu) setConnectorMenu(false)
    setDraft(value)
    setCaret(pos)
    setDismissed(false)
    setActive(0)
  }

  const cited = useCite((s) => (s.pending?.groupId === main ? s.pending : null))
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per handed-over text, onto the draft it was rendered with
  useEffect(() => {
    if (!cited) return
    useCite.setState({ pending: null })
    change(`${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${cited.text} `)
  }, [cited])

  const mention = useMention((s) =>
    s.pending?.groupId === group.id && s.pending.threadRootId === scope ? s.pending : null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per handed-over name, onto the draft it was rendered with
  useEffect(() => {
    if (!mention) return
    useMention.setState({ pending: null })
    if (mentions(draft, mention.name)) return input.current?.focus()
    // The caret survives the blur caused by clicking the card.
    const c = input.current?.selectionStart ?? draft.length
    const insert = `${c > 0 && !/\s/.test(draft[c - 1] ?? '') ? ' ' : ''}@${mention.name} `
    change(draft.slice(0, c) + insert + draft.slice(c), c + insert.length)
  }, [mention])

  const recalled = useRecalled((s) =>
    s.pending?.groupId === group.id && s.pending.threadRootId === scope ? s.pending : null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per handed-over message, onto the draft it was rendered with
  useEffect(() => {
    if (!recalled) return
    useRecalled.setState({ pending: null })
    change(draft.trim() ? `${recalled.body}\n${draft}` : recalled.body, recalled.body.length)
    if (recalled.quote) useQuote.getState().set(recalled.quote)
    if (recalled.files.length) uploads.add(recalled.files)
  }, [recalled])

  const back = usePending((s) =>
    s.back?.p.groupId === group.id && s.back.p.req.threadRootId === scope && s.back.p.owner === pendingOwner()
      ? s.back
      : null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per handed-back message, onto the draft it was rendered with
  useEffect(() => {
    if (!back) return
    usePending.setState({ back: null })
    const { req, draft: d } = back.p
    // Only the text joins a draft in progress; its quote, 追加, run options and 同时发送 win over the returned ones.
    const merged = draft.trim() ? `${draft}\n${req.body}` : req.body
    change(merged, merged.length)
    if (d.quote && !quote) useQuote.getState().set(d.quote)
    if (d.append && !appending) useAppend.getState().start(d.append)
    uploads.restore(d.uploads)
    setPicks((cur) => ({ ...d.picks, ...cur }))
    setAlsoSent((cur) => cur || d.alsoSent)
    // A refusal is the server's no; taking it back is the user's own move and needs no alarm.
    if (back.refused) setShake(true)
  }, [back])

  const pick = (c: Candidate) => {
    if (!token) return
    if (c.plugin || c.artifact) {
      const start = draft.slice(0, caret).lastIndexOf(token.char)
      change(draft.slice(0, start) + draft.slice(caret), start)
      if (c.artifact) return setEditing(main, { artifactId: c.artifact.id, title: c.artifact.title })
      return c.plugin && openCreation({ groupId: group.id, pluginId: c.plugin })
    }
    if (token.char === '/' && token.mid && !c.skill) {
      const { next, pos } = placeCommand(draft, caret, c.insert, names)
      pendingCaret.current = pos
      setDraft(next)
      setCaret(pos)
      return
    }
    const start = draft.slice(0, caret).lastIndexOf(token.char)
    const insert = `${c.insert} `
    const next = draft.slice(0, start) + insert + draft.slice(caret)
    const pos = start + insert.length
    pendingCaret.current = pos
    setDraft(next)
    setCaret(pos)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (connectorMenu) return
    if (
      e.key === 'ArrowUp' &&
      !draft &&
      !uploads.items.length &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      const m = lastEditable?.()
      if (m) {
        e.preventDefault()
        startEditing(m.id, input.current)
      }
      return
    }
    if (!candidates.length) {
      if (empty && e.key === 'Escape') {
        e.preventDefault()
        setDismissed(true)
      }
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((current + step + candidates.length) % candidates.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      const c = candidates[current]
      if (c && !c.disabled) pick(c)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setDismissed(true)
    }
  }

  /** Variations ×n, or a leading artifact command: POST …/commands instead of a message. */
  const artifactRequest = () => {
    if (!artifact || !artifactBot) return null
    if (variations && canvas && !canvasBotBypassed)
      return {
        command: 'variations' as const,
        count: variations,
        text: draft.trim(),
        screenIds: selectedScreenIds(canvas),
      }
    const slash = parseArtifactSlash(draft, slashList)
    if (!slash || (slash.slash.needsScreen && !hasScreens)) return null
    return {
      command: slash.slash.command,
      ...(slash.text ? { text: slash.text } : {}),
      ...commandSelection(canvas),
    }
  }

  const sendArtifactCommand = async (req: NonNullable<ReturnType<typeof artifactRequest>>) => {
    if (!artifact || !artifactBot || sending.current) return
    sending.current = true
    setBusy(true)
    const body = draft
    const ok = await sendCommand(artifact.artifactId, { ...req, botId: artifactBot.id }, artifactBot)
    sending.current = false
    setBusy(false)
    if (!ok) return setShake(true)
    setSent((n) => n + 1)
    dropDraft(key, body)
    setDraft((d) => (d === body ? '' : d))
    setVariations(null)
    if (selection) clearContext()
  }

  const send = async () => {
    if (!hasCanvasBot || !hasTaskBot) return
    const artifactReq = artifactRequest()
    if (artifactReq) return sendArtifactCommand(artifactReq)
    if (variations) return
    const body = draft
    const attachmentIds = uploads.ids
    if (sending.current || uploads.uploading || (!body.trim() && !attachmentIds.length)) return
    const q = quote && { kind: quote.kind, id: quote.id }
    const target = useAppend.getState().target
    const appendTo = appendsHere(target, group.id, scope) ? (target?.runId ?? null) : null
    const runOptions: Picks = {}
    for (const b of targets) {
      const pick = picks[b.id]
      if (pick) runOptions[b.id] = pick
    }
    const req: SendBody = {
      body: addressed ? `@${addressed.name} ${body}` : body,
      clientId: '',
      attachmentIds,
      quote: q,
      appendTo,
      ...(thread ? { threadRootId: thread, alsoSent } : chatRoot ? { threadRootId: chatRoot } : {}),
      ...(replyInThread && !thread && !chatRoot ? { replyInThread: true } : {}),
    }
    if (Object.keys(runOptions).length) req.runOptions = runOptions
    if (canvasChat && canvasBot) req.botId = canvasBot.id
    else if (isTask && !mentioned.length && !command && selectedTaskBot) req.botId = selectedTaskBot.id
    const sendWithCanvas = !!canvas && (!bypassCanvasBot || mentioned.length > 0)
    if (sendWithCanvas && canvas) req.artifactContext = artifactContextOf(canvas)
    else if (canvasChat && chatPage)
      req.artifactContext = { artifactId: canvasChat.artifactId, page: chatPage }
    if (foreground) req.foregroundArtifactId = foreground.artifactId
    // One taken back with an unknown fate keeps its clientId only if resent exactly as before, so the server dedupes it.
    req.clientId = reusedClientId(group.id, req) ?? uuid()
    // Shown in the timeline at once (发送中, then 发送失败 with 重发), so the composer is free for the next one;
    // one the server refuses comes back here (see `back`).
    void sendPending(
      {
        groupId: group.id,
        req,
        draft: { quote, uploads: uploads.items, append: appendTo ? target : null, picks, alsoSent },
      },
      // The canvas's AI 对话 picks its own copy up from realtime.
      chatRoot ? () => {} : onSent,
    )
    setSent((n) => n + 1)
    if (appendTo) useAppend.getState().clear()
    dropDraft(key, body)
    setDraft((d) => (d === body ? '' : d))
    setPicks({})
    setNoFront(null)
    setAlsoSent(false)
    setBypassCanvasBot(false)
    uploads.clear()
    if (q) useQuote.getState().clear()
    if (selection && sendWithCanvas) clearContext()
  }

  const pageChips = !!canvasChat && (!!selection || !!soloTitle)
  const connectorTool = pluginsOn
    ? [
        {
          icon: 'link' as const,
          label: t('外部连接'),
          onClick: () => {
            setDismissed(true)
            setConnectorMenu((v) => !v)
          },
        },
      ]
    : []
  // The canvas's composer: no @ or / to learn, the AI picked bottom right gets the message.
  const canvasTools = canvasChat
    ? [
        { icon: 'image' as const, label: t('图片'), onClick: () => imagePicker.current?.click() },
        { icon: 'paperclip' as const, label: t('附件'), onClick: () => filePicker.current?.click() },
        ...connectorTool,
        ...(canvasChat.designSystem
          ? [
              {
                icon: 'palette' as const,
                label: t('设计系统'),
                text: t('设计系统'),
                onClick: () => requestDesignPanel(canvasChat.artifactId),
              },
            ]
          : []),
      ]
    : []
  const chips =
    appending || quote || (canvasChat ? pageChips : canvas) || foreground || uploads.shown.length > 0
  return (
    <div
      ref={wrapRef}
      className={cx('composer', shake && 'composer--shake')}
      onAnimationEnd={(e) => e.animationName === 'composer-shake' && setShake(false)}
    >
      <FilePickers uploads={uploads} imageRef={imagePicker} fileRef={filePicker} />
      <BotPresenceHint groupId={group.id} bots={targets} />
      {pluginsOn ? (
        <ConnectorHints
          groupId={group.id}
          draft={draft}
          mentioned={mentioned}
          bots={groupBots}
          onDraft={(text) => change(text)}
          onConnect={(c) => setConnectorId(c.id)}
        />
      ) : null}
      <div className="composer__stage">
        {!onMentions && !mobile && !canvasChat && !chips ? (
          <ComposerPerch
            bots={targets.filter((bot) => thread || bot.id !== addressee?.id)}
            drafting={draft.length > 0}
            gaze={
              draft.length
                ? [Math.max(-0.7, Math.min(0.7, (caret / Math.max(draft.length, 1)) * 1.4 - 0.7)), 0.35]
                : [0, 0.2]
            }
          />
        ) : null}
        <Composer
          value={draft}
          onChange={change}
          onCaretChange={setCaret}
          onEmojiOpenChange={(open) => {
            setEmojiOpen(open)
            if (open) {
              setDismissed(true)
              setConnectorMenu(false)
            }
          }}
          onSend={() => void send()}
          canSend={
            hasCanvasBot &&
            hasTaskBot &&
            (variations ? hasText(draft) : (hasText(draft) || uploads.items.length > 0) && !uploads.uploading)
          }
          busy={busy}
          sent={sent}
          onFiles={uploads.add}
          maxInputHeight={Math.min(MAX_INPUT_PX, window.innerHeight * 0.4)}
          placeholder={
            addressed
              ? t('输入任务，发给 @{name}', { name: addressed.name })
              : thread
                ? soleDm
                  ? t('回复话题，直接发送即可触发 Bot')
                  : t('回复话题，@ 触发 Bot')
                : chatRoot && !variations
                  ? t('描述要怎么改，Bot 的回复显示在「AI 对话」里')
                  : variations
                    ? t('描述变体方向，生成 {n} 个变体', { n: variations })
                    : canvasBot
                      ? t('描述要怎么改，发给 @{name}', { name: canvasBot.name })
                      : isTask
                        ? selectedTaskBot
                          ? t('输入消息，直接发给 {name}', { name: selectedTaskBot.name })
                          : t('输入消息开始对话')
                        : mobile
                          ? t('发消息，@ 触发 Bot')
                          : t('输入消息，@ 触发 Bot 或引用文件，/ 查看命令')
          }
          tools={
            canvasChat
              ? canvasTools
              : [
                  ...(isTask
                    ? []
                    : [
                        {
                          icon: 'at' as const,
                          label: t('@ 提及'),
                          onClick: () => {
                            const c = focused()?.selectionStart ?? draft.length
                            const at = c > 0 && !/\s/.test(draft[c - 1] ?? '') ? ' @' : '@'
                            change(draft.slice(0, c) + at + draft.slice(c), c + at.length)
                          },
                        },
                      ]),
                  { icon: 'smile', label: t('表情') },
                  {
                    icon: 'slash',
                    label: t('命令'),
                    onClick: () => {
                      if (popoverShown && token?.char === '/') {
                        setDismissed(true)
                        input.current?.focus()
                        return
                      }
                      const el = focused()
                      const c = el?.selectionStart ?? draft.length
                      const end = el?.selectionEnd ?? c
                      if (c === end && /(?:^|\s)\/$/.test(draft.slice(0, c))) {
                        pendingCaret.current = c
                        setCaret(c)
                        setDismissed(false)
                        setActive(0)
                        input.current?.focus()
                        return
                      }
                      const slash = c > 0 && !/\s/.test(draft[c - 1] ?? '') ? ' /' : '/'
                      change(draft.slice(0, c) + slash + draft.slice(end), c + slash.length)
                    },
                  },
                  { icon: 'paperclip', label: t('附件'), onClick: () => filePicker.current?.click() },
                  { icon: 'image', label: t('图片'), onClick: () => imagePicker.current?.click() },
                  ...connectorTool,
                  ...(plugins.length && !scope
                    ? [
                        {
                          icon: <span className="composer__spark">✦</span>,
                          label: t('创作'),
                          text: t('创作'),
                          accent: true,
                          onClick: () => openCreation({ groupId: group.id }),
                        },
                      ]
                    : []),
                ]
          }
          hint={
            // With the canvas selected, the chips (or CanvasBotPicker) say who the message goes to.
            !hasCanvasBot ||
            !hasTaskBot ||
            isTask ||
            mobile ||
            thread ||
            targets.length ||
            soleDm ||
            !draft.trim()
              ? false
              : MENTIONS_ALL.test(draft)
                ? t('@所有人 只通知成员，不会触发 Bot')
                : t('未 @ 的消息不会触发 Bot，会作为背景补充给下一次任务')
          }
          accessory={
            canvasChat ? (
              <>
                <CanvasBotPicker bot={canvasPick.bot} options={canvasPick.options} onPick={canvasPick.pick} />
                <RunConfigChips
                  group={group}
                  bots={targets}
                  picks={picks}
                  onChange={setPicks}
                  bare={targets.length === 1}
                />
              </>
            ) : isTask ? (
              <>
                <TaskBotPicker
                  bot={selectedTaskBot}
                  options={taskBots}
                  onPick={(id) => {
                    setPickedTaskBotId(id)
                    rememberTaskBot(group.id, id)
                  }}
                />
                <RunConfigChips
                  group={group}
                  bots={selectedTaskBot ? [selectedTaskBot] : []}
                  picks={picks}
                  onChange={setPicks}
                  bare
                />
              </>
            ) : targets.length || thread ? (
              <>
                {thread ? (
                  <Checkbox
                    label={group.kind === 'dm' ? t('同时发送到私聊') : t('同时发送到群')}
                    checked={alsoSent}
                    onChange={setAlsoSent}
                  />
                ) : null}
                <RunConfigChips group={group} bots={targets} picks={picks} onChange={setPicks} />
              </>
            ) : undefined
          }
          above={
            chips ? (
              <div className="composer__chips" data-testid="composer-chips">
                <AppendBanner groupId={group.id} scope={scope} />
                {canvasChat ? (
                  pageChips ? (
                    <CanvasPageChips
                      context={selection}
                      page={soloTitle}
                      pageKind={soloFolder ? 'folder' : 'screen'}
                      onClearPage={() => setArtifactPage(canvasChat.artifactId, null)}
                    />
                  ) : null
                ) : canvas ? (
                  <ContextChips
                    context={canvas}
                    onEnd={editingContext ? () => setEditing(main, null) : undefined}
                    bot={canvasBot}
                    others={canvasBot ? groupBots.filter((b) => b.id !== canvasBot.id) : []}
                    onSwitch={(name) => change(`@${name} ${draft}`, name.length + 2)}
                    onDismissBot={
                      canvasBot && !canvasChat
                        ? () => {
                            setBypassCanvasBot(true)
                            setVariations(null)
                            input.current?.focus()
                          }
                        : undefined
                    }
                    bypassedBot={canvasBotBypassed ? rawCanvasBot : null}
                    onRestoreBot={
                      canvasBotBypassed
                        ? () => {
                            setBypassCanvasBot(false)
                            input.current?.focus()
                          }
                        : undefined
                    }
                    variations={variations}
                    onVariations={(v) => {
                      setVariations(v)
                      if (v !== null) setBypassCanvasBot(false)
                    }}
                  />
                ) : null}
                {foreground ? (
                  <ForegroundChip
                    title={foreground.title}
                    onRemove={() => setNoFront(foreground.artifactId)}
                  />
                ) : null}
                {quote ? <QuoteChip quote={quote} /> : null}
                <AttachmentChips uploads={uploads} />
              </div>
            ) : null
          }
          mentionNames={names}
          inputRef={input}
          onKeyDown={onKeyDown}
          textareaProps={{
            role: 'combobox',
            'aria-autocomplete': 'list',
            'aria-expanded': open,
            'aria-controls': listId,
            'aria-activedescendant': open && current >= 0 ? `${listId}-${current}` : undefined,
          }}
          popover={
            connectorMenu ? (
              <ConnectorMenu
                groupId={group.id}
                onClose={() => setConnectorMenu(false)}
                onPick={(c) => {
                  setConnectorMenu(false)
                  setConnectorId(c.id)
                }}
              />
            ) : !emojiOpen && popPresence.mounted && lastPop.current ? (
              <div
                className="mention-pop-wrap"
                data-state={popPresence.state}
                aria-hidden={popPresence.state === 'closed' || undefined}
                inert={popPresence.state === 'closed' || undefined}
                onAnimationEnd={popPresence.onAnimationEnd}
              >
                <CandidatePopover
                  id={listId}
                  char={lastPop.current.char}
                  sections={lastPop.current.sections}
                  empty={lastPop.current.empty}
                  active={lastPop.current.active}
                  onPick={pick}
                />
              </div>
            ) : null
          }
        />
      </div>
      <Presence>
        {connectorId ? (
          <ConnectorDialog
            groupId={group.id}
            id={connectorId}
            inGroup={group.kind !== 'dm'}
            onClose={() => setConnectorId(null)}
            onTry={(c, text) => {
              setConnectorId(null)
              change(tryDraft(draft, text, c, groupBots, !soleDm && !mentioned.length))
            }}
          />
        ) : null}
      </Presence>
    </div>
  )
})
