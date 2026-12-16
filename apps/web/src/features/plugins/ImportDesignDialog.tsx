import type { DesignSystemDto, GroupDesignSystemDto } from '@gonggong/protocol'
import { type ChangeEvent, useState } from 'react'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { Dialog, DropZone, TextField, useDiscardGuard } from '../../ui'
import { createTeamDesignSystem, importDesignSystem } from './store'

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

/**
 * 导入我的设计 (Stitch's 「Start with your design」): a DESIGN.md pasted or uploaded, a reference site or a
 * repository. Saves to the team library by default (when `scope === 'team'` or no `groupId`), or to a group.
 */
export function ImportDesignDialog({
  groupId,
  scope,
  onClose,
  onImported,
}: {
  groupId?: string
  scope?: 'team' | 'group'
  onClose: () => void
  onImported: (ds: ImportedDesignSystem) => void
}) {
  const targetScope: 'team' | 'group' = scope ?? (groupId ? 'group' : 'team')
  const [title, setTitle] = useState('')
  const [designMd, setDesignMd] = useState('')
  const [url, setUrl] = useState('')
  const [repo, setRepo] = useState('')
  const [busy, setBusy] = useState(false)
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

  const submit = async () => {
    setBusy(true)
    try {
      const ds =
        targetScope === 'team'
          ? await createTeamDesignSystem(body)
          : await importDesignSystem(groupId as string, body)
      onImported(ds)
    } catch (e) {
      toastError(e)
      setBusy(false)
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
            loading: busy,
            disabled: empty || busy,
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
      {guard.dialog}
    </>
  )
}
