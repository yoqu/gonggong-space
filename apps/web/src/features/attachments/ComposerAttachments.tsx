import { FILE_TEXT_MAX_BYTES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '@gonggong/protocol'
import {
  type ChangeEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { Button, Dialog, FileIcon, Icon, Lightbox, Presence, toast, useLeaving } from '../../ui'
import { mentionInChat } from '../chat/mention'
import { FileViewer, viewKind } from '../files/FileViewer'
import { fmtSize, type Upload, uploadFile } from './api'
import { type QuoteDraft, useQuote } from './quote'
import './attachments.css'
import { t } from '../../i18n'

export interface UploadItem {
  key: number
  file: File
  name: string
  size: number
  image: boolean
  /** Object URL of a local image, so it previews before (and without waiting for) the upload. */
  thumb?: string
  progress: number
  upload?: Upload
  /** The upload failed: the chip stays to retry with the same file. */
  failed?: boolean
  /** Queued locally before a task/group exists; skips progress UI until `uploadAll` starts. */
  staged?: boolean
  abort: () => void
}

let seq = 0

const release = (i: UploadItem) => i.thumb && URL.revokeObjectURL(i.thumb)

function collectPendingFiles(
  existingCount: number,
  files: File[],
  build: (key: number, file: File, image: boolean, thumb: string | undefined) => UploadItem,
) {
  let room = MAX_ATTACHMENTS - existingCount
  const added: UploadItem[] = []
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      toast({ type: 'error', message: t('{name} 超过 50 MB，未添加', { name: file.name }) })
      continue
    }
    if (room-- <= 0) {
      toast({ type: 'warning', message: t('每条消息最多 {n} 个附件', { n: MAX_ATTACHMENTS }) })
      break
    }
    const key = ++seq
    const image = file.type.startsWith('image/')
    const thumb = image && file.type !== 'image/svg+xml' ? URL.createObjectURL(file) : undefined
    added.push(build(key, file, image, thumb))
  }
  return added
}

/** Files picked in the composer, uploaded right away (spec §8.7: ≤ 50 MB each, ≤ 10 per message). */
export function useUploads(groupId: string) {
  const [items, setItems] = useState<UploadItem[]>([])
  const live = useRef(items)
  live.current = items
  const patch = (key: number, p: Partial<UploadItem>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)))
  const drop = (key: number) => {
    const gone = live.current.find((i) => i.key === key)
    if (gone) release(gone)
    live.current = live.current.filter((i) => i.key !== key)
    setItems((list) => list.filter((i) => i.key !== key))
  }

  const start = (key: number, file: File) => {
    const { done, abort } = uploadFile(groupId, file, (progress) => patch(key, { progress }))
    done.then(
      (upload) => patch(key, { upload, progress: 100 }),
      (e: Error) => {
        if (e.name === 'AbortError') return drop(key)
        patch(key, { failed: true })
        toastError(e, file.name)
      },
    )
    return abort
  }

  const retry = (key: number) => {
    const item = live.current.find((i) => i.key === key)
    if (item) patch(key, { failed: false, progress: 0, abort: start(key, item.file) })
  }

  const add = (files: File[]) => {
    const added = collectPendingFiles(live.current.length, files, (key, file, image, thumb) => ({
      key,
      file,
      name: file.name,
      size: file.size,
      image,
      thumb,
      progress: 0,
      abort: start(key, file),
    }))
    live.current = [...live.current, ...added]
    setItems(live.current)
  }

  /**
   * A removed chip lingers a moment where it was, shrinking away (`.ui-pop-out`); the upload itself goes at once, so
   * a send right after never carries it. Its preview URL is released once the chip is gone.
   */
  const [ghosts, setGhosts] = useState<{ item: UploadItem; at: number }[]>([])
  const ghostsRef = useRef(ghosts)
  ghostsRef.current = ghosts
  const { leave } = useLeaving()
  const remove = (key: number) => {
    const at = live.current.findIndex((i) => i.key === key)
    const item = live.current[at]
    if (!item) return
    item.abort()
    live.current = live.current.filter((i) => i !== item)
    setItems(live.current)
    setGhosts((g) => [...g, { item, at }])
    leave(`att-${key}`, () => {
      if (!ghostsRef.current.some((g) => g.item === item)) return
      release(item)
      setGhosts((g) => g.filter((x) => x.item !== item))
    })
  }
  const shown: (UploadItem & { leaving?: true })[] = [...items]
  for (const { item, at } of ghosts) shown.splice(Math.min(at, shown.length), 0, { ...item, leaving: true })

  /** Puts back the files of an unsent message; their uploads are still unbound, so nothing is re-sent. */
  const restore = (list: UploadItem[]) => {
    const room = Math.max(0, MAX_ATTACHMENTS - live.current.length)
    const back = list
      .slice(0, room)
      .map((i) => ({ ...i, key: ++seq, thumb: i.thumb && URL.createObjectURL(i.file) }))
    const left = list.slice(room).map((i) => i.name)
    if (left.length)
      toast({
        type: 'warning',
        message: t('每条消息最多 {n} 个附件，{names} 没有放回', {
          n: MAX_ATTACHMENTS,
          names: left.join(t('、')),
        }),
      })
    live.current = [...live.current, ...back]
    setItems(live.current)
  }

  // Sent or reset: chips still on their way out go too, at once.
  const clear = useCallback(() => {
    live.current.forEach(release)
    live.current = []
    setItems([])
    for (const g of ghostsRef.current) release(g.item)
    ghostsRef.current = []
    setGhosts([])
  }, [])
  // Abandoned uploads stay unbound on the server; stop the transfers when leaving the group.
  useEffect(
    () => () => {
      live.current.forEach((i) => {
        release(i)
        if (!i.upload) i.abort()
      })
      for (const g of ghostsRef.current) release(g.item)
    },
    [],
  )

  return {
    items,
    /** The chips to draw: the items, plus removed ones still on their way out. */
    shown,
    add,
    remove,
    retry,
    restore,
    clear,
    ids: items.flatMap((i) => (i.upload ? [i.upload.id] : [])),
    uploading: items.some((i) => !i.upload),
    failed: items.some((i) => i.failed),
  }
}

/**
 * Scope-isolated local file staging before a conversation exists (e.g. `/personal`),
 * matching `Uploads` for `FilePickers` and `AttachmentChips` and uploading when submitted.
 */
export function useStagedFiles(scopeKey: string) {
  const [itemsByScope, setItemsByScope] = useState<Record<string, UploadItem[]>>({})
  const [ghostsByScope, setGhostsByScope] = useState<Record<string, { item: UploadItem; at: number }[]>>({})
  const itemsRef = useRef(itemsByScope)
  itemsRef.current = itemsByScope
  const ghostsRef = useRef(ghostsByScope)
  ghostsRef.current = ghostsByScope
  const { leave } = useLeaving()

  const patchItem = (scope: string, key: number, patch: Partial<UploadItem>) => {
    const list = itemsRef.current[scope]
    if (!list) return
    const nextList = list.map((item) => (item.key === key ? { ...item, ...patch } : item))
    itemsRef.current = { ...itemsRef.current, [scope]: nextList }
    setItemsByScope(itemsRef.current)
  }

  const patchKeys = (scope: string, keys: Set<number>, build: (item: UploadItem) => Partial<UploadItem>) => {
    const list = itemsRef.current[scope]
    if (!list) return
    const nextList = list.map((item) => (keys.has(item.key) ? { ...item, ...build(item) } : item))
    itemsRef.current = { ...itemsRef.current, [scope]: nextList }
    setItemsByScope(itemsRef.current)
  }

  const add = (files: File[]) => {
    const current = itemsRef.current[scopeKey] ?? []
    const added = collectPendingFiles(current.length, files, (key, file, image, thumb) => ({
      key,
      file,
      name: file.name,
      size: file.size,
      image,
      thumb,
      progress: 0,
      staged: true,
      abort: () => {},
    }))
    if (!added.length) return
    itemsRef.current = { ...itemsRef.current, [scopeKey]: [...current, ...added] }
    setItemsByScope(itemsRef.current)
  }

  const remove = (key: number) => {
    const current = itemsRef.current[scopeKey] ?? []
    const at = current.findIndex((item) => item.key === key)
    const item = current[at]
    if (!item) return
    item.abort()
    itemsRef.current = {
      ...itemsRef.current,
      [scopeKey]: current.filter((x) => x !== item),
    }
    setItemsByScope(itemsRef.current)
    const curGhosts = ghostsRef.current[scopeKey] ?? []
    ghostsRef.current = { ...ghostsRef.current, [scopeKey]: [...curGhosts, { item, at }] }
    setGhostsByScope(ghostsRef.current)
    leave(`staged-${scopeKey}-${key}`, () => {
      const list = ghostsRef.current[scopeKey] ?? []
      if (!list.some((g) => g.item === item)) return
      release(item)
      const next = list.filter((g) => g.item !== item)
      if (next.length) ghostsRef.current = { ...ghostsRef.current, [scopeKey]: next }
      else {
        const rest = { ...ghostsRef.current }
        delete rest[scopeKey]
        ghostsRef.current = rest
      }
      setGhostsByScope(ghostsRef.current)
    })
  }

  const clear = useCallback(() => {
    const list = itemsRef.current[scopeKey] ?? []
    for (const item of list) {
      release(item)
      if (!item.upload) item.abort()
    }
    if (scopeKey in itemsRef.current) {
      const rest = { ...itemsRef.current }
      delete rest[scopeKey]
      itemsRef.current = rest
      setItemsByScope(rest)
    }
    const ghosts = ghostsRef.current[scopeKey] ?? []
    for (const g of ghosts) release(g.item)
    if (scopeKey in ghostsRef.current) {
      const rest = { ...ghostsRef.current }
      delete rest[scopeKey]
      ghostsRef.current = rest
      setGhostsByScope(rest)
    }
  }, [scopeKey])

  const uploadAll = async (groupId: string): Promise<Upload[]> => {
    const current = itemsRef.current[scopeKey] ?? []
    if (!current.length) return []
    const keys = new Set(current.map((item) => item.key))
    patchKeys(scopeKey, keys, () => ({ staged: false, failed: false, progress: 0 }))
    const active: { abort: () => void }[] = []
    try {
      return await Promise.all(
        current.map((item) => {
          const transfer = uploadFile(groupId, item.file, (progress) =>
            patchItem(scopeKey, item.key, { progress }),
          )
          active.push(transfer)
          patchItem(scopeKey, item.key, { abort: transfer.abort })
          return transfer.done.then((upload) => {
            patchItem(scopeKey, item.key, { upload, progress: 100 })
            return upload
          })
        }),
      )
    } catch (err) {
      for (const transfer of active) transfer.abort()
      patchKeys(scopeKey, keys, () => ({ staged: true, upload: undefined, progress: 0, abort: () => {} }))
      throw err
    }
  }

  useEffect(
    () => () => {
      for (const list of Object.values(itemsRef.current)) {
        for (const item of list) {
          release(item)
          if (!item.upload) item.abort()
        }
      }
      for (const list of Object.values(ghostsRef.current)) {
        for (const g of list) release(g.item)
      }
    },
    [],
  )

  const items = itemsByScope[scopeKey] ?? []
  const ghosts = ghostsByScope[scopeKey] ?? []
  const shown: (UploadItem & { leaving?: true })[] = [...items]
  for (const { item, at } of ghosts) shown.splice(Math.min(at, shown.length), 0, { ...item, leaving: true })

  return {
    items,
    shown,
    add,
    remove,
    retry: () => {},
    restore: () => {},
    clear,
    uploadAll,
    ids: items.flatMap((i) => (i.upload ? [i.upload.id] : [])),
    uploading: items.some((i) => !i.staged && !i.upload),
    failed: items.some((i) => i.failed),
  }
}

export type Uploads = ReturnType<typeof useUploads>

/** Hidden pickers; the composer's 图片 / 附件 buttons click them. The image picker comes first. */
export function FilePickers({
  uploads,
  imageRef,
  fileRef,
}: {
  uploads: Uploads
  imageRef: RefObject<HTMLInputElement | null>
  fileRef: RefObject<HTMLInputElement | null>
}) {
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    uploads.add([...(e.target.files ?? [])])
    e.target.value = ''
  }
  return (
    <>
      <input ref={imageRef} type="file" accept="image/*" multiple hidden onChange={onPick} />
      <input ref={fileRef} type="file" multiple hidden onChange={onPick} />
    </>
  )
}

export function QuoteChip({ quote }: { quote: QuoteDraft }) {
  const clear = useQuote((s) => s.clear)
  const { bot } = quote
  return (
    <div className="quote-chip">
      <Icon name="quote" size={14} className="quote-chip__icon" />
      <span className="quote-chip__who">{t('引用 {who}', { who: quote.who })}</span>
      <span className="quote-chip__text">{quote.text}</span>
      {bot ? (
        <>
          <span className="quote-chip__note">{t('已自动 @ Bot，删掉 @ 就只引用、不触发')}</span>
          <Button
            variant="plain"
            size="small"
            onClick={() => mentionInChat(quote.groupId, bot, quote.threadRootId)}
          >
            {t('@ {name}', { name: bot })}
          </Button>
        </>
      ) : (
        <span className="quote-chip__note">{t('引用内容一起发送')}</span>
      )}
      <Button
        variant="plain"
        size="small"
        icon="xmark"
        aria-label={t('关闭引用')}
        title={t('关闭引用')}
        onClick={clear}
      />
    </div>
  )
}

/** A picked file in the shared viewer before it is sent, read from the local copy rather than the upload. */
function LocalPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  const read = useCallback(async () => {
    if (file.size > FILE_TEXT_MAX_BYTES) return { text: null, binary: false, size: file.size }
    const text = await file.text()
    const binary = text.includes('\0')
    return { text: binary ? null : text, binary, size: file.size }
  }, [file])
  return url ? (
    <div className="att-preview">
      <FileViewer local name={file.name} path={file.name} url={url} kind={viewKind(file.name)} read={read} />
    </div>
  ) : null
}

const DoneCheck = () => (
  <svg className="att-chip__check" viewBox="0 0 18 18" aria-hidden="true">
    <path d="M4.5 9.4l3 3 6-6.8" pathLength={1} />
  </svg>
)

/** Chips whose upload finished while shown: their icon turns into a check for a moment (once). */
function useJustUploaded(items: UploadItem[]) {
  const pending = useRef(new Set<number>())
  const [done, setDone] = useState<ReadonlySet<number>>(() => new Set())
  useLayoutEffect(() => {
    const now = items.filter((i) => i.upload && !i.staged && pending.current.has(i.key)).map((i) => i.key)
    pending.current = new Set(items.filter((i) => !i.upload && !i.staged).map((i) => i.key))
    if (now.length) setDone((d) => new Set([...d, ...now]))
  }, [items])
  const settle = (key: number) =>
    setDone((d) => {
      const next = new Set(d)
      next.delete(key)
      return next
    })
  return [done, settle] as const
}

export function AttachmentChips({ uploads }: { uploads: Uploads }) {
  const [viewKey, setViewKey] = useState<number | null>(null)
  const thumbs = useRef(new Map<number, HTMLElement>())
  const [justDone, settle] = useJustUploaded(uploads.items)
  if (!uploads.shown.length) return null
  const viewing = uploads.items.find((i) => i.key === viewKey)
  const viewable = uploads.items.filter((i) => i.thumb)
  return (
    <div className="att-chips">
      {uploads.shown.map((i) => (
        <span
          key={i.key}
          className={cx('att-chip', i.thumb && 'att-chip--image', i.leaving && 'ui-pop-out')}
          data-done={justDone.has(i.key) || undefined}
          aria-hidden={i.leaving}
          inert={i.leaving}
        >
          {i.thumb ? (
            <button
              ref={(el) => {
                if (el) thumbs.current.set(i.key, el)
                else thumbs.current.delete(i.key)
              }}
              type="button"
              className="att-chip__thumb"
              aria-label={t('预览 {name}', { name: i.name })}
              title={t('点击放大')}
              onClick={() => setViewKey(i.key)}
            >
              <span
                className="att-chip__lead"
                onAnimationEnd={(e) => e.target === e.currentTarget && settle(i.key)}
              >
                <img src={i.thumb} alt={i.name} />
                {justDone.has(i.key) ? <DoneCheck /> : null}
              </span>
            </button>
          ) : viewKind(i.name) === 'binary' ? (
            <>
              <span
                className="att-chip__lead"
                onAnimationEnd={(e) => e.target === e.currentTarget && settle(i.key)}
              >
                <FileIcon name={i.name} size={18} />
                {justDone.has(i.key) ? <DoneCheck /> : null}
              </span>
              <span className="att-chip__name">{i.name}</span>
            </>
          ) : (
            // Icon and name are one target: a thumbnail-sized icon alone would be too small to tap.
            <button
              type="button"
              className="att-chip__open"
              aria-label={t('预览 {name}', { name: i.name })}
              title={t('点击预览')}
              onClick={() => setViewKey(i.key)}
            >
              <span
                className="att-chip__lead"
                onAnimationEnd={(e) => e.target === e.currentTarget && settle(i.key)}
              >
                <FileIcon name={i.name} size={18} />
                {justDone.has(i.key) ? <DoneCheck /> : null}
              </span>
              <span className="att-chip__name">{i.name}</span>
            </button>
          )}
          {i.thumb ? <span className="att-chip__name">{i.name}</span> : null}
          <span className="att-chip__size">{fmtSize(i.size)}</span>
          {i.failed ? (
            <button type="button" className="att-chip__retry" onClick={() => uploads.retry(i.key)}>
              {t('上传失败 · 重试')}
            </button>
          ) : i.upload || i.staged ? null : (
            <>
              <span className="att-chip__progress">{i.progress}%</span>
              <span className="att-chip__bar" aria-hidden="true" style={{ scale: `${i.progress / 100} 1` }} />
            </>
          )}
          <button
            type="button"
            className="att-chip__rm"
            aria-label={t('移除 {name}', { name: i.name })}
            onClick={() => uploads.remove(i.key)}
          >
            <Icon name="xmark" size={10} weight={2.2} />
          </button>
        </span>
      ))}
      {viewing?.thumb ? (
        <Lightbox
          items={viewable.map((i) => ({ src: i.thumb as string, alt: i.name }))}
          index={viewable.indexOf(viewing)}
          onIndexChange={(n) => setViewKey(viewable[n]?.key ?? null)}
          origin={(n) => thumbs.current.get(viewable[n]?.key ?? -1)}
          onClose={() => setViewKey(null)}
        />
      ) : null}
      <Presence>
        {viewing && !viewing.thumb ? (
          <Dialog open width={920} title={t('发送前预览')} onClose={() => setViewKey(null)}>
            <LocalPreview file={viewing.file} />
          </Dialog>
        ) : null}
      </Presence>
      {uploads.failed ? (
        <span className="att-chips__note att-chips__note--failed" role="status">
          {t('有附件上传失败，请重试或移除')}
        </span>
      ) : null}
      <span
        className="att-chips__note"
        title={t('{n} / {max} · 写入工作区 .gonggong/attachments/，不进 git', {
          n: uploads.items.length,
          max: MAX_ATTACHMENTS,
        })}
      >
        {t('{n} / {max} · Bot 能读到这些文件', { n: uploads.items.length, max: MAX_ATTACHMENTS })}
      </span>
    </div>
  )
}
