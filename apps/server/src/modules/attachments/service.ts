import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Attachment } from '@gonggong/protocol'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from '../../db/client.js'
import { attachments } from '../../db/schema.js'
import { fail } from '../../lib/errors.js'
import { isUuid } from '../../lib/ids.js'
import { FILE_OVERHEAD, openFileRange, sealStream } from '../../lib/seal.js'
import { effectiveParams } from '../groups/params.js'
import { redact } from '../runs/redact.js'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export type AttachmentRow = typeof attachments.$inferSelect
export type Upload = Omit<Attachment, 'messageId'>

export const dataDir = () => resolve(process.env.GONGGONG_DATA_DIR ?? '.gonggong-dev/data')

/** Seals `source` (a stream or buffer) to a new attachment file; deletes the file if writing or `verify` throws. */
export async function writeSealedAttachment(
  source: Readable | Buffer,
  verify?: () => void,
): Promise<{ id: string; storageKey: string; path: string; size: number }> {
  const id = randomUUID()
  const storageKey = `attachments/${id}`
  const path = join(dataDir(), storageKey)
  await mkdir(join(dataDir(), 'attachments'), { recursive: true })
  try {
    await pipeline(
      Buffer.isBuffer(source) ? Readable.from([source]) : source,
      sealStream(),
      createWriteStream(path),
    )
    verify?.()
    const size = Buffer.isBuffer(source) ? source.byteLength : (await stat(path)).size - FILE_OVERHEAD
    return { id, storageKey, path, size }
  } catch (e) {
    await unlink(path).catch(() => {})
    throw e
  }
}

/** A file lost from storage is a 404 the reader can understand, not a 500. */
export function openStored(a: AttachmentRow, range?: { start: number; end: number }) {
  return openFileRange(join(dataDir(), a.storageKey), range).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') fail('not_found', '文件已不存在')
    throw e
  })
}

/** Base name only: the daemon writes it under `.gonggong/attachments/<messageId>/`. Names are shown to the group, so
 * secrets in them are masked like run output. */
export function safeName(raw: string, r: (text: string) => string = redact) {
  const base = r(raw.split(/[/\\]/).pop() ?? '')
    .replace(/[\p{Cc}]/gu, '')
    .trim()
  return (base === '.' || base === '..' ? '' : base).slice(0, 200) || 'file'
}

function splitExt(name: string): [string, string] {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
}

/** Stateful per-message name deduplicator (`image.png`, `image-2.png`, …), case-insensitive. */
export function nameDeduper() {
  const used = new Set<string>()
  const next = new Map<string, number>()
  return (base: string): string => {
    const key = base.toLowerCase()
    if (!used.has(key)) {
      used.add(key)
      return base
    }
    const [stem, ext] = splitExt(base)
    let n = next.get(key) ?? 2
    for (;;) {
      const candidate = `${stem}-${n}${ext}`
      n++
      const candidateKey = candidate.toLowerCase()
      if (!used.has(candidateKey)) {
        next.set(key, n)
        used.add(candidateKey)
        return candidate
      }
    }
  }
}

export const uniqueNames = (names: string[]) => names.map(nameDeduper())

/** Browsers and agents often upload these untyped, and nosniff keeps an untyped file from playing or showing. */
const TYPE_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  pdf: 'application/pdf',
}

/** Content-Type to serve inline, or null → download. Nothing that a browser could run as a page is inline; a PDF
 * shows in the browser's own viewer, and the route's CSP sandbox keeps its scripts off our origin. */
export function inlineType(mime: string, name = '') {
  if (mime === 'application/pdf') return mime
  if (mime.startsWith('text/')) return mime === 'text/html' ? null : 'text/plain; charset=utf-8'
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return mime
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return mime
  if (mime !== 'application/octet-stream' && mime !== '') return null
  return TYPE_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? null
}

export const uploadDto = (r: AttachmentRow): Upload => ({
  id: r.id,
  name: r.name,
  size: r.size,
  mime: r.mime,
})

/** Binds the uploader's still-unbound uploads in this group to `messageId`, in the given order. */
export async function claimAttachments(
  tx: Tx,
  ids: string[],
  o: { uploaderId: string; groupId: string; messageId: string },
): Promise<Attachment[]> {
  if (!ids.length) return []
  const max = (await effectiveParams(tx, o.groupId)).attachmentsPerMessage
  if (ids.length > max) return fail('invalid', '每条消息最多 {max} 个附件', { max })
  if (new Set(ids).size !== ids.length || !ids.every(isUuid))
    return fail('invalid', '附件编号无效，请重新上传')
  const rows = await tx
    .update(attachments)
    .set({ messageId: o.messageId })
    .where(
      and(
        inArray(attachments.id, ids),
        eq(attachments.uploaderId, o.uploaderId),
        eq(attachments.groupId, o.groupId),
        isNull(attachments.messageId),
      ),
    )
    .returning()
  if (rows.length !== ids.length) return fail('invalid', '附件无效或已发送过')
  const byId = new Map(rows.map((r) => [r.id, r]))
  const ordered = ids.map((id) => byId.get(id) as AttachmentRow)
  const names = uniqueNames(ordered.map((r) => r.name))
  for (const [i, row] of ordered.entries()) {
    const name = names[i] as string
    if (name !== row.name) {
      await tx.update(attachments).set({ name }).where(eq(attachments.id, row.id))
      row.name = name
    }
  }
  return ordered.map((row) => ({ ...uploadDto(row), messageId: o.messageId }))
}
