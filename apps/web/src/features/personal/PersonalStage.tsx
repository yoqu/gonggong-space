import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '@gonggong/protocol'
import { type ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useIsMobile } from '../../app/viewport'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { storedTeam } from '../../lib/team'
import { Button, Icon, IconButton, Mascot, MenuButton, type MenuItem, Presence, toast } from '../../ui'
import { uploadFile } from '../attachments/api'
import { botCostume } from '../bots/avatars'
import { uuid } from '../chat/MessageComposer'
import { availablePersonalBots, StageBotPicker, StageModelPicker } from './BotModelPickers'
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

  const availableBots = useMemo(
    () => availablePersonalBots(bots, meId, requiredMachineId),
    [bots, meId, requiredMachineId],
  )
  const myMachines = useMemo(() => machines.filter((m) => m.ownerId === meId), [machines, meId])
  const scopeKey = `${meId}:${teamId}:${effectiveProjectId ?? 'none'}`

  const [draft, setDraft] = useState(() => loadPersonalDraft(meId, effectiveProjectId, teamId))
  const [botPick, setBotPick] = useState<{ scope: string; botId: string | null } | null>(null)
  const [modelChoice, setModelChoice] = useState<{
    scope: string
    kind: 'picked'
    botId: string
    model: string | null
  } | null>(null)
  const [filesByScope, setFilesByScope] = useState<Record<string, { id: string; file: File }[]>>({})
  const [dropping, setDropping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const files = filesByScope[scopeKey] ?? []

  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composingRef = useRef(false)
  const sendingRef = useRef(false)

  // Reload isolated draft whenever active project, user, or team changes.
  useEffect(() => {
    setDraft(loadPersonalDraft(meId, effectiveProjectId, teamId))
  }, [meId, teamId, effectiveProjectId])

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

  const effectiveModel = useMemo(() => {
    if (!selectedBot) return null
    if (
      modelChoice?.scope === scopeKey &&
      modelChoice.kind === 'picked' &&
      modelChoice.botId === selectedBot.id
    ) {
      return modelChoice.model
    }
    if (
      activeProject?.defaultModel &&
      (activeProject.defaultBotId === selectedBot.id ||
        (!activeProject.defaultBotId &&
          selectedBot.catalog?.models.some((m) => m.value === activeProject.defaultModel)))
    ) {
      return activeProject.defaultModel
    }
    return null
  }, [selectedBot, modelChoice, scopeKey, activeProject])

  const selectProject = (nextId: string | null) => {
    useShellMode.getState().selectProject(meId, teamId, nextId)
  }

  const updateDraft = (next: string) => {
    setDraft(next)
    savePersonalDraft(meId, effectiveProjectId, next, teamId)
  }

  const clearScopeFiles = () =>
    setFilesByScope((prev) => {
      if (!(scopeKey in prev)) return prev
      const rest = { ...prev }
      delete rest[scopeKey]
      return rest
    })

  const addFiles = (incoming: File[]) => {
    if (!incoming.length) return
    setFilesByScope((prev) => {
      const next = [...(prev[scopeKey] ?? [])]
      for (const file of incoming) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          toast({ type: 'error', message: t('{name} 超过 50 MB，未添加', { name: file.name }) })
          continue
        }
        if (next.length >= MAX_ATTACHMENTS) {
          toast({ type: 'warning', message: t('每条消息最多 {n} 个附件', { n: MAX_ATTACHMENTS }) })
          break
        }
        next.push({ id: uuid(), file })
      }
      return { ...prev, [scopeKey]: next }
    })
  }

  const onFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    addFiles([...(e.target.files ?? [])])
    e.target.value = ''
  }

  const canSend = !busy && !!selectedBot && (draft.trim().length > 0 || files.length > 0)

  const submit = async () => {
    if (sendingRef.current || busy || !selectedBot) return
    const trimmed = draft.trim()
    if (!trimmed && !files.length) return
    sendingRef.current = true
    setBusy(true)
    const runOptions = effectiveModel ? { model: effectiveModel } : undefined
    try {
      saveLastProject(meId, teamId, effectiveProjectId)
      saveLastBot(meId, teamId, selectedBot.id)

      if (!files.length) {
        const created = await usePersonalStore.getState().createTask({
          projectId: effectiveProjectId,
          botId: selectedBot.id,
          body: trimmed,
          clientId: uuid(),
          attachmentIds: [],
          ...(runOptions ? { runOptions } : {}),
          ...(activeProject ? { workspaceConfig: activeProject.workspaceConfig } : {}),
        })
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
        ...(runOptions ? { runOptions } : {}),
        ...(activeProject ? { workspaceConfig: activeProject.workspaceConfig } : {}),
      })
      const uploads = await Promise.all(files.map((item) => uploadFile(created.id, item.file, () => {}).done))
      await api.post(`/groups/${created.id}/messages`, {
        body: trimmed,
        clientId: uuid(),
        attachmentIds: uploads.map((u) => u.id),
        botId: selectedBot.id,
        ...(runOptions ? { runOptions: { [selectedBot.id]: runOptions } } : {}),
      })
      updateDraft('')
      clearScopeFiles()
      navigate(`/tasks/${created.id}`)
    } catch (e) {
      toastError(e)
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    void submit()
  }

  const projectMenuItems: MenuItem[] = useMemo(
    () => [
      ...projects.map((p) => ({
        value: `proj:${p.id}`,
        label: p.name,
        checked: effectiveProjectId === p.id,
        icon: 'folder' as const,
      })),
      ...(projects.length ? [{ separator: true as const }] : []),
      {
        value: 'none',
        label: t('不指定项目'),
        checked: effectiveProjectId === null,
      },
      { separator: true as const },
      {
        value: 'new',
        label: t('+ 新项目'),
        icon: 'plus' as const,
      },
    ],
    [projects, effectiveProjectId],
  )

  return (
    <div className="personal-stage" data-testid="personal-stage">
      {mobile ? (
        <div className="personal-stage__mobile-nav">
          <IconButton title={t('展开会话列表')} onClick={() => navigate('/')}>
            <Icon name="sidebar" />
          </IconButton>
        </div>
      ) : null}

      <div className="personal-stage__center">
        <Mascot
          size={84}
          action={selectedBot?.presence === 'running' ? 'run' : 'idle'}
          costume={selectedBot ? botCostume(selectedBot) : undefined}
        />
        <h1 className="personal-stage__title">{t('今天想做什么？')}</h1>

        <div className="personal-stage__card">
          <div className="personal-stage__project-bar">
            <MenuButton
              className="personal-stage__project-btn"
              aria-label={activeProject ? `${t('选择项目')}: ${activeProject.name}` : t('不指定项目')}
              portal
              items={projectMenuItems}
              onSelect={(value) => {
                if (value === 'new') setCreatingProject(true)
                else if (value === 'none') selectProject(null)
                else if (value.startsWith('proj:')) selectProject(value.slice('proj:'.length))
              }}
            >
              <Icon name="folder" size={14} />
              <span>{activeProject?.name ?? t('不指定项目')}</span>
              <Icon name="chevron-down" size={11} />
            </MenuButton>
          </div>

          {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for composer files */}
          <div
            className={cx('personal-stage__composer', dropping && 'personal-stage__composer--drop')}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              setDropping(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
            }}
            onDrop={(e) => {
              setDropping(false)
              if (e.dataTransfer.files.length) {
                e.preventDefault()
                addFiles(Array.from(e.dataTransfer.files))
              }
            }}
          >
            {files.length ? (
              <div className="personal-stage__files">
                {files.map(({ id, file }) => (
                  <span key={id} className="personal-stage__file">
                    <Icon name="paperclip" size={12} />
                    <span className="personal-stage__file-name">{file.name}</span>
                    <button
                      type="button"
                      className="att-chip__rm"
                      aria-label={t('移除 {name}', { name: file.name })}
                      onClick={() =>
                        setFilesByScope((prev) => ({
                          ...prev,
                          [scopeKey]: (prev[scopeKey] ?? []).filter((item) => item.id !== id),
                        }))
                      }
                    >
                      <Icon name="xmark" size={10} weight={2.2} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <textarea
              ref={textareaRef}
              className="personal-stage__textarea"
              aria-label={t('输入你想做的事')}
              placeholder={t('输入你想做的事')}
              value={draft}
              disabled={busy}
              onChange={(e) => updateDraft(e.target.value)}
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault()
                  addFiles(Array.from(e.clipboardData.files))
                }
              }}
              onCompositionStart={() => {
                composingRef.current = true
              }}
              onCompositionEnd={() => {
                setTimeout(() => {
                  composingRef.current = false
                })
              }}
              onKeyDown={onKeyDown}
            />

            <input ref={fileInputRef} type="file" multiple hidden onChange={onFilePick} />

            <div className="personal-stage__toolbar">
              <button
                type="button"
                className="pn-composer__tool"
                aria-label={t('添加附件')}
                title={t('添加附件')}
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="paperclip" size={16} />
              </button>

              <div className="personal-stage__pickers">
                <StageBotPicker
                  bots={availableBots}
                  selectedBot={selectedBot}
                  onSelect={(nextBotId) => {
                    setBotPick({ scope: scopeKey, botId: nextBotId })
                    setModelChoice({ scope: scopeKey, kind: 'picked', botId: nextBotId, model: null })
                    saveLastBot(meId, teamId, nextBotId)
                  }}
                />
                <StageModelPicker
                  bot={selectedBot}
                  value={effectiveModel}
                  onSelect={(nextModel) => {
                    if (selectedBot) {
                      setModelChoice({
                        scope: scopeKey,
                        kind: 'picked',
                        botId: selectedBot.id,
                        model: nextModel,
                      })
                    }
                  }}
                />
              </div>

              <button
                type="button"
                className="pn-composer__send"
                aria-label={t('发送')}
                title={t('发送（Enter），换行（Shift/Ctrl + Enter）')}
                data-state={busy ? 'busy' : canSend ? 'ready' : 'idle'}
                disabled={!canSend}
                onClick={() => void submit()}
              >
                <Icon name="send" weight={2.2} />
              </button>
            </div>
          </div>
        </div>

        {workspaceLoaded && !availableBots.length ? (
          <div className="personal-stage__onboarding">
            <Button size="small" onClick={onBindMachine}>
              {t('绑定电脑#personal')}
            </Button>
            <Button
              size="small"
              variant="primary"
              onClick={() => onNewBot(requiredMachineId ?? myMachines[0]?.id)}
            >
              {t('创建 Bot')}
            </Button>
          </div>
        ) : null}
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
