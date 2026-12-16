import type { McpServer, McpServerDto } from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import {
  Alert,
  AlertDialog,
  Button,
  Form,
  FormRow,
  GroupBox,
  Icon,
  SegmentedControl,
  Spinner,
  Switch,
  Tag,
  TextField,
  toast,
  useDiscardGuard,
} from '../../../ui'
import { botCapabilitiesApi } from '../capabilitiesApi'

function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (k) out[k] = v
  }
  return out
}

function formatKv(rec: Record<string, string>): string {
  return Object.entries(rec)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

export function BotToolsPanel({
  botId,
  owner,
  onDirtyChange,
}: {
  botId: string
  owner: boolean
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [servers, setServers] = useState<McpServerDto[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<'new' | McpServerDto | null>(null)
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [url, setUrl] = useState('')
  const [kvText, setKvText] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [saving, setSaving] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [removing, setRemoving] = useState<McpServerDto | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setServers(await botCapabilitiesApi.listMcp(botId))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载失败'))
    } finally {
      setLoading(false)
    }
  }, [botId])

  useEffect(() => {
    void load()
  }, [load])

  const dirty =
    editing === 'new'
      ? Boolean(name.trim() || command.trim() || url.trim() || argsText.trim() || kvText.trim())
      : editing !== null &&
        (name !== editing.config.name ||
          enabled !== editing.enabled ||
          transport !== editing.config.transport ||
          (transport === 'stdio'
            ? editing.config.transport !== 'stdio' ||
              command !== editing.config.command ||
              argsText !== editing.config.args.join(' ') ||
              kvText !== formatKv(editing.config.env)
            : editing.config.transport !== 'http' ||
              url !== editing.config.url ||
              kvText !== formatKv(editing.config.headers)))

  useEffect(() => {
    onDirtyChange?.(owner && dirty)
  }, [owner, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const guard = useDiscardGuard(owner && dirty, () => setEditing(null))

  const openNew = () => {
    setEditing('new')
    setTransport('stdio')
    setName('')
    setCommand('')
    setArgsText('')
    setUrl('')
    setKvText('')
    setEnabled(true)
  }

  const openEdit = (item: McpServerDto) => {
    setEditing(item)
    setEnabled(item.enabled)
    setName(item.config.name)
    if (item.config.transport === 'stdio') {
      setTransport('stdio')
      setCommand(item.config.command)
      setArgsText(item.config.args.join(' '))
      setUrl('')
      setKvText(formatKv(item.config.env))
    } else {
      setTransport('http')
      setUrl(item.config.url)
      setCommand('')
      setArgsText('')
      setKvText(formatKv(item.config.headers))
    }
  }

  const valid =
    Boolean(name.trim()) && (transport === 'stdio' ? Boolean(command.trim()) : Boolean(url.trim()))

  const save = async () => {
    if (!valid || saving) return
    const config: McpServer =
      transport === 'stdio'
        ? {
            transport: 'stdio',
            name: name.trim(),
            command: command.trim(),
            args: argsText.trim() ? argsText.trim().split(/\s+/) : [],
            env: parseKv(kvText),
          }
        : {
            transport: 'http',
            name: name.trim(),
            url: url.trim(),
            headers: parseKv(kvText),
          }
    setSaving(true)
    try {
      if (editing === 'new') {
        await botCapabilitiesApi.createMcp(botId, { enabled, config })
        toast({ type: 'success', message: t('工具「{name}」已添加', { name: config.name }) })
      } else if (editing) {
        await botCapabilitiesApi.updateMcp(botId, editing.id, { enabled, config })
        toast({ type: 'success', message: t('工具「{name}」已保存', { name: config.name }) })
      }
      setEditing(null)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (item: McpServerDto, next: boolean) => {
    if (togglingId) return
    setTogglingId(item.id)
    try {
      await botCapabilitiesApi.updateMcp(botId, item.id, { enabled: next, config: item.config })
      setServers((prev) => prev?.map((s) => (s.id === item.id ? { ...s, enabled: next } : s)) ?? null)
    } catch (e) {
      toastError(e)
    } finally {
      setTogglingId(null)
    }
  }

  const confirmDelete = async () => {
    if (!removing || deleting) return
    const target = removing
    setDeleting(true)
    try {
      await botCapabilitiesApi.deleteMcp(botId, target.id)
      toast({ type: 'success', message: t('已移除「{name}」', { name: target.config.name }) })
      setRemoving(null)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setDeleting(false)
    }
  }

  if (editing) {
    return (
      <>
        <div className="bot-panel">
          <div className="bot-panel__toolbar">
            <Button size="small" variant="plain" onClick={guard.requestClose}>
              <Icon name="chevron-left" size={12} /> {t('工具列表')}
            </Button>
          </div>
          <Form onSubmit={() => void save()}>
            <FormRow label={t('名称')}>
              <TextField
                aria-label={t('名称')}
                value={name}
                placeholder="github"
                onChange={(e) => setName(e.target.value)}
              />
            </FormRow>
            <FormRow label={t('类型')}>
              <SegmentedControl<'stdio' | 'http'>
                aria-label={t('类型')}
                value={transport}
                items={[
                  { value: 'stdio', label: 'Stdio' },
                  { value: 'http', label: 'HTTP' },
                ]}
                onChange={setTransport}
              />
            </FormRow>
            {transport === 'stdio' ? (
              <>
                <FormRow label={t('命令')}>
                  <TextField
                    aria-label={t('命令')}
                    value={command}
                    placeholder="npx"
                    onChange={(e) => setCommand(e.target.value)}
                  />
                </FormRow>
                <FormRow label={t('参数')}>
                  <TextField
                    aria-label={t('参数')}
                    value={argsText}
                    placeholder="-y @modelcontextprotocol/server-github"
                    onChange={(e) => setArgsText(e.target.value)}
                  />
                </FormRow>
                <FormRow label={t('环境变量')} align="top">
                  <TextField
                    multiline
                    rows={3}
                    aria-label={t('环境变量')}
                    value={kvText}
                    placeholder="KEY=VALUE"
                    onChange={(e) => setKvText(e.target.value)}
                  />
                </FormRow>
              </>
            ) : (
              <>
                <FormRow label="URL">
                  <TextField
                    aria-label="URL"
                    value={url}
                    placeholder="https://mcp.example.com/sse"
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </FormRow>
                <FormRow label={t('请求头')} align="top">
                  <TextField
                    multiline
                    rows={3}
                    aria-label={t('请求头')}
                    value={kvText}
                    placeholder="Authorization=Bearer ..."
                    onChange={(e) => setKvText(e.target.value)}
                  />
                </FormRow>
              </>
            )}
            <FormRow label={t('启用')}>
              <Switch aria-label={t('启用')} checked={enabled} onChange={setEnabled} />
            </FormRow>
          </Form>
          <div className="bot-panel__footer">
            <span />
            <Button
              variant="primary"
              disabled={!valid || !dirty || saving}
              loading={saving}
              onClick={() => void save()}
            >
              {t('保存')}
            </Button>
          </div>
        </div>
        {guard.dialog}
      </>
    )
  }

  return (
    <div className="bot-panel">
      {owner ? (
        <div className="bot-panel__toolbar">
          <span />
          <Button size="small" variant="primary" onClick={openNew}>
            {t('添加工具')}
          </Button>
        </div>
      ) : null}

      {error ? (
        <Alert
          variant="error"
          title={t('加载失败')}
          description={error}
          retrying={loading}
          onRetry={() => void load()}
        />
      ) : loading && !servers ? (
        <div className="bot-panel__center">
          <Spinner />
        </div>
      ) : !servers?.length ? (
        <div className="bot-panel__empty">{t('尚未添加 Bot 专属工具')}</div>
      ) : (
        <GroupBox>
          {servers.map((item) => (
            <div key={item.id} className="bot-cap-row">
              <div className="bot-cap-row__main">
                <div className="bot-cap-row__head">
                  <span className="bot-cap-row__title">{item.config.name}</span>
                  <Tag tone="gray">{item.config.transport.toUpperCase()}</Tag>
                </div>
                <span className="bot-cap-row__excerpt">
                  {item.config.transport === 'stdio'
                    ? [item.config.command, ...item.config.args].join(' ')
                    : item.config.url}
                </span>
              </div>
              {owner ? (
                <div className="bot-cap-row__actions">
                  <Switch
                    aria-label={item.config.name}
                    checked={item.enabled}
                    loading={togglingId === item.id}
                    disabled={togglingId === item.id}
                    onChange={(next) => void toggle(item, next)}
                  />
                  <Button size="small" variant="plain" onClick={() => openEdit(item)}>
                    {t('编辑')}
                  </Button>
                  <Button size="small" variant="plain" onClick={() => setRemoving(item)}>
                    {t('移除')}
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </GroupBox>
      )}

      <AlertDialog
        open={!!removing}
        title={t('要移除「{name}」吗？', { name: removing?.config.name ?? '' })}
        message={t('移除后该 Bot 下一轮运行起不再加载此 MCP 工具。')}
        onClose={() => {
          if (!deleting) setRemoving(null)
        }}
        actions={[
          { label: t('取消'), disabled: deleting, onClick: () => setRemoving(null) },
          {
            label: t('移除'),
            variant: 'destructive',
            loading: deleting,
            disabled: deleting,
            onClick: () => void confirmDelete(),
          },
        ]}
      />
    </div>
  )
}
