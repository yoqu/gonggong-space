import type { RunConfigPick } from '@gonggong/protocol'
import { type FormEvent, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useIsMobile } from '../../app/viewport'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { storedTeam } from '../../lib/team'
import { Composer, Icon, IconButton, Presence } from '../../ui'
import { AttachmentChips, FilePickers, useStagedFiles } from '../attachments/ComposerAttachments'
import { useBotCatalog } from '../bots/AgentConfig'
import { uuid } from '../chat/MessageComposer'
import { RunConfigChip, TaskBotPicker } from '../chat/RunConfigChips'
import { GuideCard } from '../home/GuideCard'
import { Picker, type PickItem } from '../home/Picker'
import { ghostActors, Stage, type StageHandle, stageActorOf, useStageIntro } from '../home/stage/Stage'
import { availablePersonalBots } from './BotModelPickers'
import {
  loadPersonalDraft,
  readLastBot,
  readLastProject,
  saveLastBot,
  saveLastProject,
  savePersonalDraft,
  useShellMode,
} from './mode'
import { ProjectDialog } from './ProjectDialog'
import { usePersonalStore } from './store'
import '../chat/composer.css'
import '../home/home.css'

const MAX_INPUT_PX = 240
const STAGE_MAX = 6

export function PersonalStage({
  onBindMachine,
  onNewBot,
}: {
  onBindMachine: () => void
  onNewBot: (machineId?: string) => void
}) {
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const meId = useSession((s) => s.user?.id ?? '')
  const teamId = storedTeam() ?? ''
  const { bots, machines, workspaceLoaded } = useWorkspace(
    useShallow((s) => ({ bots: s.bots, machines: s.machines, workspaceLoaded: s.loaded })),
  )
  const projects = usePersonalStore((s) => s.projects)
  const storeProjectId = useShellMode((s) => s.projectByKey[`${meId}:${teamId}`])
  const requestedProjectId = storeProjectId !== undefined ? storeProjectId : readLastProject(meId, teamId)
  const activeProject = useMemo(
    () => (requestedProjectId ? (projects.find((p) => p.id === requestedProjectId) ?? null) : null),
    [projects, requestedProjectId],
  )
  const effectiveProjectId = activeProject?.id ?? null
  const requiredMachineId =
    activeProject?.workspaceConfig.kind === 'local' ? activeProject.workspaceConfig.machineId : null

  const allPersonalBots = useMemo(() => availablePersonalBots(bots, meId, null), [bots, meId])
  const availableBots = useMemo(
    () => availablePersonalBots(bots, meId, requiredMachineId),
    [bots, meId, requiredMachineId],
  )
  const myMachines = useMemo(() => machines.filter((m) => m.ownerId === meId), [machines, meId])
  const ghost = workspaceLoaded && !allPersonalBots.length
  const targetMachine =
    (requiredMachineId ? myMachines.find((m) => m.id === requiredMachineId) : null) ??
    myMachines.find((m) => m.online) ??
    myMachines[0] ??
    null
  const scopeKey = `${meId}:${teamId}:${effectiveProjectId ?? 'none'}`

  const [prevScope, setPrevScope] = useState(scopeKey)
  const [draft, setDraft] = useState(() => loadPersonalDraft(meId, effectiveProjectId, teamId))
  if (scopeKey !== prevScope) {
    setPrevScope(scopeKey)
    setDraft(loadPersonalDraft(meId, effectiveProjectId, teamId))
  }

  const [botPick, setBotPick] = useState<{ scope: string; botId: string | null } | null>(null)
  const [pickChoice, setPickChoice] = useState<{
    scope: string
    botId: string
    pick: RunConfigPick | null
  } | null>(null)
  const [projectOpen, setProjectOpen] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const [focused, setFocused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(0)

  const pageRef = useRef<HTMLDivElement>(null)
  const stage = useRef<StageHandle>(null)
  const imagePickerRef = useRef<HTMLInputElement>(null)
  const filePickerRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const sendingRef = useRef(false)
  const staged = useStagedFiles(scopeKey)
  const intro = useStageIntro()

  const selectedBot = useMemo(() => {
    const pickedId = botPick?.scope === scopeKey ? botPick.botId : null
    const byPick = pickedId ? availableBots.find((b) => b.id === pickedId) : null
    if (byPick) return byPick
    const byProject = activeProject?.defaultBotId
      ? availableBots.find((b) => b.id === activeProject.defaultBotId)
      : null
    if (byProject) return byProject
    if (!activeProject) {
      const byRecent = readLastBot(meId, teamId)
      const recent = byRecent ? availableBots.find((b) => b.id === byRecent) : null
      if (recent) return recent
    }
    return availableBots[0] ?? null
  }, [availableBots, botPick, scopeKey, activeProject, meId, teamId])

  const liveCatalog = useBotCatalog(selectedBot?.id)?.catalog
  const projectDefaultModel = useMemo(() => {
    if (!selectedBot || !activeProject?.defaultModel) return null
    if (activeProject.defaultBotId === selectedBot.id) return activeProject.defaultModel
    if (!activeProject.defaultBotId) {
      const catalog = liveCatalog ?? selectedBot.catalog ?? null
      if (catalog?.models.some((m) => m.value === activeProject.defaultModel)) {
        return activeProject.defaultModel
      }
    }
    return null
  }, [selectedBot, activeProject, liveCatalog])

  const hasPickedForScope =
    !!selectedBot && pickChoice?.scope === scopeKey && pickChoice.botId === selectedBot.id
  const effectivePick: RunConfigPick | undefined = hasPickedForScope
    ? (pickChoice.pick ?? undefined)
    : projectDefaultModel
      ? { model: projectDefaultModel }
      : undefined
  const hasRunOptions = !!(
    effectivePick &&
    (effectivePick.model !== undefined || effectivePick.effort !== undefined)
  )

  const actors = useMemo(
    () => (ghost ? ghostActors() : availableBots.slice(0, STAGE_MAX).map(stageActorOf)),
    [ghost, availableBots],
  )

  const selectProject = (nextId: string | null) => {
    useShellMode.getState().selectProject(meId, teamId, nextId)
  }

  const updateDraft = (next: string) => {
    setDraft(next)
    savePersonalDraft(meId, effectiveProjectId, next, teamId)
  }

  const canSend = !busy && !!selectedBot && (draft.trim().length > 0 || staged.items.length > 0)

  const submit = async () => {
    if (sendingRef.current || busy || !selectedBot) return
    const trimmed = draft.trim()
    if (!trimmed && !staged.items.length) return
    sendingRef.current = true
    setBusy(true)
    try {
      saveLastProject(meId, teamId, effectiveProjectId)
      saveLastBot(meId, teamId, selectedBot.id)

      if (!staged.items.length) {
        const created = await usePersonalStore.getState().createTask({
          projectId: effectiveProjectId,
          botId: selectedBot.id,
          body: trimmed,
          clientId: uuid(),
          attachmentIds: [],
          ...(hasRunOptions ? { runOptions: effectivePick } : {}),
          ...(activeProject ? { workspaceConfig: activeProject.workspaceConfig } : {}),
        })
        stage.current?.send()
        setSent((n) => n + 1)
        updateDraft('')
        navigate(`/tasks/${created.id}`)
        return
      }

      // Attachments require a groupId before upload: create idle task first, upload, then post message.
      const created = await usePersonalStore.getState().createTask({
        projectId: effectiveProjectId,
        botId: selectedBot.id,
        body: '',
        clientId: uuid(),
        attachmentIds: [],
        ...(hasRunOptions ? { runOptions: effectivePick } : {}),
        ...(activeProject ? { workspaceConfig: activeProject.workspaceConfig } : {}),
      })
      const uploads = await staged.uploadAll(created.id)
      await api.post(`/groups/${created.id}/messages`, {
        body: trimmed,
        clientId: uuid(),
        attachmentIds: uploads.map((u) => u.id),
        botId: selectedBot.id,
        ...(hasRunOptions ? { runOptions: { [selectedBot.id]: effectivePick } } : {}),
      })
      stage.current?.send()
      setSent((n) => n + 1)
      updateDraft('')
      staged.clear()
      navigate(`/tasks/${created.id}`)
    } catch (e) {
      toastError(e)
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  const typed = (e: FormEvent<HTMLDivElement>) => {
    const el = e.target
    if (!(el instanceof HTMLTextAreaElement)) return
    stage.current?.keystroke(el.value.length ? (el.selectionStart ?? 0) / Math.max(40, el.value.length) : 0.5)
  }

  const projectItems: PickItem[] = [
    ...projects.map((p) => ({
      key: `proj:${p.id}`,
      section: t('项目'),
      label: p.name,
      detail: p.workspaceConfig.kind === 'local' ? p.workspaceConfig.path : undefined,
      icon: <Icon name="folder" size={16} />,
      selected: effectiveProjectId === p.id,
      onPick: () => selectProject(p.id),
    })),
    {
      key: 'none',
      section: t('项目'),
      label: t('不指定项目'),
      selected: effectiveProjectId === null,
      onPick: () => selectProject(null),
    },
  ]

  const title = ghost
    ? targetMachine
      ? t('在 {machine} 上启用第一个 Bot', { machine: targetMachine.name })
      : t('接入你的第一个 Agent')
    : t('今天想做什么？')

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop anywhere animates the stage; the composer handles the files
    <div
      ref={pageRef}
      className="home personal-stage--home"
      data-settled={!intro || undefined}
      data-testid="personal-stage"
      onDragEnter={() => stage.current?.carry(true)}
      onDragLeave={(e) => {
        if (!pageRef.current?.contains(e.relatedTarget as Node | null)) stage.current?.carry(false)
      }}
      onDrop={() => stage.current?.carry(false)}
    >
      {mobile ? (
        <div className="personal-stage__mobile-nav">
          <IconButton title={t('展开会话列表')} onClick={() => navigate('/')}>
            <Icon name="sidebar" />
          </IconButton>
        </div>
      ) : null}

      <div className="home__center">
        <Stage
          ref={stage}
          actors={actors}
          heroId={ghost ? null : (selectedBot?.id ?? null)}
          focused={focused}
          intro={intro}
          onPick={(id) => {
            if (id === selectedBot?.id) textareaRef.current?.focus()
            else {
              stage.current?.summon(id)
              setBotPick({ scope: scopeKey, botId: id })
              setPickChoice(null)
              saveLastBot(meId, teamId, id)
            }
          }}
        >
          <h1 className="home__title">{title}</h1>

          {ghost ? (
            <GuideCard machine={targetMachine} onBindMachine={onBindMachine} onNewBot={onNewBot} />
          ) : (
            <div
              className="home-card ui-panel-swap"
              onFocusCapture={() => setFocused(true)}
              onBlurCapture={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
              }}
              onInput={typed}
            >
              <div className="home-shelf" data-testid="home-shelf">
                <Picker
                  label={t('选择项目')}
                  items={projectItems}
                  open={projectOpen}
                  onOpenChange={setProjectOpen}
                  trigger={
                    <button
                      type="button"
                      className="home-shelf__trigger"
                      data-perch
                      aria-label={activeProject ? `${t('选择项目')}: ${activeProject.name}` : t('不指定项目')}
                    >
                      <Icon name="folder" size={13} />
                      <span className="home-shelf__label">{activeProject?.name ?? t('不指定项目')}</span>
                      <Icon name="chevron-down" size={10} />
                    </button>
                  }
                  footer={(close) => (
                    <button
                      type="button"
                      className="home-picker__action"
                      onClick={() => {
                        close()
                        setCreatingProject(true)
                      }}
                    >
                      <Icon name="folder-plus" size={13} />
                      {t('+ 新项目')}
                    </button>
                  )}
                />

                {activeProject?.workspaceConfig.kind === 'local' ? (
                  <span
                    className="home-shelf__note personal-shelf__path"
                    title={activeProject.workspaceConfig.path}
                  >
                    {activeProject.workspaceConfig.path}
                  </span>
                ) : null}

                {selectedBot ? (
                  selectedBot.presence === 'online' || selectedBot.presence === 'running' ? null : (
                    <span className="home-shelf__note">{t('离线 · 上线后执行')}</span>
                  )
                ) : workspaceLoaded ? (
                  <button
                    type="button"
                    className="home-shelf__mode"
                    onClick={() => onNewBot(targetMachine?.id ?? requiredMachineId ?? undefined)}
                  >
                    <Icon name="plus" size={12} />
                    <span>
                      {targetMachine
                        ? t('在 {machine} 上新建 Bot', { machine: targetMachine.name })
                        : t('新建 Bot')}
                    </span>
                  </button>
                ) : null}
              </div>

              <FilePickers uploads={staged} imageRef={imagePickerRef} fileRef={filePickerRef} />
              <Composer
                value={draft}
                onChange={updateDraft}
                onSend={() => void submit()}
                canSend={canSend}
                busy={busy}
                disabled={busy}
                sent={sent}
                onFiles={staged.add}
                maxInputHeight={Math.min(MAX_INPUT_PX, window.innerHeight * 0.4)}
                placeholder={t('输入你想做的事')}
                inputRef={textareaRef}
                textareaProps={{ 'aria-label': t('输入你想做的事') }}
                tools={[
                  { icon: 'smile', label: t('表情') },
                  { icon: 'paperclip', label: t('附件'), onClick: () => filePickerRef.current?.click() },
                  { icon: 'image', label: t('图片'), onClick: () => imagePickerRef.current?.click() },
                ]}
                hint={false}
                above={
                  staged.shown.length ? (
                    <div className="composer__chips" data-testid="composer-chips">
                      <AttachmentChips uploads={staged} />
                    </div>
                  ) : undefined
                }
                accessory={
                  <>
                    <TaskBotPicker
                      bot={selectedBot}
                      options={availableBots}
                      onPick={(nextBotId) => {
                        setBotPick({ scope: scopeKey, botId: nextBotId })
                        setPickChoice(null)
                        saveLastBot(meId, teamId, nextBotId)
                      }}
                    />
                    {selectedBot ? (
                      <span className="run-config">
                        <RunConfigChip
                          key={selectedBot.id}
                          bot={selectedBot}
                          pick={effectivePick}
                          bare
                          onPick={(next) =>
                            setPickChoice({
                              scope: scopeKey,
                              botId: selectedBot.id,
                              pick: next,
                            })
                          }
                        />
                      </span>
                    ) : null}
                  </>
                }
              />
            </div>
          )}
        </Stage>
      </div>

      <Presence>
        {creatingProject ? (
          <ProjectDialog
            open
            onClose={() => setCreatingProject(false)}
            onSaved={(created) => selectProject(created.id)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
