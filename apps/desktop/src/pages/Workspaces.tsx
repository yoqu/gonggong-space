import {
  Alert,
  AlertDialog,
  Button,
  EmptyState,
  GroupBox,
  HelpButton,
  Icon,
  Skeleton,
  Table,
  type TableColumn,
  Tag,
  type TagTone,
  toast,
} from '@web/ui'
import { useState } from 'react'
import logo from '../assets/logo.svg'
import { t } from '../i18n'
import { type CacheRow, ipc, type WorkspaceChanges, type WorkspaceRow, type WorkspaceState } from '../ipc'
import { ContextBadge } from '../lib/ContextBadge'
import { revealLabel, tildify } from '../lib/labels'
import { fail, Section } from '../lib/ui'
import { useIpc } from '../lib/useIpc'
import { useDaemon } from '../store'
import type { PageProps } from '.'

const STATE_TONE: Record<WorkspaceState, TagTone> = {
  running: 'blue',
  idle: 'gray',
  removed: 'orange',
  unused: 'orange',
}

type Row = WorkspaceRow & { id: string }

const RESET_RELOAD_MS = 2000

/** A sync backup is `<groupId>/<MMDD-HHMMSS>-<botId>[-n]`: named after the group and Bot when a workspace row knows them. */
function backupLabel(name: string, rows: WorkspaceRow[]) {
  const m = /^([^/]+)\/(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(.+)$/.exec(name)
  if (!m) return name
  const [, groupId, mo, d, h, mi, s, rest] = m
  const group = rows.find((r) => r.groupId === groupId)?.group
  const bot = rows.find((r) => rest === r.botId || rest?.startsWith(`${r.botId}-`))?.bot
  return group && bot ? `${group} · ${bot} · ${mo}-${d} ${h}:${mi}:${s}` : name
}

/** `还有 3 处未提交的改动、2 个未推送的提交，删除后会丢失`, naming only what there is; null when nothing would be lost. */
function lossWarning(c: WorkspaceChanges | null) {
  if (c?.unknown) return t('无法确认是否有未保存的改动')
  const parts = [
    c?.uncommitted ? t('{n} 处未提交的改动', { n: c.uncommitted }) : null,
    c?.unpushed ? t('{n} 个未推送的提交', { n: c.unpushed }) : null,
  ].filter(Boolean)
  return parts.length ? t('还有 {list}，删除后会丢失', { list: parts.join(t('、')) }) : null
}

export function WorkspacesPage(_: PageProps) {
  const os = useDaemon((s) => s.info?.machine.os)
  const { data, error, loading, reload: load } = useIpc(ipc.workspaces)
  // Kept after closing so the alert keeps its text while it animates out.
  const [doomed, setDoomed] = useState<WorkspaceRow | null>(null)
  // What the confirmation shows; the delete is refused when there is more to lose by then.
  const [seen, setSeen] = useState<WorkspaceChanges | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [checkingPath, setCheckingPath] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [resettingKey, setResettingKey] = useState<string | null>(null)
  const [gcCachePath, setGcCachePath] = useState<string | null>(null)
  const [checkingCachePath, setCheckingCachePath] = useState<string | null>(null)
  const [doomedCache, setDoomedCache] = useState<CacheRow | null>(null)
  const [confirmingCache, setConfirmingCache] = useState(false)
  const [deletingCache, setDeletingCache] = useState(false)
  const [deleteCacheError, setDeleteCacheError] = useState('')

  const resetCd = async (w: WorkspaceRow) => {
    const key = `${w.groupId}:${w.botId}`
    if (resettingKey === key) return
    setResettingKey(key)
    try {
      await ipc.resetCd(w.groupId, w.botId)
      toast({ type: 'success', message: t('已请求 {bot} 改回托管工作区，结果见群消息', { bot: w.bot }) })
      // The binding flips once this machine answers the server's workspace.cd.
      setTimeout(() => void load(), RESET_RELOAD_MS)
    } catch (e) {
      fail(e)
    } finally {
      setResettingKey((cur) => (cur === key ? null : cur))
    }
  }

  // Counted afresh: work may have landed on any branch since the list loaded.
  const requestDelete = async (w: WorkspaceRow) => {
    if (checkingPath) return
    setCheckingPath(w.path)
    try {
      const changes = await ipc.workspaceChanges(w.path)
      setDoomed(w)
      setSeen(changes)
      setDeleteError('')
      setConfirming(true)
    } catch (e) {
      fail(e)
    } finally {
      setCheckingPath(null)
    }
  }

  const loss = lossWarning(seen)

  const closeConfirm = () => {
    if (!deleting) {
      setConfirming(false)
      setDeleteError('')
    }
  }

  const remove = async (w: WorkspaceRow, shown: WorkspaceChanges) => {
    if (deleting) return
    setDeleting(true)
    setDeleteError('')
    try {
      await ipc.deleteWorkspace(w.groupId, w.botId, w.path, shown)
      toast({ type: 'success', message: t('已删除 {path}', { path: tildify(w.path) }) })
      await load()
      setConfirming(false)
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e))
      // Work may have landed while it was open: show the fresh count before another try.
      await ipc.workspaceChanges(w.path).then(setSeen, () => {})
    } finally {
      setDeleting(false)
    }
  }

  const gcCache = async (c: CacheRow) => {
    if (gcCachePath) return
    setGcCachePath(c.path)
    try {
      await ipc.gcRepoCache(c.path)
      toast({ type: 'success', message: t('已压缩缓存 {name}', { name: c.name }) })
      await load()
    } catch (e) {
      fail(e)
    } finally {
      setGcCachePath(null)
    }
  }

  const requestDeleteCache = async (c: CacheRow) => {
    if (checkingCachePath) return
    setCheckingCachePath(c.path)
    try {
      const fresh = await ipc.inspectRepoCache(c.path)
      setDoomedCache(fresh)
      setDeleteCacheError('')
      setConfirmingCache(true)
    } catch (e) {
      fail(e)
    } finally {
      setCheckingCachePath(null)
    }
  }

  const closeConfirmCache = () => {
    if (!deletingCache) {
      setConfirmingCache(false)
      setDeleteCacheError('')
    }
  }

  const removeCache = async (c: CacheRow) => {
    if (deletingCache) return
    setDeletingCache(true)
    setDeleteCacheError('')
    try {
      await ipc.deleteRepoCache(c.path, c.unpushedBranches, c.hasStashes)
      toast({ type: 'success', message: t('已清理缓存 {name}', { name: c.name }) })
      await load()
      setConfirmingCache(false)
    } catch (e) {
      setDeleteCacheError(e instanceof Error ? e.message : String(e))
      await ipc.inspectRepoCache(c.path).then(setDoomedCache, () => {})
    } finally {
      setDeletingCache(false)
    }
  }

  if (!data) {
    if (error)
      return <Alert variant="error" description={error} retrying={loading} onRetry={() => void load()} />
    return <Skeleton count={4} />
  }

  const columns: TableColumn<Row>[] = [
    { key: 'group', title: t('群'), width: '1.2fr' },
    { key: 'bot', title: 'Bot', width: '1fr', secondary: true },
    {
      key: 'kindLabel',
      title: t('类型'),
      width: 156,
      render: (w) => (
        <span className="dk-inline">
          <span>{w.kindLabel}</span>
          {w.backing === 'worktree' ? (
            <Tag tone="blue">{t('工作树')}</Tag>
          ) : (w.kind === 'managed' || w.kind === 'isolated') && w.backing === 'clone' ? (
            <Tag tone="gray">{t('独立克隆')}</Tag>
          ) : null}
        </span>
      ),
    },
    {
      key: 'path',
      title: t('路径'),
      width: '2fr',
      mono: true,
      secondary: true,
      render: (w) => tildify(w.path),
    },
    {
      key: 'state',
      title: t('状态'),
      width: 128,
      render: (w) => <Tag tone={STATE_TONE[w.state]}>{w.stateLabel}</Tag>,
    },
    {
      key: 'context',
      title: t('上下文'),
      width: 72,
      render: (w) => (w.context ? <ContextBadge bot={w.bot} context={w.context} /> : null),
    },
    {
      key: 'action',
      title: '',
      width: 168,
      align: 'right',
      render: (w) =>
        w.kind === 'cd' ? (
          <span className="dk-inline">
            <Button size="small" onClick={() => ipc.reveal(w.path).catch(fail)}>
              {t('打开')}
            </Button>
            <Button
              size="small"
              loading={resettingKey === `${w.groupId}:${w.botId}`}
              onClick={() => void resetCd(w)}
            >
              {t('改回托管')}
            </Button>
          </span>
        ) : w.deletable ? (
          <span className="dk-inline">
            <Button size="small" onClick={() => ipc.reveal(w.path).catch(fail)}>
              {t('打开')}
            </Button>
            <Button size="small" loading={checkingPath === w.path} onClick={() => void requestDelete(w)}>
              {t('删除…')}
            </Button>
          </span>
        ) : (
          <Button size="small" onClick={() => ipc.reveal(w.path).catch(fail)}>
            {t('打开')}
          </Button>
        ),
    },
  ]

  return (
    <>
      {error ? (
        <Alert variant="error" description={error} retrying={loading} onRetry={() => void load()} />
      ) : null}
      {data.offline ? (
        <Alert
          variant="warning"
          title={t('无法连接服务器')}
          description={t('暂时连不上服务器，以下仅列出本机目录，群和 Bot 名称恢复连接后显示。')}
        />
      ) : null}
      <Table<Row>
        aria-label={t('工作区')}
        multiple={false}
        columns={columns}
        rows={data.rows.map((w) => ({ ...w, id: w.path }))}
        onOpen={(w) => ipc.reveal(w.path).catch(fail)}
        emptyText={<EmptyState compact icon="folder" title={t('本机还没有工作区')} />}
      />
      {data.caches.length > 0 ? (
        <Section title={t('共享仓库缓存')}>
          <GroupBox>
            {data.caches.map((c) => (
              <div key={c.path} className="dk-row">
                <Icon name="git-branch" size={16} color="var(--system-blue)" />
                <div className="dk-row__main">
                  <span className="dk-ellipsis">
                    {c.name} · {c.size} · {t('{n} 个工作区', { n: c.linkedCount })}
                  </span>
                  <span className="dk-mono dk-sub dk-ellipsis" title={c.path}>
                    {tildify(c.path)}
                  </span>
                </div>
                <span className="dk-inline">
                  <Button size="small" loading={gcCachePath === c.path} onClick={() => void gcCache(c)}>
                    {t('压缩')}
                  </Button>
                  <Button
                    size="small"
                    disabled={c.linkedCount > 0}
                    loading={checkingCachePath === c.path}
                    onClick={() => void requestDeleteCache(c)}
                  >
                    {t('清理…')}
                  </Button>
                </span>
              </div>
            ))}
          </GroupBox>
        </Section>
      ) : null}
      <Section
        title={t('本机备份 · 不上传')}
        aside={<HelpButton help={t('被覆盖的本地修改、中断的半成品保存在这里，不上传服务器。')} />}
      >
        <GroupBox>
          {data.backups.length === 0 ? <EmptyState compact icon="archive" title={t('暂无本机备份')} /> : null}
          {data.backups.map((b) => (
            <div key={b.path} className="dk-row">
              <Icon name="archive" size={16} color="var(--system-brown)" />
              <div className="dk-row__main">
                <span className="dk-ellipsis">
                  {backupLabel(b.name, data.rows)} · {b.size}
                </span>
                <span className="dk-mono dk-sub dk-ellipsis" title={b.path}>
                  {tildify(b.path)}
                </span>
              </div>
              <Button onClick={() => ipc.reveal(b.path).catch(fail)}>{revealLabel(os)}</Button>
            </div>
          ))}
        </GroupBox>
      </Section>
      <AlertDialog
        open={confirming}
        onClose={closeConfirm}
        icon={<img src={logo} alt="" width={48} height={48} />}
        title={
          doomed
            ? t('要从本机删除「{group} × {bot}」的工作区吗？', { group: doomed.group, bot: doomed.bot })
            : ''
        }
        message={
          doomed
            ? t('将删除 {path}（{state}），此操作不可撤销。只影响本机目录，群里的消息与记录不受影响。', {
                path: tildify(doomed.path),
                state: doomed.stateLabel,
              })
            : null
        }
        actions={[
          { label: t('取消'), disabled: deleting, onClick: closeConfirm },
          {
            label: t('删除'),
            variant: 'destructive',
            disabled: deleting,
            loading: deleting,
            onClick: () => doomed && seen && void remove(doomed, seen),
          },
        ]}
        detail={
          loss || deleteError ? (
            <>
              {loss ? <Alert variant="warning" title={loss} /> : null}
              {deleteError ? <Alert variant="error" description={deleteError} /> : null}
            </>
          ) : null
        }
      />
      <AlertDialog
        open={confirmingCache}
        onClose={closeConfirmCache}
        icon={<img src={logo} alt="" width={48} height={48} />}
        title={doomedCache ? t('要清理共享仓库缓存「{name}」吗？', { name: doomedCache.name }) : ''}
        message={
          doomedCache
            ? t('将删除 {path}（{size}），此操作不可撤销。', {
                path: tildify(doomedCache.path),
                size: doomedCache.size,
              })
            : null
        }
        actions={[
          { label: t('取消'), disabled: deletingCache, onClick: closeConfirmCache },
          {
            label: t('清理'),
            variant: 'destructive',
            disabled: deletingCache || (doomedCache?.linkedCount ?? 0) > 0,
            loading: deletingCache,
            onClick: () => doomedCache && void removeCache(doomedCache),
          },
        ]}
        detail={
          doomedCache?.unpushedBranches.length || doomedCache?.hasStashes || deleteCacheError ? (
            <>
              {doomedCache?.unpushedBranches.length ? (
                <Alert
                  variant="warning"
                  title={t('以下本地分支仍有未推送提交：{branches}', {
                    branches: doomedCache.unpushedBranches.join(t('、')),
                  })}
                />
              ) : null}
              {doomedCache?.hasStashes ? (
                <Alert variant="warning" title={t('缓存中仍有未清理的暂存记录')} />
              ) : null}
              {deleteCacheError ? <Alert variant="error" description={deleteCacheError} /> : null}
            </>
          ) : null
        }
      />
    </>
  )
}
