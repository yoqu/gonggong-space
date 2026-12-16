import type { BotDto, GroupBotStateDto, GroupDto, MessageDto, RunDto, ShareTaskRes } from '@gonggong/protocol'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt, toastError } from '../../lib/errors'
import { Dialog, Input, SegmentedControl, Select, toast, useDiscardGuard, useEscape } from '../../ui'
import { useGroupArtifacts } from '../artifacts/groupArtifacts'
import { usePersonalStore } from '../personal/store'
import { openTab } from '../workbench/open'
import type { ThreadFocus } from './ThreadView'
import { openThread } from './thread'

const UNIX_ROOTS = 'Users|home|var|private|tmp|Volumes|opt|etc|usr|srv|mnt|root'
const HTTP_URL_RE = /https?:\/\/(?:[^\s"'`<>()（）[\]，。；：！？]|\([^\s"'`<>()]*\)|（[^\s"'`<>（）]*）)+/gi
const PAREN_GROUP = `(?:\\([^()\\\\/\\r\\n"'\`<>]{1,60}\\)|（[^（）\\\\/\\r\\n"'\`<>]{1,60}）)`
const SEG_CHAR = `[^\\s"'\`<>()（）[\\]{},，。；：！？\\\\/|:.]`
const SEG_ATOM = `(?:${SEG_CHAR}|${PAREN_GROUP})`
const SEG_CORE = `(?:${SEG_ATOM}|\\.(?=[A-Za-z0-9_-]))+`
const TOKEN_END = `(?=[\\s/\\\\"'\`<>()（）[\\]{},，。；：！？|:]|$)`
const NO_EXT_CORE = `(?!${SEG_ATOM}*\\.[A-Za-z0-9]{1,8}${TOKEN_END})${SEG_CORE}`
const NEXT_PATH = `(?:file:\\/\\/|~\\/|[A-Za-z]:[\\\\/]|\\\\\\\\|\\/(?:${UNIX_ROOTS})\\/)`
const UNIX_DIR = `(?:(?:${NO_EXT_CORE}(?:[ ]+(?!${NEXT_PATH})${NO_EXT_CORE}){1,3}|${SEG_CORE})\\/)`
const FILE_WITH_SPACE = `(?:(?:${NO_EXT_CORE}[ ]+){1,2}${SEG_CORE}\\.[A-Za-z0-9]{1,8})`
const UNIX_TAIL = `(?:${UNIX_DIR}*(?:${FILE_WITH_SPACE}|${SEG_CORE})|\\/?)`
const WIN_DIR = `(?:(?:${NO_EXT_CORE}(?:[ ]+(?!${NEXT_PATH})${NO_EXT_CORE}){1,3}|${SEG_CORE})[\\\\/])`
const WIN_TAIL = `(?:${WIN_DIR}*(?:${FILE_WITH_SPACE}|${SEG_CORE})|[\\\\/]?)`

const FILE_URI_RE = new RegExp(
  `file:\\/\\/(?:localhost\\/|\\/?[A-Za-z]:[\\\\/]|\\/)(?:${WIN_TAIL}|${UNIX_TAIL})`,
  'gi',
)
const QUOTED_PATH_RE = new RegExp(
  `(["'\`])(?:file:\\/\\/[^"'\\n\`]+|~\\/[^"'\\n\`]+|\\/(?:${UNIX_ROOTS})\\/[^"'\\n\`]+|[A-Za-z]:[\\\\/][^"'\\n\`]+|\\\\\\\\[^\\s"'\\n\`\\\\/]+\\\\[^"'\\n\`]+)\\1`,
  'g',
)
const UNC_PATH_RE = new RegExp(
  `\\\\\\\\[A-Za-z0-9._-]+\\\\${WIN_DIR}+${FILE_WITH_SPACE}|\\\\\\\\[A-Za-z0-9._-]+\\\\${WIN_TAIL}`,
  'g',
)
const WIN_PATH_RE = new RegExp(`(?<![A-Za-z0-9_./-])[A-Za-z]:(?:\\\\|\\/(?!\\/))${WIN_TAIL}`, 'g')
const TILDE_PATH_RE = new RegExp(`(?<![\\w~./-])~\\/${UNIX_TAIL}`, 'g')
const UNIX_PATH_RE = new RegExp(`(?<![/\\w.-])\\/(?:${UNIX_ROOTS})\\/${UNIX_TAIL}`, 'g')

/** Strips local filesystem paths (including spaces, CJK segments, balanced parens, and C:/ paths) before truncation. */
export function sanitizeShareText(text: string, maxLen?: number): string {
  if (!text) return text
  let tag = '__GG_URL_'
  while (text.includes(tag)) tag += '_'
  const urls: string[] = []
  const stashed = text.replace(HTTP_URL_RE, (u) => {
    const id = urls.length
    urls.push(u)
    return `${tag}${id}__`
  })
  const cleaned = stashed
    .replace(QUOTED_PATH_RE, (full, quote: string) =>
      new RegExp(`[ ]${NEXT_PATH}`).test(full.slice(1, -1)) ? full : `${quote}<path>${quote}`,
    )
    .replace(FILE_URI_RE, '<path>')
    .replace(UNC_PATH_RE, '<path>')
    .replace(WIN_PATH_RE, '<path>')
    .replace(TILDE_PATH_RE, '<path>')
    .replace(UNIX_PATH_RE, '<path>')
  const sanitized = urls.length
    ? cleaned.replace(new RegExp(`${tag}(\\d+)__`, 'g'), (_, n: string) => urls[Number(n)] ?? '')
    : cleaned
  if (!maxLen || sanitized.length <= maxLen) return sanitized
  return `${sanitized.slice(0, maxLen).trimEnd()}…`
}

/** Filters selectable bots for a personal task, restricting locally bound tasks to the bound machine's owned bots. */
export function filterTaskBots(
  group: GroupDto,
  allBots: BotDto[],
  meId: string | undefined,
  botStates: Record<string, GroupBotStateDto> | undefined,
): BotDto[] {
  const { tasks, projects } = usePersonalStore.getState()
  const task = tasks.find((x) => x.id === group.id)
  const proj = task?.projectId ? projects.find((p) => p.id === task.projectId) : undefined
  const cdBotId = Object.values(botStates ?? {}).find((s) => s.workspace === 'cd')?.botId
  const localMachineId =
    (proj?.workspaceConfig.kind === 'local' ? proj.workspaceConfig.machineId : null) ??
    (task?.workspaceMode === 'local' && (cdBotId ?? task.primaryBotId)
      ? (allBots.find((b) => b.id === (cdBotId ?? task.primaryBotId))?.machineId ?? null)
      : null) ??
    (cdBotId ? (allBots.find((b) => b.id === cdBotId)?.machineId ?? null) : null)
  if (localMachineId) {
    return allBots.filter((b) => b.ownerId === meId && b.machineId === localMachineId)
  }
  return allBots.filter(
    (b) => b.ownerId === meId || (!!meId && b.sharedWith.includes(meId)) || group.botIds.includes(b.id),
  )
}

/** Inline click-to-edit title in the personal task header, saving via PATCH /api/tasks/:id. */
export function TaskHeaderTitle({
  groupId,
  title,
  readOnly = false,
}: {
  groupId: string
  title: string
  readOnly?: boolean
}) {
  const [shown, setShown] = useState(title)
  const [draft, setDraft] = useState<string | null>(null)
  const settled = useRef(false)

  useEffect(() => {
    setShown(title)
    setDraft(null)
  }, [title])

  useEscape(() => {
    settled.current = true
    setDraft(null)
  }, draft !== null)

  if (readOnly) return <>{shown}</>

  const save = async () => {
    if (settled.current || draft === null) return
    settled.current = true
    const next = draft.trim()
    if (!next || next === shown) {
      setDraft(null)
      return
    }
    const ok = await attempt(async () => {
      const updated = await api.patch<{ group?: { name?: string } }>(`/tasks/${groupId}`, { title: next })
      setShown(updated.group?.name ?? next)
    })
    if (ok) setDraft(null)
    else settled.current = false
  }

  return draft === null ? (
    <button
      type="button"
      className="chat-view__task-title"
      aria-label={t('对话标题：{name}，点击修改', { name: shown })}
      title={t('点击改名')}
      onClick={() => {
        settled.current = false
        setDraft(shown)
      }}
    >
      {shown}
    </button>
  ) : (
    <input
      className="chat-view__task-input"
      aria-label={t('对话标题')}
      maxLength={80}
      value={draft}
      // biome-ignore lint/a11y/noAutofocus: replaces the button the user just clicked to rename
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault()
          void save()
        }
      }}
      onBlur={() => void save()}
    />
  )
}

/** `?thread=<id>`, `?msg=<id>` & `?run=<id>` deep-links: opens thread or pages back, scrolls, and flashes. */
export function useTimelineFocus(
  box: RefObject<HTMLDivElement | null>,
  stick: RefObject<boolean>,
  tl: {
    loaded: boolean
    messages: MessageDto[]
    runs: Record<string, RunDto>
    hasMore: boolean
    older: string
    loadOlder: () => Promise<void>
  },
) {
  const [params, setParams] = useSearchParams()
  const patchParams = useCallback(
    (fn: (p: URLSearchParams) => void) =>
      setParams(
        (p) => {
          fn(p)
          return p
        },
        { replace: true },
      ),
    [setParams],
  )
  const linked = params.get('msg')
  const linkedThread = params.get('thread')
  const runId = params.get('run')
  const linkPages = useRef(0)
  const linkRun = useRef<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [threadFocus, setThreadFocus] = useState<ThreadFocus | null>(null)
  const [runTarget, setRunTarget] = useState<string | null>(runId)
  const runPages = useRef(0)

  if (runId && runId !== runTarget) {
    setRunTarget(runId)
    runPages.current = 0
  }

  useEffect(() => {
    if (!linkedThread) return
    setThreadFocus(linked ? { rootId: linkedThread, messageId: linked } : null)
    openThread(linkedThread)
    patchParams((p) => {
      p.delete('thread')
      p.delete('msg')
    })
  }, [linkedThread, linked, patchParams])

  // Each link pages back afresh: a later one (pin, quote) must not inherit an earlier link's spent budget.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per link
  useEffect(() => {
    linkPages.current = 0
  }, [linked])

  // `?msg=<id>` (search hits, pins, quotes): page back until the message is loaded, then scroll to and flash it.
  useEffect(() => {
    if (!linked || linkedThread || !tl.loaded) return
    if (tl.messages.some((m) => m.id === linked)) {
      stick.current = false
      const items = box.current?.querySelectorAll<HTMLElement>('[data-msg-id]') ?? []
      ;[...items].find((e) => e.dataset.msgId === linked)?.scrollIntoView?.({ block: 'center' })
      setFlash(linked)
    } else if (tl.hasMore && tl.older === 'idle' && linkPages.current < 10) {
      linkPages.current++
      tl.loadOlder().catch(() => {})
      return
    } else if (tl.older === 'loading') return
    else if (linkRun.current) openTab({ kind: 'run', runId: linkRun.current, view: 'process', file: null })
    else toast({ message: t('没有找到这条消息，它可能在话题里或已太久远') })
    linkRun.current = null
    patchParams((p) => p.delete('msg'))
  }, [
    linked,
    linkedThread,
    tl.loaded,
    tl.messages,
    tl.hasMore,
    tl.older,
    tl.loadOlder,
    patchParams,
    box,
    stick,
  ])

  const knownRun = runTarget ? tl.runs[runTarget] : undefined
  useEffect(() => {
    if (!runTarget || linked || linkedThread || !tl.loaded) return
    const items = box.current?.querySelectorAll<HTMLElement>('[data-run-id]') ?? []
    const card = [...items].find((e) => e.dataset.runId === runTarget)
    if (card) {
      stick.current = false
      card.scrollIntoView?.({ block: 'center' })
      card.classList.remove('tl-item--flash')
      void card.offsetWidth
      card.classList.add('tl-item--flash')
      setTimeout(() => card.classList.remove('tl-item--flash'), 2000)
      setRunTarget(null)
    } else if (!knownRun && tl.hasMore && tl.older === 'idle' && runPages.current < 10) {
      runPages.current++
      tl.loadOlder().catch(() => {})
    } else if (tl.older !== 'loading') setRunTarget(null)
  }, [runTarget, linked, linkedThread, tl.loaded, knownRun, tl.hasMore, tl.older, tl.loadOlder, box, stick])

  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(null), 2000)
    return () => clearTimeout(timer)
  }, [flash])

  return {
    params,
    patchParams,
    linked,
    linkedRun: !!runTarget,
    flash,
    threadFocus,
    setThreadFocus,
    resetLinkPages: () => {
      linkPages.current = 0
    },
    linkRun,
  }
}

/** Minimal dialog sharing a single bot reply or artifact from a personal task to a collab group/DM. */
export function TaskShareDialog({
  group,
  messages,
  hasMore = false,
  onClose,
}: {
  group: GroupDto
  messages: MessageDto[]
  hasMore?: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const groups = useWorkspace((s) => s.groups)
  const artifacts = useGroupArtifacts(group.id)
  const botReplies = messages.filter((m) => m.kind === 'bot' && !m.recalled && m.body.trim().length > 0)
  const targets = groups.filter((g) => g.kind === 'group' || g.kind === 'dm')

  const [mode, setMode] = useState<'reply' | 'artifact'>(() =>
    botReplies.length > 0 || !artifacts.length ? 'reply' : 'artifact',
  )
  const [replyId, setReplyId] = useState<string | null>(() => botReplies.at(-1)?.id ?? null)
  const [artifactId, setArtifactId] = useState<string | null>(() => artifacts[0]?.id ?? null)
  const [targetGroupId, setTargetGroupId] = useState<string | null>(() => targets[0]?.id ?? null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const guard = useDiscardGuard(note.trim().length > 0 && !busy, onClose)

  useEffect(() => {
    if (mode === 'reply' && !botReplies.length && artifacts.length) setMode('artifact')
    if (mode === 'reply' && !replyId && botReplies.length) setReplyId(botReplies.at(-1)?.id ?? null)
    if (mode === 'artifact' && !artifactId && artifacts.length) setArtifactId(artifacts[0]?.id ?? null)
  }, [mode, replyId, artifactId, botReplies, artifacts])

  const selectedReply = botReplies.find((m) => m.id === replyId) ?? botReplies.at(-1) ?? null
  const selectedArtifact = artifacts.find((a) => a.id === artifactId) ?? artifacts[0] ?? null
  const isFollowUp =
    !!selectedReply && (hasMore || botReplies.findIndex((m) => m.id === selectedReply.id) > 0)

  const previewTitle =
    mode === 'artifact'
      ? selectedArtifact
        ? sanitizeShareText(selectedArtifact.title, 80)
        : ''
      : isFollowUp
        ? t('对话回复摘要')
        : sanitizeShareText(group.name, 80) || t('对话回复摘要')

  const previewBody =
    mode === 'artifact'
      ? selectedArtifact
        ? t('将发送作品卡片，并向目标会话成员授予查看权限')
        : ''
      : selectedReply
        ? sanitizeShareText(selectedReply.body, 400)
        : ''

  const sanitizedNote = note.trim() ? sanitizeShareText(note.trim(), 500) : ''
  const targetGroup = targets.find((g) => g.id === targetGroupId)
  const canSubmit =
    !busy && !!targetGroupId && (mode === 'reply' ? !!selectedReply?.id : !!selectedArtifact?.id)

  const submit = async () => {
    if (!canSubmit || !targetGroupId) return
    setBusy(true)
    try {
      const trimmedNote = note.trim()
      const res = await api.post<ShareTaskRes>(`/tasks/${group.id}/share`, {
        targetGroupId,
        mode,
        ...(mode === 'reply' ? { messageId: selectedReply?.id } : { artifactId: selectedArtifact?.id }),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      })
      toast({
        type: 'success',
        message: t('已分享到「{name}」', { name: targetGroup?.name ?? '' }),
        action: {
          label: t('去查看'),
          onClick: () => navigate(`/g/${res.targetGroupId}?msg=${res.messageId}`),
        },
      })
      onClose()
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog
        open
        title={t('分享到协作会话')}
        width={460}
        closeOnBackdrop={!busy && !note.trim()}
        onClose={busy ? () => {} : guard.requestClose}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: t('分享'),
            variant: 'primary',
            loading: busy,
            disabled: !canSubmit,
            onClick: () => void submit(),
          },
        ]}
      >
        <div className="task-share">
          {botReplies.length > 0 && artifacts.length > 0 ? (
            <SegmentedControl<'reply' | 'artifact'>
              aria-label={t('分享内容类型')}
              size="small"
              value={mode}
              onChange={setMode}
              items={[
                { value: 'reply', label: t('回复摘要'), disabled: !botReplies.length || busy },
                { value: 'artifact', label: t('作品产物'), disabled: busy },
              ]}
            />
          ) : null}

          {mode === 'reply' ? (
            botReplies.length > 1 ? (
              <Select
                label={t('选择回复')}
                value={selectedReply?.id ?? null}
                disabled={busy}
                onChange={(v) => setReplyId(v)}
                options={botReplies.map((m) => ({
                  value: m.id,
                  label: sanitizeShareText(m.body.replace(/\s+/g, ' ').trim(), 48),
                }))}
              />
            ) : !botReplies.length ? (
              <p className="task-share__empty">{t('暂无可分享的回复')}</p>
            ) : null
          ) : artifacts.length > 1 ? (
            <Select
              label={t('选择作品')}
              value={selectedArtifact?.id ?? null}
              disabled={busy}
              onChange={(v) => setArtifactId(v)}
              options={artifacts.map((a) => ({ value: a.id, label: sanitizeShareText(a.title, 60) }))}
            />
          ) : !artifacts.length ? (
            <p className="task-share__empty">{t('暂无可分享的作品')}</p>
          ) : null}

          {targets.length > 0 ? (
            <Select
              label={t('目标会话')}
              placeholder={t('选择群或私聊')}
              value={targetGroupId}
              disabled={busy}
              onChange={(v) => setTargetGroupId(v)}
              options={targets.map((g) => ({
                value: g.id,
                label: g.kind === 'dm' ? `${g.name}（${t('私聊')}）` : g.name,
              }))}
            />
          ) : (
            <p className="task-share__empty">{t('暂无可分享的群或私聊')}</p>
          )}

          <Input
            value={note}
            disabled={busy}
            maxLength={500}
            placeholder={t('补充说明（可选）')}
            aria-label={t('补充说明')}
            onChange={(e) => setNote(e.target.value)}
          />

          {previewBody ? (
            <div className="task-share__preview" data-testid="task-share-preview">
              <div className="task-share__preview-title">{previewTitle}</div>
              {sanitizedNote ? <p className="task-share__note">{sanitizedNote}</p> : null}
              <p className="task-share__body">{previewBody}</p>
            </div>
          ) : null}
        </div>
      </Dialog>
      {guard.dialog}
    </>
  )
}
