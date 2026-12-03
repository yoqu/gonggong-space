import { ListingIcon as IconValue, type MyListingDto, type UpdateListingReq } from '@gonggong/protocol'
import { useRef, useState } from 'react'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { Alert, Button, Dialog, TextField, toast } from '../../ui'
import { ListingIcon } from './meta'

const ICON_TYPES = 'image/svg+xml,image/png,image/webp,image/jpeg'

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })

/** The listing's own display name and icon: shown in the market at once, no new version. */
export function ListingLookDialog({
  listing,
  onClose,
  onDone,
}: {
  listing: MyListingDto
  onClose: () => void
  onDone: () => void
}) {
  const ownIcon = listing.icon?.startsWith('data:') ? listing.icon : null
  const [title, setTitle] = useState(listing.title === listing.name ? '' : listing.title)
  const [icon, setIcon] = useState<string | null>(ownIcon)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const close = () => {
    if (!busy) onClose()
  }
  const pick = async (f: File | undefined) => {
    if (!f) return
    const url = await readDataUrl(f)
    if (!IconValue.safeParse(url).success) return setError(t('图标请用 SVG、PNG、WebP 或 JPEG，不超过 32 KB'))
    setError('')
    setIcon(url)
  }
  const save = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    const body: UpdateListingReq = { title: title.trim() || null, icon }
    try {
      await api.patch(`/market/${listing.id}`, body)
      toast({ type: 'success', message: t('已更新名称和图标') })
      onDone()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      title={t('名称和图标')}
      width={440}
      closeOnScrim={false}
      onClose={close}
      actions={[
        { label: t('取消'), disabled: busy, onClick: close },
        { label: t('保存'), variant: 'primary', disabled: busy, loading: busy, onClick: () => void save() },
      ]}
    >
      {error ? <Alert variant="error" title={error} /> : null}
      <TextField
        label={t('显示名')}
        placeholder={listing.name}
        maxLength={40}
        disabled={busy}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="mkt-look__icon">
        <ListingIcon
          type={listing.type}
          size={48}
          listing={{ ...listing, icon: icon ?? (ownIcon ? null : listing.icon) }}
        />
        <Button size="small" disabled={busy} onClick={() => file.current?.click()}>
          {icon ? t('换图标') : t('上传图标')}
        </Button>
        {icon ? (
          <Button size="small" variant="plain" disabled={busy} onClick={() => setIcon(null)}>
            {t('用默认图标')}
          </Button>
        ) : null}
        <input
          ref={file}
          type="file"
          accept={ICON_TYPES}
          hidden
          aria-label={t('上传图标')}
          onChange={(e) => {
            void pick(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>
    </Dialog>
  )
}
