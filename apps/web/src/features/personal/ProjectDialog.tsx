import type {
  DirListingDto,
  MachineDto,
  PersonalProjectDto,
  PersonalWorkspaceConfig,
} from '@gonggong/protocol'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { Alert, Button, Dialog, Icon, Input, PopUpButton, Spinner } from '../../ui'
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

/** Single-directory browser over `/machines/:id/dirs` with silent git detection (no branch hints). */
function SingleDirBrowser({
  machines,
  machineId,
  initialPath,
  onMachineChange,
  onPick,
  onCancel,
}: {
  machines: MachineDto[]
  machineId: string
  initialPath: string | null
  onMachineChange: (id: string) => void
  onPick: (machineId: string, path: string) => void
  onCancel: () => void
}) {
  const [path, setPath] = useState<string | null>(initialPath)
  const [dir, setDir] = useState<DirListingDto | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!machineId) return
    let live = true
    setDir(null)
    setError(null)
    const q = path ? `?path=${encodeURIComponent(path)}` : ''
    api.get<DirListingDto>(`/machines/${machineId}/dirs${q}`).then(
      (res) => {
        if (live) setDir(res)
      },
      (e) => {
        if (live) setError(errorText(e))
      },
    )
    return () => {
      live = false
    }
  }, [machineId, path])

  const up = dir ? parentOf(dir.path) : null

  return (
    <div className="personal-dir__panel">
      <div className="personal-dir__head">
        {machines.length > 1 ? (
          <PopUpButton
            size="small"
            aria-label={t('选择电脑')}
            value={machineId}
            options={machines.map((m) => ({ value: m.id, label: m.name }))}
            onChange={(id) => {
              onMachineChange(id)
              setPath(null)
            }}
          />
        ) : null}
        <Button
          size="small"
          icon="arrow-turn-left-up"
          aria-label={t('上一级')}
          disabled={!up}
          onClick={() => up && setPath(up)}
        />
        <span className="personal-dir__current" title={dir?.path ?? ''}>
          {dir?.path ?? t('加载中')}
        </span>
      </div>

      {dir?.places.length ? (
        <div className="personal-dir__places">
          {dir.places.map((p) => (
            <Button key={p.path} size="small" variant="plain" onClick={() => setPath(p.path)}>
              {p.name}
            </Button>
          ))}
        </div>
      ) : null}

      {error ? <Alert variant="error" description={error} /> : null}

      <div className="personal-dir__list">
        {!dir && !error ? (
          <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
            <Spinner />
          </div>
        ) : dir?.entries.length ? (
          dir.entries.map((entry) => (
            <button
              key={entry.name}
              type="button"
              className="personal-dir__item"
              onClick={() => setPath(joinPath(dir.path, entry.name))}
            >
              <Icon name="folder" size={14} />
              <span className="personal-nav__label">{entry.name}</span>
              <Icon name="chevron-right" size={12} />
            </button>
          ))
        ) : (
          <div style={{ padding: 12, color: 'var(--label-secondary)', fontSize: 'var(--text-callout-size)' }}>
            {t('没有子目录')}
          </div>
        )}
      </div>

      <div className="personal-dir__foot">
        <Button size="small" onClick={onCancel}>
          {t('取消')}
        </Button>
        <Button
          size="small"
          variant="primary"
          disabled={!dir || !!dir.unusable}
          onClick={() => dir && onPick(machineId, dir.path)}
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

  const initialMachine =
    (project?.workspaceConfig.kind === 'local' ? project.workspaceConfig.machineId : null) ??
    myMachines.find((m) => m.online)?.id ??
    myMachines[0]?.id ??
    ''
  const initialPath = project?.workspaceConfig.kind === 'local' ? project.workspaceConfig.path : ''

  const [name, setName] = useState(project?.name ?? '')
  const [nameEdited, setNameEdited] = useState(Boolean(project?.name))
  const [defaultBotId, setDefaultBotId] = useState<string | null>(project?.defaultBotId ?? null)
  const [defaultModel, setDefaultModel] = useState<string | null>(project?.defaultModel ?? null)
  const [machineId, setMachineId] = useState(initialMachine)
  const [dirPath, setDirPath] = useState(initialPath)
  const [browsing, setBrowsing] = useState(false)
  const [busy, setBusy] = useState(false)
  const localMachineId = dirPath && machineId ? machineId : null
  const availableBots = useMemo(
    () => availablePersonalBots(bots, meId, localMachineId),
    [bots, meId, localMachineId],
  )

  useEffect(() => {
    if (!open) return
    const nextMachine =
      (project?.workspaceConfig.kind === 'local' ? project.workspaceConfig.machineId : null) ??
      myMachines.find((m) => m.online)?.id ??
      myMachines[0]?.id ??
      ''
    setName(project?.name ?? '')
    setNameEdited(Boolean(project?.name))
    setDefaultBotId(project?.defaultBotId ?? null)
    setDefaultModel(project?.defaultModel ?? null)
    setMachineId(nextMachine)
    setDirPath(project?.workspaceConfig.kind === 'local' ? project.workspaceConfig.path : '')
    setBrowsing(false)
  }, [open, project, myMachines])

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
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      closeOnScrim={false}
      width={520}
      title={project ? t('项目设置') : t('新建项目')}
      actions={[
        { label: t('取消'), disabled: busy, onClick: onClose },
        {
          label: project ? t('保存') : t('创建'),
          variant: 'primary',
          loading: busy,
          disabled: !name.trim(),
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
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setNameEdited(e.target.value.trim().length > 0)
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
              <Button size="small" variant="plain" onClick={() => setDirPath('')}>
                {t('清除目录')}
              </Button>
            ) : null}
            <Button size="small" disabled={!myMachines.length} onClick={() => setBrowsing((v) => !v)}>
              {t('选择目录')}
            </Button>
          </div>
          {browsing && machineId ? (
            <SingleDirBrowser
              machines={myMachines}
              machineId={machineId}
              initialPath={dirPath || null}
              onMachineChange={(nextMachine) => {
                setMachineId(nextMachine)
                if (
                  dirPath &&
                  defaultBotId &&
                  !availablePersonalBots(bots, meId, nextMachine).some((b) => b.id === defaultBotId)
                ) {
                  setDefaultBotId(null)
                  setDefaultModel(null)
                }
              }}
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
          onBotChange={(nextBotId) => {
            setDefaultBotId(nextBotId)
            setDefaultModel(null)
          }}
          onModelChange={setDefaultModel}
        />
      </div>
    </Dialog>
  )
}
