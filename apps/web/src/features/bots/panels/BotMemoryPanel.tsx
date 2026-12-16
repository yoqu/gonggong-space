import type {
  BotMemoriesDto,
  BotMemoryDetailDto,
  BotMemoryDto,
  BotMemoryVersionDto,
} from '@gonggong/protocol'
import { KNOWLEDGE_BODY_MAX, KNOWLEDGE_TITLE_MAX } from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { ago } from '../../../lib/time'
import {
  Alert,
  AlertDialog,
  Button,
  Disclosure,
  GroupBox,
  Icon,
  MarkdownEditor,
  SearchField,
  Spinner,
  Switch,
  Tag,
  TextField,
  toast,
  useDiscardGuard,
} from '../../../ui'
import { botCapabilitiesApi } from '../capabilitiesApi'

export function BotMemoryPanel({
  botId,
  canEdit,
  onDirtyChange,
}: {
  botId: string
  canEdit: boolean
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [data, setData] = useState<BotMemoriesDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<'new' | BotMemoryDetailDto | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [pinned, setPinned] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pinningId, setPinningId] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [rollingVersion, setRollingVersion] = useState<number | null>(null)
  const [removing, setRemoving] = useState<BotMemoryDto | null>(null)
  const [versions, setVersions] = useState<BotMemoryVersionDto[] | null>(null)

  const load = useCallback(
    async (q = query) => {
      setLoading(true)
      setError('')
      try {
        setData(await botCapabilitiesApi.listMemories(botId, q))
      } catch (e) {
        setError(e instanceof Error ? e.message : t('加载失败'))
      } finally {
        setLoading(false)
      }
    },
    [botId, query],
  )

  useEffect(() => {
    void load('')
  }, [load])

  const editable = canEdit && (data?.canManage ?? true)
  const dirty =
    editing === 'new'
      ? Boolean(title.trim() || body.trim())
      : editing !== null && (title !== editing.title || body !== editing.body || pinned !== editing.pinned)

  useEffect(() => {
    onDirtyChange?.(editable && dirty)
  }, [editable, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const guard = useDiscardGuard(editable && dirty, () => setEditing(null))

  const openNew = () => {
    setEditing('new')
    setTitle('')
    setBody('')
    setPinned(false)
    setVersions(null)
  }

  const openEntry = async (entry: BotMemoryDto) => {
    if (openingId) return
    setOpeningId(entry.id)
    setVersions(null)
    try {
      const detail = await botCapabilitiesApi.getMemory(botId, entry.id)
      setEditing(detail)
      setTitle(detail.title)
      setBody(detail.body)
      setPinned(detail.pinned)
      const list = await botCapabilitiesApi.listMemoryVersions(botId, entry.id).catch(() => [])
      setVersions(list)
    } catch (e) {
      toastError(e)
    } finally {
      setOpeningId(null)
    }
  }

  const save = async () => {
    const trimmed = title.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      if (editing === 'new') {
        await botCapabilitiesApi.createMemory(botId, { title: trimmed, body, tags: [], pinned })
        toast({ type: 'success', message: t('记忆已创建') })
      } else if (editing) {
        await botCapabilitiesApi.updateMemory(botId, editing.id, {
          baseVersion: editing.version,
          title: trimmed,
          body,
          pinned,
        })
        toast({ type: 'success', message: t('记忆已保存') })
      }
      setEditing(null)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const togglePin = async (entry: BotMemoryDto) => {
    if (pinningId) return
    setPinningId(entry.id)
    try {
      await botCapabilitiesApi.updateMemory(botId, entry.id, {
        baseVersion: entry.version,
        pinned: !entry.pinned,
      })
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setPinningId(null)
    }
  }

  const confirmDelete = async () => {
    if (!removing || deleting) return
    const target = removing
    setDeleting(true)
    try {
      await botCapabilitiesApi.deleteMemory(botId, target.id)
      toast({ type: 'success', message: t('已删除「{title}」', { title: target.title }) })
      setRemoving(null)
      if (editing && editing !== 'new' && editing.id === target.id) setEditing(null)
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setDeleting(false)
    }
  }

  const rollback = async (version: number) => {
    if (!editing || editing === 'new' || rollingVersion !== null) return
    setRollingVersion(version)
    try {
      const next = await botCapabilitiesApi.rollbackMemory(botId, editing.id, version)
      setEditing(next)
      setTitle(next.title)
      setBody(next.body)
      setPinned(next.pinned)
      setVersions(await botCapabilitiesApi.listMemoryVersions(botId, next.id).catch(() => []))
      toast({ type: 'success', message: t('已回滚到 v{n}', { n: version }) })
      await load()
    } catch (e) {
      toastError(e)
    } finally {
      setRollingVersion(null)
    }
  }

  return (
    <>
      {editing ? (
        <div className="bot-panel">
          <div className="bot-panel__toolbar">
            <Button size="small" variant="plain" onClick={guard.requestClose}>
              <Icon name="chevron-left" size={12} /> {t('记忆列表')}
            </Button>
            {editable ? (
              <div className="bot-panel__pin-toggle">
                <span>{t('置顶')}</span>
                <Switch aria-label={t('置顶')} checked={pinned} onChange={setPinned} />
              </div>
            ) : null}
          </div>
          <TextField
            aria-label={t('标题')}
            value={title}
            maxLength={KNOWLEDGE_TITLE_MAX}
            disabled={!editable}
            placeholder={t('记忆标题')}
            onChange={(e) => setTitle(e.target.value)}
          />
          <MarkdownEditor
            aria-label={t('内容')}
            maxLength={KNOWLEDGE_BODY_MAX}
            minHeight={240}
            value={body}
            disabled={!editable}
            placeholder={t('输入 Bot 需要长期记住的事实、偏好或规则（支持 Markdown）')}
            onChange={setBody}
          />
          {editing !== 'new' && versions && versions.length > 1 ? (
            <Disclosure title={t('历史版本（{n}）', { n: versions.length })}>
              <div className="bot-panel__versions">
                {versions.map((v) => (
                  <div key={v.version} className="bot-panel__version-row">
                    <span>
                      v{v.version} · {ago(v.at)}
                    </span>
                    {!v.current && editable ? (
                      <Button
                        size="small"
                        variant="plain"
                        loading={rollingVersion === v.version}
                        disabled={rollingVersion !== null}
                        onClick={() => void rollback(v.version)}
                      >
                        {t('回滚')}
                      </Button>
                    ) : (
                      <Tag tone="blue">{t('当前')}</Tag>
                    )}
                  </div>
                ))}
              </div>
            </Disclosure>
          ) : null}
          <div className="bot-panel__footer">
            {editing !== 'new' && editable ? (
              <Button
                variant="plain"
                className="bots-detail__delete"
                onClick={() => setRemoving({ ...editing, excerpt: '' })}
              >
                {t('删除')}
              </Button>
            ) : (
              <span />
            )}
            {editable ? (
              <Button
                variant="primary"
                disabled={!title.trim() || !dirty || saving}
                loading={saving}
                onClick={() => void save()}
              >
                {t('保存')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="bot-panel">
          <div className="bot-panel__toolbar">
            <SearchField
              aria-label={t('搜索记忆')}
              placeholder={t('搜索记忆')}
              value={query}
              onChange={(v) => {
                setQuery(v)
                void load(v)
              }}
            />
            {editable ? (
              <Button size="small" variant="primary" onClick={openNew}>
                {t('新建记忆')}
              </Button>
            ) : null}
          </div>

          {error ? (
            <Alert
              variant="error"
              title={t('加载失败')}
              description={error}
              retrying={loading}
              onRetry={() => void load()}
            />
          ) : loading && !data ? (
            <div className="bot-panel__center">
              <Spinner />
            </div>
          ) : !data?.entries.length ? (
            <div className="bot-panel__empty">{t('还没有记忆条目')}</div>
          ) : (
            <GroupBox>
              {data.entries.map((entry) => (
                <div key={entry.id} className="bot-cap-row">
                  <button
                    type="button"
                    className="bot-cap-row__main"
                    disabled={openingId === entry.id}
                    onClick={() => void openEntry(entry)}
                  >
                    <div className="bot-cap-row__head">
                      <span className="bot-cap-row__title">{entry.title}</span>
                      {entry.pinned ? <Tag tone="blue">{t('置顶')}</Tag> : null}
                    </div>
                    {entry.excerpt ? <span className="bot-cap-row__excerpt">{entry.excerpt}</span> : null}
                  </button>
                  {editable ? (
                    <div className="bot-cap-row__actions">
                      <Button
                        size="small"
                        variant="plain"
                        aria-label={entry.pinned ? t('取消置顶') : t('置顶')}
                        loading={pinningId === entry.id}
                        disabled={!!pinningId}
                        onClick={() => void togglePin(entry)}
                      >
                        {entry.pinned ? t('取消置顶') : t('置顶')}
                      </Button>
                      <Button
                        size="small"
                        variant="plain"
                        aria-label={t('删除')}
                        onClick={() => setRemoving(entry)}
                      >
                        {t('删除')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </GroupBox>
          )}
        </div>
      )}

      <AlertDialog
        open={!!removing}
        title={t('要删除「{title}」吗？', { title: removing?.title ?? '' })}
        message={t('删除后该条记忆将不再注入到 Bot 的后续会话。')}
        onClose={() => {
          if (!deleting) setRemoving(null)
        }}
        actions={[
          { label: t('取消'), disabled: deleting, onClick: () => setRemoving(null) },
          {
            label: t('删除'),
            variant: 'destructive',
            loading: deleting,
            disabled: deleting,
            onClick: () => void confirmDelete(),
          },
        ]}
      />
      {guard.dialog}
    </>
  )
}
