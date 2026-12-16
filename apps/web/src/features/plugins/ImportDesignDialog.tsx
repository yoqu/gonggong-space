import { type DesignSystemDto, designMdTitle, type GroupDesignSystemDto } from '@gonggong/protocol'
import { type ChangeEvent, useState } from 'react'
import { useSession } from '../../app/session'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { Alert, AlertDialog, Button, Dialog, DropZone, TextField, toast, useDiscardGuard } from '../../ui'
import { frontMatterName } from '../artifacts/designMd'
import { openTeamOf } from '../teams/store'
import {
  createTeamDesignSystem,
  importDesignSystem,
  updateTeamDesignSystem,
  useTeamDesignSystems,
} from './store'

export type ImportedDesignSystem = GroupDesignSystemDto | DesignSystemDto

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const BARE_DOMAIN_RE = /^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|$)/i

/** Prepends `https://` when a non-empty reference URL lacks an explicit scheme. */
export function normalizeDesignUrl(raw: string): string | undefined {
  const u = raw.trim()
  if (!u) return undefined
  return SCHEME_RE.test(u) ? u : `https://${u}`
}

/** Normalizes bare domains like `example.com` on blur while leaving partial inputs intact. */
export function normalizeDesignUrlOnBlur(raw: string): string {
  const u = raw.trim()
  if (!u || SCHEME_RE.test(u) || !BARE_DOMAIN_RE.test(u)) return raw
  return `https://${u}`
}

/** Mirrors server designSystems.ts titleOf: explicit title (<=60), DESIGN.md name/heading, URL host, or repo segment. */
export function deriveDesignTitle({
  title,
  designMd,
  url,
  repo,
}: {
  title?: string
  designMd?: string
  url?: string
  repo?: string
}): string {
  const trimmed = title?.trim()
  if (trimmed) return trimmed.slice(0, 60)
  const md = designMd?.trim()
  if (md) {
    const name = (frontMatterName(md).trim() || designMdTitle(md)?.trim() || '').slice(0, 40)
    if (name) return name
  }
  const normalizedUrl = url ? normalizeDesignUrl(url) : undefined
  if (normalizedUrl) {
    try {
      const host = new URL(normalizedUrl).host
      if (host) return host
    } catch {
      // Ignore partial URLs while typing.
    }
  }
  const repoName = repo
    ?.trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .pop()
  return repoName || ''
}

/**
 * 导入我的设计 (Stitch's 「Start with your design」): a DESIGN.md pasted or uploaded, a reference site or a
 * repository. Saves to the team library by default (when `scope === 'team'` or no `groupId`), or to a group.
 */
export function ImportDesignDialog({
  groupId,
  scope,
  existingTeam,
  onClose,
  onImported,
}: {
  groupId?: string
  scope?: 'team' | 'group'
  existingTeam?: DesignSystemDto[]
  onClose: () => void
  onImported: (ds: ImportedDesignSystem, meta?: { overwritten?: boolean }) => void
}) {
  const targetScope: 'team' | 'group' = scope ?? (groupId ? 'group' : 'team')
  const { catalog } = useTeamDesignSystems()
  const user = useSession((s) => s.user)
  const teamRole = useSession((s) => openTeamOf(s.tenancy?.teams ?? [])?.role)
  const me = user?.id
  const isSysAdmin = user?.role === 'sysadmin'
  const isTeamAdmin = teamRole === 'owner' || teamRole === 'admin'

  const [title, setTitle] = useState('')
  const [designMd, setDesignMd] = useState('')
  const [url, setUrl] = useState('')
  const [repo, setRepo] = useState('')
  const [busyMode, setBusyMode] = useState<'create' | 'overwrite' | null>(null)
  const [confirmingOverwrite, setConfirmingOverwrite] = useState<DesignSystemDto | null>(null)
  const busy = busyMode !== null
  const filled = (v: string) => v.trim() || undefined
  const body = {
    ...(targetScope === 'team' && filled(title) ? { title: filled(title) } : {}),
    designMd: filled(designMd),
    url: normalizeDesignUrl(url),
    repo: filled(repo),
  }
  const empty = !body.designMd && !body.url && !body.repo
  const dirty = Boolean(title.trim() || designMd.trim() || url.trim() || repo.trim())
  const guard = useDiscardGuard(dirty && !busy, onClose)

  const derivedTitle = targetScope === 'team' ? deriveDesignTitle({ title, designMd, url, repo }).trim() : ''
  const teamList = targetScope === 'team' ? (existingTeam ?? catalog.team) : []
  const dup = derivedTitle
    ? teamList.find((d) => d.title.trim().toLowerCase() === derivedTitle.toLowerCase())
    : undefined
  const canOverwrite = Boolean(dup && me && (isSysAdmin || isTeamAdmin || dup.createdBy === me))

  const submit = async () => {
    if (empty || busy) return
    setBusyMode('create')
    try {
      const ds =
        targetScope === 'team'
          ? await createTeamDesignSystem(body)
          : await importDesignSystem(groupId as string, body)
      setBusyMode(null)
      onImported(ds)
    } catch (e) {
      toastError(e)
      setBusyMode(null)
    }
  }

  const overwrite = async (target: DesignSystemDto) => {
    if (empty || busy) return
    setBusyMode('overwrite')
    try {
      const updated = await updateTeamDesignSystem(target.id, {
        title: target.title,
        description: '',
        designMd: body.designMd ?? null,
        ...(body.designMd ? {} : { tokensCss: null }),
        url: body.url ?? null,
        repo: body.repo ?? null,
      })
      toast({ type: 'success', message: t('已覆盖团队设计系统「{name}」', { name: updated.title }) })
      setBusyMode(null)
      setConfirmingOverwrite(null)
      onImported(updated, { overwritten: true })
    } catch (e) {
      toastError(e)
      setBusyMode(null)
    }
  }

  return (
    <>
      <Dialog
        open
        width={640}
        title={t('导入我的设计')}
        message={
          targetScope === 'team'
            ? t('导入后保存到团队设计系统，团队成员都能复用。')
            : t('导入后保存到本群，之后的创作都能选用。')
        }
        onClose={busy ? () => {} : guard.requestClose}
        closeOnScrim={false}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: t('导入'),
            variant: 'primary',
            loading: busyMode === 'create',
            disabled: empty || busy || (Boolean(dup) && canOverwrite),
            onClick: () => void submit(),
          },
        ]}
      >
        <div className="plg-import">
          {targetScope === 'team' ? (
            <section className="plg-import__sec">
              <h4 className="plg-heading">{t('名称（可选）')}</h4>
              <TextField
                aria-label={t('设计系统名称')}
                placeholder={t('留空时自动从 DESIGN.md、网站或仓库名提取')}
                value={title}
                onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                  setTitle(e.target.value)
                }
              />
            </section>
          ) : null}
          {dup ? (
            <Alert
              variant="warning"
              description={
                canOverwrite
                  ? t('团队已有同名设计系统「{name}」，可直接覆盖或改名新建。', { name: dup.title })
                  : t('团队已有同名设计系统「{name}」，建议换个名称以免混淆。', { name: dup.title })
              }
            >
              {canOverwrite ? (
                <div className="ui-alert__retry">
                  <Button
                    size="small"
                    disabled={empty || busy}
                    loading={busyMode === 'overwrite'}
                    onClick={() => setConfirmingOverwrite(dup)}
                  >
                    {t('覆盖同名设计系统')}
                  </Button>
                </div>
              ) : null}
            </Alert>
          ) : null}
          <section className="plg-import__sec">
            <h4 className="plg-heading">{t('粘贴 DESIGN.md')}</h4>
            <TextField
              aria-label={t('粘贴 DESIGN.md')}
              multiline
              rows={6}
              placeholder={t('把 DESIGN.md 的内容粘贴到这里…')}
              value={designMd}
              onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                setDesignMd(e.target.value)
              }
            />
            <DropZone
              compact
              accept=".md,text/markdown,text/plain"
              aria-label={t('上传 DESIGN.md 文件')}
              title={t('拖入 DESIGN.md 文件')}
              onFiles={([f]) => f?.text().then(setDesignMd, toastError)}
            />
          </section>
          <section className="plg-import__sec">
            <h4 className="plg-heading">{t('参考网站')}</h4>
            <TextField
              aria-label={t('参考网站')}
              placeholder="https://example.com"
              value={url}
              onBlur={() => setUrl((v) => normalizeDesignUrlOnBlur(v))}
              onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setUrl(e.target.value)}
            />
          </section>
          <section className="plg-import__sec">
            <h4 className="plg-heading">{t('参考仓库')}</h4>
            <TextField
              aria-label={t('参考仓库')}
              placeholder={t('https://github.com/owner/repo 或工作区路径')}
              value={repo}
              onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setRepo(e.target.value)}
            />
            <div className="gs-note">{t('参考网站与仓库将在 Bot 创作时读取并提取风格')}</div>
          </section>
        </div>
      </Dialog>
      {confirmingOverwrite ? (
        <AlertDialog
          open
          title={t('要覆盖团队设计系统「{name}」吗？', { name: confirmingOverwrite.title })}
          message={t('原有设计文档、参考网站与仓库将被当前填写的内容替换。')}
          onClose={busy ? () => {} : () => setConfirmingOverwrite(null)}
          actions={[
            { label: t('取消'), disabled: busy, onClick: () => setConfirmingOverwrite(null) },
            {
              label: t('确认覆盖'),
              variant: 'destructive',
              loading: busyMode === 'overwrite',
              disabled: busy,
              onClick: () => void overwrite(confirmingOverwrite),
            },
          ]}
        />
      ) : null}
      {guard.dialog}
    </>
  )
}
