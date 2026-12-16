import type {
  DirListingDto,
  MachineDto,
  PersonalProjectDto,
  PersonalWorkspaceConfig,
} from '@gonggong/protocol'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { Alert, Button, Dialog, Icon, Input, PopUpButton, Spinner, useDiscardGuard } from '../../ui'
import { availablePersonalBots, ProjectBotModelFields } from './BotModelPickers'
import { usePersonalStore } from './store'

const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

const parentOf = (path: string) => {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0) return null
  const parent = trimmed.slice(0, cut + 1)
  return /^([A-Za-z]:)?[\\/]$/.test(parent) ? parent : parent.slice(0, -1)
}

const joinPath = (dir: string, name: string) =>
  `${dir.replace(/[\\/]+$/, '')}${dir.includes('\\') ? '\\' : '/'}${name}`

const resolveDefaultMachine = (proj: PersonalProjectDto | null | undefined, list: MachineDto[]) =>
  (proj?.workspaceConfig.kind === 'local' ? proj.workspaceConfig.machineId : null) ??
  list.find((m) => m.online)?.id ??
  list[0]?.id ??
  ''

/** Single-directory browser over `/machines/:id/dirs` with silent git detection (no branch hints). */
function SingleDirBrowser({
  machines,
  initialMachineId,
  initialPath,
  disabled,
  onPick,
  onCancel,
}: {
  machines: MachineDto[]
  initialMachineId: string
  initialPath: string | null
  disabled?: boolean
  onPick: (machineId: string, path: string) => void
  onCancel: () => void
}) {
  const [pickedMachine, setPickedMachine] = useState(initialMachineId)
  const [path, setPath] = useState<string | null>(initialPath)
  const [dir, setDir] = useState<DirListingDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retrySeq, setRetrySeq] = useState(0)
  const prevTargetRef = useRef<{ machine: string; path: string | null } | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: retrySeq intentionally retriggers directory listing
  useEffect(() => {
    if (!pickedMachine) return
    let live = true
    const targetChanged =
      !prevTargetRef.current ||
      prevTargetRef.current.machine !== pickedMachine ||
      prevTargetRef.current.path !== path
    prevTargetRef.current = { machine: pickedMachine, path }
    setLoading(true)
    if (targetChanged) {
      setDir(null)
      setError(null)
    }
    const q = path ? `?path=${encodeURIComponent(path)}` : ''
    api.get<DirListingDto>(`/machines/${pickedMachine}/dirs${q}`).then(
      (res) => {
        if (!live) return
        setDir(res)
        setError(null)
        setLoading(false)
      },
      (e) => {
        if (!live) return
        setError(errorText(e))
        setLoading(false)
      },
    )
    return () => {
      live = false
    }
  }, [pickedMachine, path, retrySeq])

  const up = dir ? parentOf(dir.path) : error && path ? parentOf(path) : null
  const prevDirRef = useRef<string | null>(null)
  const dirSwappedRef = useRef(false)
  if (dir?.path && prevDirRef.current !== dir.path) {
    if (prevDirRef.current !== null) dirSwappedRef.current = true
    prevDirRef.current = dir.path
  }

  return (
    <div className="personal-dir__panel">
      <div className="personal-dir__head">
        {machines.length > 1 ? (
          <PopUpButton
            size="small"
            aria-label={t('选择电脑')}
            value={pickedMachine}
            disabled={disabled}
            options={machines.map((m) => ({ value: m.id, label: m.name }))}
            onChange={(id) => {
              setPickedMachine(id)
              setPath(null)
            }}
          />
        ) : null}
        <Button
          size="small"
          icon="arrow-turn-left-up"
          aria-label={t('上一级')}
          disabled={disabled || loading || !up}
          onClick={() => up && setPath(up)}
        />
        <span className="personal-dir__current" title={dir?.path ?? ''}>
          {dir?.path ?? (error ? t('加载失败') : t('加载中'))}
        </span>
      </div>

      {dir?.places.length ? (
        <div className="personal-dir__places">
          {dir.places.map((p) => (
            <Button
              key={p.path}
              size="small"
              variant="plain"
              disabled={disabled}
              onClick={() => setPath(p.path)}
            >
              {p.name}
            </Button>
          ))}
        </div>
      ) : null}

      {error ? (
        <Alert
          variant="error"
          description={error}
          retrying={loading}
          onRetry={() => setRetrySeq((n) => n + 1)}
        />
      ) : null}

      {(loading && !error) || dir ? (
        <div className="personal-dir__list">
          {loading && !error ? (
            <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
              <Spinner />
            </div>
          ) : dir?.entries.length ? (
            <div key={dir.path} className={dirSwappedRef.current ? 'ui-fade-swap' : undefined}>
              {dir.entries.map((entry) => (
                <button
                  key={entry.name}
                  type="button"
                  className="personal-dir__item"
                  disabled={disabled}
                  onClick={() => setPath(joinPath(dir.path, entry.name))}
                >
                  <Icon name="folder" size={14} />
                  <span className="personal-nav__label">{entry.name}</span>
                  <Icon name="chevron-right" size={12} />
                </button>
              ))}
            </div>
          ) : !loading && dir && !dir.entries.length && !error ? (
            <div
              style={{ padding: 12, color: 'var(--label-secondary)', fontSize: 'var(--text-callout-size)' }}
            >
              {t('没有子目录')}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="personal-dir__foot">
        <Button size="small" disabled={disabled} onClick={onCancel}>
          {t('取消')}
        </Button>
        <Button
          size="small"
          variant="primary"
          disabled={disabled || !dir || !!dir.unusable}
          onClick={() => dir && onPick(pickedMachine, dir.path)}
        >
          {t('选择此目录')}
        </Button>
      </div>
    </div>
  )
}

export function ProjectDialog({
  open,
  project,
  onClose,
  onSaved,
}: {
  open: boolean
  project?: PersonalProjectDto | null
  onClose: () => void
  onSaved?: (project: PersonalProjectDto) => void
}) {
  const meId = useSession((s) => s.user?.id ?? '')
  const { bots, machines } = useWorkspace(useShallow((s) => ({ bots: s.bots, machines: s.machines })))
  const myMachines = useMemo(() => machines.filter((m) => m.ownerId === meId), [machines, meId])
  const myMachinesRef = useRef(myMachines)
  myMachinesRef.current = myMachines
  const projectRef = useRef(project)
  projectRef.current = project

  const initialMachine = resolveDefaultMachine(project, myMachines)
  const initialPath = project?.workspaceConfig.kind === 'local' ? project.workspaceConfig.path : ''

  const [initialValues, setInitialValues] = useState(() => ({
    name: project?.name ?? '',
    dirPath: initialPath,
    machineId: initialMachine,
    defaultBotId: project?.defaultBotId ?? null,
    defaultModel: project?.defaultModel ?? null,
  }))
  const [name, setName] = useState(project?.name ?? '')
  const [nameEdited, setNameEdited] = useState(Boolean(project?.name))
  const [defaultBotId, setDefaultBotId] = useState<string | null>(project?.defaultBotId ?? null)
  const [defaultModel, setDefaultModel] = useState<string | null>(project?.defaultModel ?? null)
  const [machineId, setMachineId] = useState(initialMachine)
  const [dirPath, setDirPath] = useState(initialPath)
  const [browsing, setBrowsing] = useState(false)
  const [busy, setBusy] = useState(false)
  const composingRef = useRef(false)

  const activeMachineId = machineId || (myMachines.find((m) => m.online)?.id ?? myMachines[0]?.id ?? '')
  const localMachineId = dirPath && machineId ? machineId : null
  const availableBots = useMemo(
    () => availablePersonalBots(bots, meId, localMachineId),
    [bots, meId, localMachineId],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset form only when opening or switching project id
  useEffect(() => {
    if (!open) return
    const proj = projectRef.current
    const nextMachine = resolveDefaultMachine(proj, myMachinesRef.current)
    const nextName = proj?.name ?? ''
    const nextBot = proj?.defaultBotId ?? null
    const nextModel = proj?.defaultModel ?? null
    const nextPath = proj?.workspaceConfig.kind === 'local' ? proj.workspaceConfig.path : ''
    setName(nextName)
    setNameEdited(Boolean(nextName))
    setDefaultBotId(nextBot)
    setDefaultModel(nextModel)
    setMachineId(nextMachine)
    setDirPath(nextPath)
    setBrowsing(false)
    setInitialValues({
      name: nextName,
      dirPath: nextPath,
      machineId: nextMachine,
      defaultBotId: nextBot,
      defaultModel: nextModel,
    })
  }, [open, project?.id])

  const dirty =
    name !== initialValues.name ||
    dirPath !== initialValues.dirPath ||
    (Boolean(dirPath || initialValues.dirPath) && machineId !== initialValues.machineId) ||
    defaultBotId !== initialValues.defaultBotId ||
    defaultModel !== initialValues.defaultModel
  const guard = useDiscardGuard(dirty && !busy, onClose)

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    const workspaceConfig: PersonalWorkspaceConfig =
      dirPath && machineId ? { kind: 'local', machineId, path: dirPath } : { kind: 'none' }
    try {
      const saved = project
        ? await usePersonalStore.getState().updateProject(project.id, {
            name: trimmed,
            defaultBotId,
            defaultModel,
            workspaceConfig,
          })
        : await usePersonalStore.getState().createProject({
            name: trimmed,
            defaultBotId,
            defaultModel,
            workspaceConfig,
          })
      onSaved?.(saved)
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={busy ? () => {} : guard.requestClose}
        closeOnScrim={false}
        width={520}
        title={project ? t('项目设置') : t('新建项目')}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: project ? t('保存') : t('创建'),
            variant: 'primary',
            loading: busy,
            disabled: !name.trim() || busy,
            onClick: () => void save(),
          },
        ]}
      >
        <div className="personal-proj__form">
          <div className="ui-field">
            <label className="ui-field__label" htmlFor="personal-project-name">
              {t('项目名称')}
            </label>
            <Input
              id="personal-project-name"
              aria-label={t('项目名称')}
              placeholder={t('例如：个人博客')}
              maxLength={60}
              disabled={busy}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setNameEdited(e.target.value.trim().length > 0)
              }}
              onCompositionStart={() => {
                composingRef.current = true
              }}
              onCompositionEnd={() => {
                composingRef.current = false
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !composingRef.current &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229 &&
                  e.nativeEvent.keyCode !== 229 &&
                  !busy &&
                  name.trim()
                ) {
                  e.preventDefault()
                  void save()
                }
              }}
            />
          </div>

          <div className="ui-field">
            <span className="ui-field__label">{t('工作目录')}</span>
            <div className="personal-proj__dirbar">
              <span
                className={
                  dirPath ? 'personal-proj__dirpath' : 'personal-proj__dirpath personal-proj__dirpath--empty'
                }
              >
                {dirPath || t('未选择目录（可选）')}
              </span>
              {dirPath ? (
                <Button size="small" variant="plain" disabled={busy} onClick={() => setDirPath('')}>
                  {t('清除目录')}
                </Button>
              ) : null}
              <Button
                size="small"
                disabled={busy || !myMachines.length}
                title={!myMachines.length ? t('需先绑定电脑后才能选择本地目录') : undefined}
                onClick={() => setBrowsing((v) => !v)}
              >
                {t('选择目录')}
              </Button>
            </div>
            {browsing && activeMachineId ? (
              <SingleDirBrowser
                machines={myMachines}
                initialMachineId={activeMachineId}
                initialPath={dirPath || null}
                disabled={busy}
                onCancel={() => setBrowsing(false)}
                onPick={(pickedMachine, pickedPath) => {
                  setMachineId(pickedMachine)
                  setDirPath(pickedPath)
                  if (
                    defaultBotId &&
                    !availablePersonalBots(bots, meId, pickedMachine).some((b) => b.id === defaultBotId)
                  ) {
                    setDefaultBotId(null)
                    setDefaultModel(null)
                  }
                  if (!nameEdited && !name.trim()) setName(baseName(pickedPath))
                  setBrowsing(false)
                }}
              />
            ) : null}
          </div>

          <ProjectBotModelFields
            bots={availableBots}
            botId={defaultBotId}
            model={defaultModel}
            disabled={busy}
            onBotChange={(nextBotId) => {
              setDefaultBotId(nextBotId)
              setDefaultModel(null)
            }}
            onModelChange={setDefaultModel}
          />
        </div>
      </Dialog>
      {guard.dialog}
    </>
  )
}
