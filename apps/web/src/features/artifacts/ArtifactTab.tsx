import type { ArtifactDto, ArtifactVersionDto } from '@gonggong/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { downloadUrl } from '../../lib/download'
import { attempt } from '../../lib/errors'
import { ago } from '../../lib/time'
import {
  Button,
  ConfirmActionDialog,
  EmptyState,
  Icon,
  MenuButton,
  Presence,
  Skeleton,
  Spinner,
  toast,
  usePresence,
} from '../../ui'
import type { TabMeta, TabProps } from '../workbench/types'
import { ActivityNote } from './ActivityLayer'
import { useArtifactBot } from './actions'
import { Canvas, type CanvasRequest } from './Canvas'
import { CanvasComposer } from './CanvasChat'
import { useFrontCanvasChat } from './chatRoot'
import { useDesignSystem } from './DesignSystemPanel'
import { exportZipUrl } from './ExportPanel'
import { FloatingCanvasChat, useFloatingChat } from './FloatingCanvasChat'
import { useArtifactPage, useLeaveArtifact } from './host'
import { IssuesButton } from './IssuesButton'
import { MoveDialog } from './MoveDialog'
import { PageRail, useRail } from './PageRail'
import { PrototypeEditor } from './PrototypeEditor'
import { RestoreVersionDialog } from './RestoreVersionDialog'
import { type RunnerStatus, runnerText } from './runner'
import { SaveVersionDialog } from './SaveVersionDialog'
import { ShareDialog, useArtifactManager } from './share'
import { ArtifactShell } from './shell/ArtifactShell'
import {
  type ArtifactEntry,
  archiveArtifact,
  artifactFileUrl,
  deleteVersion,
  duplicateArtifact,
  loadArtifact,
  openArtifact,
  readArtifactFile,
  renameArtifact,
  renameVersion,
  restoreVersion,
  setFavorites,
  useArtifact,
  useArtifactEntry,
  useArtifactFocus,
  useArtifactPreview,
  useVersionDetail,
} from './store'
import { useEditSession } from './useEditSession'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import { localizeVersionText, scopedUndoRedo } from './versionTimeline'
import './artifacts.css'
import './art-bar-narrow.css'
import './prototype.css'

const SOURCE: Record<ArtifactVersionDto['source'], string> = {
  run: t('AI 生成'),
  edit: t('手动编辑'),
  local: t('本机改动'),
  host: t('托管上传'),
}

const versionNote = (v: ArtifactVersionDto) =>
  [
    SOURCE[v.source],
    v.authorName,
    ago(v.createdAt),
    v.stale ? t('候选') : '',
    v.thumbnailStale ? t('缩略图为旧版本') : '',
  ]
    .filter(Boolean)
    .join(' · ')

/**
 * A hosted artifact in the workbench (docs/archive/2026-11/原型编辑器-Stitch对标-开发计划.md, B3): its versions on top, its screens on
 * the canvas. The server hosts it, so it opens whether or not the bot's machine is online.
 */
const PROJECT = {
  rename: 'rename',
  duplicate: 'duplicate',
  move: 'move',
  download: 'download',
  commands: 'commands',
  shortcuts: 'shortcuts',
  archive: 'archive',
} as const

export function ArtifactTab(props: TabProps<'artifact'>) {
  const entry = useArtifact(props.tab.artifactId)
  const page = useArtifactPage()
  const a = entry?.artifact
  const backBar = page?.back ? (
    <header className="art-bar">
      <Button size="small" variant="plain" icon="chevron-left" aria-label={t('返回作品')} onClick={page.back}>
        {t('作品')}
      </Button>
    </header>
  ) : null
  if (!entry)
    return backBar ? (
      <div className="art">
        {backBar}
        <div className="art-site__wait">
          <Spinner />
        </div>
      </div>
    ) : (
      <Spinner />
    )
  if (!a)
    return (
      <div className="art">
        {backBar}
        <EmptyState
          icon="warning"
          title={t('产物已删除或无法读取')}
          description={entry.error}
          action={<Button onClick={() => void loadArtifact(props.tab.artifactId)}>{t('重试')}</Button>}
        />
      </div>
    )
  // Non-prototype artifacts (`site`, `slides`, `whiteboard`, `motion`) run in the unified Shell.
  const kind = a.kind ?? (a.site ? 'site' : 'prototype')
  if (kind !== 'prototype')
    return (
      <ArtifactShell
        artifact={a.kind ? a : { ...a, kind }}
        versions={entry.versions}
        tabKey={props.tabKey}
        active={props.active}
      />
    )
  return <PrototypeArtifactTab {...props} entry={entry} artifact={a} />
}

function PrototypeArtifactTab({
  tab,
  tabKey,
  active,
  entry,
  artifact: a,
}: TabProps<'artifact'> & { entry: ArtifactEntry; artifact: ArtifactDto }) {
  /** A past version looked at, read-only; null = the head. */
  const [viewing, setViewing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** The prototype editor, on the screen it opened on; null: the canvas. */
  const [proto, setProto] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [savingVersion, setSavingVersion] = useState(false)
  const [deletingVersion, setDeletingVersion] = useState<ArtifactVersionDto | null>(null)
  const [restoringVersion, setRestoringVersion] = useState<ArtifactVersionDto | null>(null)
  const [request, setRequest] = useState<CanvasRequest | null>(null)
  const ask = (what: CanvasRequest['what']) => setRequest((r) => ({ what, n: (r?.n ?? 0) + 1 }))
  /** null until first renamed: the name fades back in after the field, not on first show. */
  const [renaming, setRenaming] = useState<boolean | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [moving, setMoving] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const duplicatingRef = useRef(false)
  const manager = useArtifactManager(a?.groupId ?? '', a?.botId, a?.createdBy ?? null, a?.canManage)
  const page = useArtifactPage()
  const leave = useLeaveArtifact(tabKey)
  const allBots = useWorkspace((s) => s.bots)
  const groupKind = useWorkspace((s) => s.groups.find((g) => g.id === a.groupId)?.kind)
  const { bot: resolvedBot } = useArtifactBot(a?.groupId ?? '', a?.botId)
  const head = a?.headVersionId ?? null
  const headRef = useRef(head)
  headRef.current = head
  const shown = viewing ?? head
  // Before the first version the canvas's editing tools are off: nothing reads or edits against `base` then.
  const base = head ?? ''
  const {
    preview,
    error: previewError,
    retry: retryPreview,
  } = useArtifactPreview(tab.artifactId, viewing, !!head)
  const { detail, tokens: tokensCss } = useVersionDetail(tab.artifactId, shown)
  const readOnly = !!viewing || busy
  const isSite = !!a.site
  const canEdit = a.access !== 'view' && !isSite
  const editSession = useEditSession({
    artifactId: tab.artifactId,
    enabled: canEdit && !!head,
    active,
    readOnly: !!viewing,
  })
  const design = useDesignSystem({
    artifactId: tab.artifactId,
    groupId: a?.groupId,
    groupKind: a?.groupKind ?? groupKind,
    botId: a?.botId,
    designSystemId: a?.designSystemId ?? null,
    versionId: shown,
    css: tokensCss,
    hasDesignMd: detail?.id === shown && !!detail?.files.some((f) => f.path === 'DESIGN.md'),
    readOnly,
    author: entry?.versions.findLast((v) => v.source === 'run')?.authorName ?? null,
    onEdit: editSession.editWithSession,
  })

  // A focus request on a past version (a run card's 在画布中查看) shows that version; the canvas then focuses.
  const focusAsk = useArtifactFocus(tab.artifactId)
  useEffect(() => {
    if (!focusAsk || !head) return
    setProto(null)
    const want = focusAsk.versionId && focusAsk.versionId !== head ? focusAsk.versionId : null
    if (focusAsk.versionId || viewing) setViewing(want)
  }, [focusAsk, head, viewing])

  // Instant Prototype opens the editor once the bot's run on it ends (Stitch: Generate Prototype → the editor).
  const awaitProto = useRef<'asked' | 'running' | null>(null)
  const running = !!a?.running
  useEffect(() => {
    if (running && awaitProto.current === 'asked') awaitProto.current = 'running'
    else if (!running && awaitProto.current === 'running') {
      awaitProto.current = null
      if (a?.manifest) setProto(a.manifest.entry)
    }
  }, [running, a?.manifest])

  // A run's new head says who made it; the canvas marks the screens it changed (本版改动).
  const lastHead = useRef(head)
  useEffect(() => {
    const was = lastHead.current
    lastHead.current = head
    const h = a?.head
    if (!was || h?.id !== head || h.parentVersionId !== was || h.source !== 'run') return
    toast({
      type: 'info',
      message: t('{name} 更新到 v{n}，改动的页面已标出', { name: h.authorName ?? 'AI', n: h.n }),
    })
  }, [head, a?.head])

  // Undo and redo step strictly within the current version record (never crossing into another record).
  const step = (to: string | null | undefined) =>
    to && !readOnly
      ? async () => {
          setBusy(true)
          await attempt(() => restoreVersion(tab.artifactId, to))
          setBusy(false)
        }
      : null
  const { undoId, redoId } = scopedUndoRedo(entry.versions, head, a?.undoVersionId, a?.redoVersionId)
  const undo = step(undoId)
  const redo = step(redoId)
  const adopt = async () => {
    if (!viewing) return
    setBusy(true)
    await attempt(async () => {
      await restoreVersion(tab.artifactId, viewing)
      setViewing(null)
    })
    setBusy(false)
  }

  const rail = useRail()
  const floatingChat = useFloatingChat()
  const setMainRef = useCallback(
    (el: HTMLDivElement | null) => {
      rail.ref(el)
      floatingChat.stageRef(el)
    },
    [rail.ref, floatingChat.stageRef],
  )
  // The narrow drawer slips back out before it goes; the wide rail gives the canvas its room at once.
  const drawer = usePresence(rail.open && rail.narrow, { timeout: 150 })
  const floatOpen = a.access !== 'view' && floatingChat.open && !rail.narrow
  const floatPresence = usePresence(floatOpen, { timeout: 180 })
  const historyPresence = usePresence(historyOpen, { timeout: 220 })
  const firstIn = useFirstArrival(head)
  const siteFrame = useRef<HTMLIFrameElement>(null)
  // In front, the canvas has its own composer, talking to its AI 对话 and never to the group.
  const chatRoot = useFrontCanvasChat(
    a.groupId,
    tab.artifactId,
    active && !proto && !isSite && a.access !== 'view',
  )

  const projectAction = async (value: string) => {
    if (value === PROJECT.rename) return setRenaming(true)
    if (value === PROJECT.commands) return ask('commands')
    if (value === PROJECT.shortcuts) return ask('shortcuts')
    if (value === PROJECT.archive) return setArchiving(true)
    if (value === PROJECT.move) return setMoving(true)
    if (value === PROJECT.download) return head ? downloadUrl(exportZipUrl(a.id, head)) : undefined
    if (value === PROJECT.duplicate) {
      if (duplicatingRef.current) return
      duplicatingRef.current = true
      setDuplicating(true)
      try {
        await attempt(async () => {
          const copy = await duplicateArtifact(a.id)
          toast({ type: 'success', message: t('已创建副本「{title}」', { title: copy.title }) })
          openArtifact(copy.id, copy.title)
        })
      } finally {
        duplicatingRef.current = false
        setDuplicating(false)
      }
    }
  }
  const rename = async (next: string | null) => {
    const saved = !next || next === a.title || (await attempt(() => renameArtifact(a.id, next)))
    if (saved) setRenaming(false)
    return saved
  }

  const versions = [...entry.versions].reverse()
  const current = entry.versions.find((v) => v.id === shown)
  const shownManifest = viewing ? (detail?.id === viewing ? detail.manifest : null) : a.manifest
  const present = () => {
    if (shownManifest) setProto(shownManifest.entry)
  }
  const shareDialog = (
    <Presence>
      {sharing ? (
        <ShareDialog
          artifactId={a.id}
          groupId={a.groupId}
          botId={a.botId}
          visibility={a.visibility}
          createdBy={a.createdBy}
          canManage={a.canManage}
          onClose={() => setSharing(false)}
        />
      ) : null}
    </Presence>
  )

  if (proto && shownManifest && head)
    return (
      <div className="art">
        <PrototypeEditor
          artifactId={a.id}
          groupId={a.groupId}
          botId={a.botId}
          title={a.title}
          manifest={shownManifest}
          preview={preview}
          versionKey={shown ?? ''}
          readOnly={readOnly}
          start={proto}
          onEdit={(ops) => editSession.editWithSession(base, ops)}
          onBack={() => setProto(null)}
          onCanvasRules={(screen) => {
            setProto(null)
            setRequest((r) => ({ what: 'rules', screen, n: (r?.n ?? 0) + 1 }))
          }}
          onShare={() => setSharing(true)}
          screenThumbs={detail?.id === shown ? (detail.screenThumbs ?? []) : []}
          files={detail?.id === shown ? detail.files : null}
          readFile={(file) => readArtifactFile(tab.artifactId, file, shown ?? base)}
        />
        {shareDialog}
      </div>
    )

  return (
    <div className="art">
      <header className="art-bar">
        {page?.back ? (
          <Button
            size="small"
            variant="plain"
            icon="chevron-left"
            aria-label={t('返回作品')}
            onClick={() => {
              void editSession.sealNow({ keepalive: true })
              page.back?.()
            }}
          >
            {t('作品')}
          </Button>
        ) : null}
        {!isSite && !rail.open ? (
          <Button
            size="small"
            variant="plain"
            className="art-bar__rail"
            aria-label={t('展开侧栏')}
            title={t('展开侧栏')}
            onClick={() => rail.setOpen(true)}
          >
            <Icon name="sidebar" size={15} />
          </Button>
        ) : null}
        <MenuButton
          className="ui-btn ui-btn--plain ui-btn--small art-bar__menu"
          aria-label={t('产物菜单')}
          items={[
            { label: t('重命名'), value: PROJECT.rename },
            { label: t('创建副本'), value: PROJECT.duplicate, disabled: duplicating },
            ...(manager ? [{ label: t('移动到群…'), value: PROJECT.move }] : []),
            { label: t('下载 .zip'), value: PROJECT.download, disabled: !head },
            ...(!isSite
              ? [
                  { separator: true as const },
                  { label: t('命令菜单'), value: PROJECT.commands, shortcut: '⌘K', disabled: !head },
                  { label: t('快捷键'), value: PROJECT.shortcuts, shortcut: '?', disabled: !head },
                ]
              : []),
            { separator: true },
            { label: t('移入回收站'), value: PROJECT.archive, destructive: true },
          ]}
          onSelect={(v) => void projectAction(v)}
        >
          <Icon name="grid" size={15} className="art-bar__icon" />
          <Icon name="chevron-down" size={10} weight={2} />
        </MenuButton>
        {renaming ? (
          <TitleField title={a.title} onDone={rename} />
        ) : (
          <h2 className="art-bar__title" title={a.title} data-swap={renaming === false || undefined}>
            {a.access === 'view' ? (
              a.title
            ) : (
              <button
                type="button"
                className="art-bar__title-btn"
                title={t('点击改名')}
                onClick={() => setRenaming(true)}
              >
                <span>{a.title}</span>
                <Icon name="pencil" size={12} className="art-bar__title-edit" />
              </button>
            )}
          </h2>
        )}
        {versions.length ? (
          isSite ? (
            <MenuButton
              className="ui-btn ui-btn--plain ui-btn--small art-bar__version"
              aria-label={t('版本')}
              items={versions.map((v) => ({
                label: v.id === head ? t('v{n}（当前）', { n: v.n }) : `v${v.n}`,
                value: v.id,
                shortcut: versionNote(v),
                checked: v.id === shown,
              }))}
              onSelect={(id) => setViewing(id === head ? null : id)}
            >
              {current ? `v${current.n}` : t('版本')}
              <Icon name="chevron-down" size={10} weight={2} />
            </MenuButton>
          ) : (
            <>
              <Button
                size="small"
                variant="plain"
                icon="clock"
                className="art-bar__version"
                aria-label={t('版本')}
                aria-pressed={historyOpen}
                onClick={() => setHistoryOpen((o) => !o)}
              >
                {current?.label ? current.label : current ? `v${current.n}` : t('版本')}
              </Button>
              {canEdit && head && !viewing ? (
                <Button size="small" variant="plain" icon="pin" onClick={() => setSavingVersion(true)}>
                  {t('保存版本')}
                </Button>
              ) : null}
            </>
          )
        ) : null}
        {a.runner ? (
          <Runner status={a.runner.status} name={allBots.find((b) => b.id === a.runner?.botId)?.name} />
        ) : null}
        <ActivityNote artifactId={a.id} />
        {current?.issues.length ? (
          <IssuesButton
            artifactId={a.id}
            versionId={current.id}
            issues={current.issues}
            manifest={shownManifest}
            bot={resolvedBot}
            readOnly={readOnly}
          />
        ) : null}
        <span className="art-bar__fill" />
        {isSite ? (
          <>
            <Button
              size="small"
              variant="plain"
              icon="external"
              aria-label={t('新窗口打开')}
              title={t('新窗口打开')}
              disabled={!preview}
              onClick={() => preview && window.open(preview.url, '_blank', 'noopener')}
            >
              {t('新窗口打开')}
            </Button>
            <Button
              size="small"
              variant="plain"
              icon="expand"
              aria-label={t('全屏')}
              title={t('全屏')}
              disabled={!preview}
              onClick={() => void siteFrame.current?.requestFullscreen?.()}
            >
              {t('全屏')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="small"
              variant="plain"
              icon="play"
              aria-label={t('预览原型')}
              disabled={!preview || !shownManifest}
              onClick={present}
            >
              {t('演示')}
            </Button>
            <Button
              size="small"
              icon="download"
              className="art-bar__export"
              aria-label={t('导出')}
              disabled={!head}
              onClick={() => ask('export')}
            >
              <span className="art-bar__export-label">{t('导出')}</span>
            </Button>
          </>
        )}
        {page?.onShareToGroup ? (
          <Button
            size="small"
            icon="message"
            disabled={!head}
            title={!head ? t('生成第一版后可发送到群') : undefined}
            onClick={page.onShareToGroup}
          >
            {t('发送到群')}
          </Button>
        ) : null}
        <Button
          size="small"
          variant="primary"
          icon="share"
          disabled={!head}
          title={!head ? t('生成第一版后可分享') : undefined}
          onClick={() => setSharing(true)}
        >
          {t('分享')}
        </Button>
      </header>
      {!a.running && a.queued ? (
        <div className="art-queued" role="status" data-testid="art-queued">
          <i className="art-queued__dot" aria-hidden="true" />
          <span>
            {t('@{name} 离线，{n} 个指令排队中，上线后自动执行', {
              name: allBots.find((b) => b.id === a.botId)?.name ?? 'Bot',
              n: Math.max(1, a.queuedRunCount),
            })}
          </span>
        </div>
      ) : null}
      {viewing && current ? (
        <div className="art-past" role="status">
          <Icon name="clock" size={14} />
          <span>
            {current.label
              ? t('正在查看「{label}」（v{n} · 只读）', {
                  label: current.kind === 'manual' ? current.label : localizeVersionText(current.label),
                  n: current.n,
                })
              : t('正在查看 v{n}（只读）', { n: current.n })}
            {current.kind === 'action' && current.summary ? ` · ${localizeVersionText(current.summary)}` : ''}
          </span>
          <Button size="small" variant="plain" icon="chevron-left" onClick={() => setViewing(null)}>
            {isSite ? t('回到当前版本') : t('返回编辑')}
          </Button>
          {a.access !== 'view' ? (
            isSite ? (
              <Button size="small" loading={busy} disabled={busy} onClick={() => void adopt()}>
                {t('设为当前版本')}
              </Button>
            ) : (
              <Button size="small" disabled={busy} onClick={() => setRestoringVersion(current)}>
                {t('还原此版本')}
              </Button>
            )
          ) : null}
        </div>
      ) : null}
      {isSite ? (
        !head ? (
          a.running || a.queued ? (
            <Generating />
          ) : (
            <EmptyState
              icon="grid"
              title={t('还没有内容')}
              description={t('在 AI 对话里说要做什么，Bot 会做出第一版')}
            />
          )
        ) : previewError ? (
          <EmptyState
            icon="warning"
            title={t('打不开产物预览')}
            description={previewError}
            action={
              <Button size="small" onClick={retryPreview}>
                {t('重试')}
              </Button>
            }
          />
        ) : preview ? (
          <iframe
            ref={siteFrame}
            className="art-site__frame"
            title={a.title}
            src={preview.url}
            allowFullScreen
          />
        ) : (
          <div className="art-site__wait">
            <Spinner />
          </div>
        )
      ) : (
        <div
          className={`art-main${rail.narrow ? ' art-main--narrow' : ''}`}
          ref={setMainRef}
          data-drawer={rail.narrow && drawer.mounted ? drawer.state : undefined}
          data-rail-toggled={rail.toggled || undefined}
        >
          {rail.narrow && drawer.mounted ? (
            <div
              className="art-rail__backdrop"
              data-testid="art-rail-backdrop"
              aria-hidden="true"
              onClick={() => rail.setOpen(false)}
            />
          ) : null}
          {rail.open || (rail.narrow && drawer.mounted) ? (
            <PageRail
              artifactId={a.id}
              groupId={a.groupId}
              manifest={shownManifest ?? null}
              empty={!head}
              readOnly={readOnly || !head}
              canEdit={a.access !== 'view'}
              narrow={rail.narrow}
              chatDetached={floatingChat.open && !rail.narrow}
              onDetachChat={floatingChat.detach}
              refreshKey={`${head ?? ''}|${a.running ? 1 : 0}`}
              onEdit={(ops) => (head ? editSession.editWithSession(head, ops) : Promise.resolve())}
              onClose={() => rail.setOpen(false)}
              versionId={viewing}
              onPicked={() => rail.narrow && rail.setOpen(false)}
            />
          ) : null}
          <div className="art-stage" data-first-version={firstIn || undefined}>
            <div className="art-stage__canvas">
              {!head && (a.running || a.queued) ? (
                <Generating />
              ) : previewError ? (
                <EmptyState
                  icon="warning"
                  title={t('打不开产物预览')}
                  description={previewError}
                  action={
                    <Button size="small" onClick={retryPreview}>
                      {t('重试')}
                    </Button>
                  }
                />
              ) : (
                <Canvas
                  artifactId={a.id}
                  groupId={a.groupId}
                  botId={a.botId}
                  title={a.title}
                  manifest={shownManifest}
                  tokens={design.tokens}
                  links={detail?.id === shown ? (detail.links ?? []) : []}
                  favourites={a.favorites ?? []}
                  preview={preview}
                  versionKey={shown ?? ''}
                  readOnly={readOnly}
                  undo={undo}
                  redo={redo}
                  hideInspector={historyOpen}
                  onEdit={(ops) =>
                    headRef.current ? editSession.editWithSession(headRef.current, ops) : Promise.resolve()
                  }
                  onFavourites={(ids) => void attempt(() => setFavorites(tab.artifactId, ids))}
                  onPresent={present}
                  readFile={(file) => readArtifactFile(tab.artifactId, file, shown ?? base)}
                  fileUrl={(file) => artifactFileUrl(tab.artifactId, file, shown ?? base)}
                  screenThumbs={detail?.id === shown ? (detail.screenThumbs ?? []) : []}
                  changedScreens={detail?.id === shown ? (detail.changedScreens ?? []) : []}
                  files={detail?.id === shown ? detail.files : null}
                  dir={a.dir}
                  designMd={design.md}
                  designPanel={design.panel}
                  guardDesign={design.guard}
                  request={request}
                  onRequestHandled={() => setRequest((r) => r && { ...r, handled: true })}
                  onPrototypeAsked={() => {
                    awaitProto.current = a.running ? 'running' : 'asked'
                  }}
                />
              )}
            </div>
            {chatRoot ? (
              <CanvasComposer
                groupId={a.groupId}
                chat={{ rootId: chatRoot, artifactId: a.id, botId: a.botId, designSystem: true }}
              />
            ) : null}
          </div>
          {floatPresence.mounted ? (
            <FloatingCanvasChat
              artifactId={a.id}
              groupId={a.groupId}
              refreshKey={`${head ?? ''}|${a.running ? 1 : 0}`}
              presenceState={floatPresence.state}
              onAnimationEnd={floatPresence.onAnimationEnd}
              state={{
                ...floatingChat,
                dock: () => {
                  floatingChat.dock()
                  if (!rail.open) rail.setOpen(true)
                },
              }}
            />
          ) : null}
          {historyPresence.mounted ? (
            <VersionHistoryPanel
              versions={entry.versions}
              headId={head}
              shownId={shown}
              canEdit={a.access !== 'view'}
              fallbackEditorName={a.creatorName}
              presenceState={historyPresence.state}
              onAnimationEnd={historyPresence.onAnimationEnd}
              onSelect={(id) => setViewing(id === head ? null : id)}
              onSaveManual={() => setSavingVersion(true)}
              onRename={async (vid, label) => {
                await renameVersion(tab.artifactId, vid, label)
              }}
              onRequestDelete={(v) => setDeletingVersion(v)}
              onRequestRestore={(v) => setRestoringVersion(v)}
              onClose={() => setHistoryOpen(false)}
            />
          ) : null}
        </div>
      )}
      {design.dialog}
      {shareDialog}
      <Presence>
        {savingVersion ? (
          <SaveVersionDialog
            artifactId={a.id}
            sessionId={editSession.getSessionId()}
            onSaved={editSession.onManualSaved}
            onClose={() => setSavingVersion(false)}
          />
        ) : null}
      </Presence>
      <Presence>
        {deletingVersion ? (
          <ConfirmActionDialog
            title={t('要删除手动版本「{name}」吗？', {
              name: deletingVersion.label ?? `v${deletingVersion.n}`,
            })}
            message={t('删除后将无法恢复该手动版本记录，不影响其他自动记录版本。')}
            consequences={[]}
            label={t('删除')}
            done={t('已删除版本「{name}」', {
              name: deletingVersion.label ?? `v${deletingVersion.n}`,
            })}
            run={async () => {
              const vid = deletingVersion.id
              await deleteVersion(a.id, vid)
              if (viewing === vid) setViewing(null)
            }}
            onClose={() => setDeletingVersion(null)}
          />
        ) : null}
      </Presence>
      <Presence>
        {restoringVersion ? (
          <RestoreVersionDialog
            artifactId={a.id}
            target={restoringVersion}
            onRestored={() => {
              setViewing(null)
              editSession.onManualSaved()
            }}
            onClose={() => setRestoringVersion(null)}
          />
        ) : null}
      </Presence>
      <Presence>
        {archiving ? (
          <ConfirmActionDialog
            title={t('要将「{title}」移入回收站吗？', { title: a.title })}
            message={t('移入回收站后将停止公开链接访问，仅文档管理员可在回收站中查看或恢复。')}
            consequences={[]}
            label={t('移入回收站')}
            done={t('已将「{title}」移入回收站', { title: a.title })}
            run={() => archiveArtifact(a.id)}
            onDone={leave}
            onClose={() => setArchiving(false)}
          />
        ) : null}
      </Presence>
      <Presence>
        {moving ? <MoveDialog artifact={a} tabKey={tabKey} onClose={() => setMoving(false)} /> : null}
      </Presence>
    </div>
  )
}

/** A bot's live run has the artifact: who and what, without locking anything (its version merges in). */
function Runner({ status, name }: { status: RunnerStatus; name: string | undefined }) {
  return (
    <span
      className="art-runner"
      role="status"
      data-status={status}
      title={t('你可以继续编辑，AI 交稿时自动合并；同一文件冲突时保留为候选版本')}
    >
      {status === 'running' ? <Spinner size={11} /> : <i className="art-runner__dot" aria-hidden="true" />}
      {runnerText(status, name)}
    </span>
  )
}

/**
 * The artifact's title, renamed in place: Enter or leaving the field saves, Esc cancels. The field stays with the
 * typed name until it is saved; a failed save keeps it there to try again.
 */
export function TitleField({
  title,
  onDone,
}: {
  title: string
  /** `null`: cancelled. Resolves whether it is done (the field goes). */
  onDone: (title: string | null) => Promise<boolean>
}) {
  const [value, setValue] = useState(title)
  const done = useRef(false)
  const finish = async (next: string | null) => {
    if (done.current) return
    done.current = true
    if (!(await onDone(next))) done.current = false
  }
  return (
    <input
      className="ui-input art-bar__rename"
      aria-label={t('产物名称')}
      value={value}
      maxLength={80}
      // biome-ignore lint/a11y/noAutofocus: opened on purpose by Rename
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (
          e.key === 'Enter' &&
          !e.nativeEvent.isComposing &&
          e.keyCode !== 229 &&
          e.nativeEvent.keyCode !== 229
        )
          void finish(value.trim() || null)
        else if (e.key === 'Escape') {
          e.stopPropagation()
          done.current = false
          void finish(null)
        }
      }}
      // Leaving the field is done renaming (蒋庆 2026-11-27): no Enter needed.
      onBlur={() => void finish(value.trim() || null)}
    />
  )
}

/** On for a moment once a work opened empty gets its first version (rail.css eases its screens in). */
function useFirstArrival(head: string | null) {
  const had = useRef(!!head)
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!head || had.current) return
    had.current = true
    setOn(true)
  }, [head])
  useEffect(() => {
    if (!on) return
    const id = setTimeout(() => setOn(false), FIRST_IN_MS)
    return () => clearTimeout(id)
  }, [on])
  return on
}
/** Longer than the screens' --spring-smooth entrance. */
const FIRST_IN_MS = 600

/** Before the first version: screen-shaped placeholders on the canvas. */
function Generating() {
  return (
    <div className="art-canvas art-canvas--empty">
      <div className="art-plane">
        <div className="art-wait">
          <div className="art-wait__screens">
            <Skeleton variant="block" count={1} width={180} height={360} />
            <Skeleton variant="block" count={1} width={180} height={360} />
            <Skeleton variant="block" count={1} width={180} height={360} />
          </div>
          <div className="art-wait__note">
            <Spinner size={14} />
            {t('正在生成，第一版完成后显示在这里')}
          </div>
        </div>
      </div>
    </div>
  )
}

export function useArtifactTabMeta(tab: TabProps<'artifact'>['tab']): TabMeta {
  const a = useArtifactEntry(tab.artifactId)?.artifact
  return {
    icon: 'grid',
    title: a?.title || tab.title || t('产物'),
    ...(a?.running ? { status: 'running' as const } : {}),
  }
}
