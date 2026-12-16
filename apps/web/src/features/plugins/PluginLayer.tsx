import {
  AGENT_META,
  type GroupDto,
  type GroupPluginDto,
  type PluginDto,
  type SkillFile,
} from '@gonggong/protocol'
import { type ReactNode, useRef, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { attempt, toastError } from '../../lib/errors'
import { ago } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  EmptyState,
  GroupBox,
  GroupRow,
  IconButton,
  NoPluginsArt,
  Presence,
  Spinner,
  Switch,
  Tag,
  toast,
} from '../../ui'
import { BotAvatar } from '../bots/avatars'
import { FolderInput, kb } from '../config/SkillLayer'
import { folderSkillFiles, zipSkillFiles } from '../config/skillFiles'
import {
  agentsText,
  BLOCKER_TAG,
  blockerText,
  LAYER_LABEL,
  mcpNames,
  permissionsText,
  secretsText,
  sourceText,
} from './model'
import { PluginTile, pluginIcon } from './PluginTile'
import { loadPlugins, togglePlugin, useGroupPlugins, useGroupPluginsError } from './store'
import '../config/config.css'
import './plugins.css'

/** A plugin's manifest at a glance: title, name and version, layer, agents, secrets, license and source. */
function PluginInfo({ p, extra }: { p: PluginDto; extra?: ReactNode }) {
  const m = p.manifest
  return (
    <div className="plg-row">
      <PluginTile m={m} src={pluginIcon(p)} />
      <div className="plg-row__text">
        <div className="plg-row__title">
          <b>{m.title}</b>
          <span className="plg-row__id">{`${m.name} ${m.version}`}</span>
          <Tag tone={p.layer === 'group' ? 'blue' : 'gray'}>{LAYER_LABEL[p.layer]}</Tag>
          {p.builtin ? <Tag tone="gray">{t('内置')}</Tag> : null}
        </div>
        <div className="plg-row__desc">
          {[
            t('支持：{agents}', { agents: agentsText(m) }),
            t('需要密钥：{names}', { names: secretsText(m) }),
            t('最低客户端版本 {v}', { v: m.minDaemon }),
          ].join(' · ')}
          {extra}
        </div>
        {m.permissions.length || m.contributes.mcp.length ? (
          <div className="plg-row__desc">
            {[
              t('权限：{list}', { list: permissionsText(m) }),
              t('MCP 服务：{names}', { names: mcpNames(m).join(t('、')) }),
            ].join(' · ')}
          </div>
        ) : null}
        <div className="plg-row__desc">{sourceText(m)}</div>
      </div>
    </div>
  )
}

/** 上传文件夹… / 上传 zip…: a new plugin, or a new version of the layer's plugin of the same name. */
function PluginUpload({ base, onDone }: { base: string; onDone: () => void }) {
  const folder = useRef<HTMLInputElement>(null)
  const zip = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'folder' | 'zip' | null>(null)
  const upload = async (from: 'folder' | 'zip', read: Promise<SkillFile[]>) => {
    setBusy(from)
    try {
      const files = await read
      if (!files.length) throw new Error(t('没有读到文件'))
      const p = await api.post<PluginDto>(base, { files })
      toast({
        type: 'success',
        message: t('已上传 {title} {version}，下一轮任务生效', {
          title: p.manifest.title,
          version: p.manifest.version,
        }),
      })
      onDone()
    } catch (e) {
      toastError(e, t('上传失败'))
    } finally {
      setBusy(null)
    }
  }
  return (
    <span className="plg-upload">
      <Button disabled={!!busy} loading={busy === 'folder'} onClick={() => folder.current?.click()}>
        {t('上传文件夹…')}
      </Button>
      <FolderInput
        inputRef={folder}
        label={t('上传文件夹')}
        onFiles={(fs) => void upload('folder', folderSkillFiles(fs))}
      />
      <Button disabled={!!busy} loading={busy === 'zip'} onClick={() => zip.current?.click()}>
        {t('上传 zip…')}
      </Button>
      <input
        ref={zip}
        type="file"
        accept=".zip,application/zip"
        hidden
        aria-label={t('上传 zip')}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void upload('zip', zipSkillFiles(f))
          e.target.value = ''
        }}
      />
    </span>
  )
}

function DeletePlugin({ base, p, onDone }: { base: string; p: PluginDto; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton
        title={t('删除 {name}', { name: p.manifest.title })}
        size="regular"
        onClick={() => setOpen(true)}
      >
        {'trash' as const}
      </IconButton>
      <Presence>
        {open ? (
          <ConfirmActionDialog
            title={t('要删除插件 {name} 吗？', { name: p.manifest.title })}
            message={t('删除后历史版本一并移除，无法恢复。')}
            consequences={[t('用到它的群下一轮起不再加载这个插件')]}
            label={t('删除')}
            done={t('已删除 {name}', { name: p.manifest.title })}
            run={() => api.del(`${base}/${p.id}`)}
            onDone={() => {
              setOpen(false)
              onDone()
            }}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </Presence>
    </>
  )
}

const UPLOAD_HINT = t('上传含 gonggong-plugin.json 的文件夹或 zip；同名插件再次上传即生成新版本。')

/** One layer's plugins under `base` (`/admin/plugins`, `/teams/:id/plugins`): upload and delete. */
export function PluginLayerList({ base }: { base: string }) {
  const { data, error, loading, reload } = useGet<PluginDto[]>(base)
  return (
    <>
      {error ? (
        <Alert variant="error" title={t('配置加载失败')} description={error} onRetry={reload} />
      ) : null}
      {error && !data ? null : loading && !data ? (
        <Spinner />
      ) : data?.length === 0 ? (
        <EmptyState
          illustration={<NoPluginsArt />}
          title={t('还没有插件')}
          description={UPLOAD_HINT}
          action={<PluginUpload base={base} onDone={reload} />}
        />
      ) : (
        <GroupBox>
          {data?.map((p) => (
            <GroupRow
              key={p.id}
              className="cfg__item"
              label={<PluginInfo p={p} />}
              description={[p.updatedBy, ago(p.updatedAt), kb(p.size)].filter(Boolean).join(' · ')}
            >
              {p.builtin ? null : <DeletePlugin base={base} p={p} onDone={reload} />}
            </GroupRow>
          ))}
        </GroupBox>
      )}
      {data?.length ? (
        <div className="cfg__foot">
          <span className="cfg__hint">{UPLOAD_HINT}</span>
          <span className="spacer" />
          <PluginUpload base={base} onDone={reload} />
        </div>
      ) : null}
    </>
  )
}
