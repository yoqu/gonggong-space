import {
  type AnnotationDto,
  ARTIFACT_REF_TYPES,
  ARTIFACT_UPLOAD_MAX_BYTES,
  ARTIFACT_UPLOAD_PDF_MAX_BYTES,
  type ArtifactCommandReq,
  type ArtifactEditOp,
  type ArtifactUploadRes,
  type BotDto,
  type CreateAnnotationReq,
  type SendAnnotationsReq,
  type UpdateAnnotationReq,
} from '@gonggong/protocol'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { ApiError, api, errorText } from '../../lib/api'
import { copyText } from '../../lib/clipboard'
import { toastError } from '../../lib/errors'
import { toast } from '../../ui'
import { botUnavailableReason, pickDefaultBot, useArtifactBots } from './CanvasBotPicker'

// R3 of docs/archive/2026-11/原型编辑器-Stitch对标-开发计划.md: direct edits, annotations and AI commands from the canvas.

/** The group's bots, in the group's order. */
export function useGroupBots(groupId: string): BotDto[] {
  const botIds = useWorkspace((s) => s.groups.find((g) => g.id === groupId)?.botIds)
  const all = useWorkspace((s) => s.bots)
  return useMemo(
    () => (botIds ?? []).map((id) => all.find((b) => b.id === id)).filter((b): b is BotDto => !!b),
    [botIds, all],
  )
}

/**
 * The bot the canvas hands work to, per group: picked once, else the artifact's own bot (ArtifactDto.botId) while it
 * is in the group, else the first.
 */
const usePicked = create<Record<string, string>>()(() => ({}))
export function useArtifactBot(groupId: string, ownBotId?: string | null) {
  const meId = useSession((s) => s.user?.id ?? null)
  const groupBots = useGroupBots(groupId)
  const artifactBots = useArtifactBots()
  const ownBot = useWorkspace((s) => (ownBotId ? s.bots.find((b) => b.id === ownBotId) : undefined))
  const bots = useMemo(() => {
    if (groupBots.length) return groupBots
    const fallback: BotDto[] = []
    if (ownBot) fallback.push(ownBot)
    for (const b of artifactBots) {
      if (!fallback.some((x) => x.id === b.id)) fallback.push(b)
    }
    return fallback
  }, [groupBots, ownBot, artifactBots])
  const picked = usePicked((s) => s[groupId])
  const pickedBot = picked ? bots.find((b) => b.id === picked) : undefined
  const ownUsable = ownBotId ? bots.find((b) => b.id === ownBotId) : undefined
  const preferredId =
    pickedBot && !botUnavailableReason(pickedBot, meId)?.blocked
      ? pickedBot.id
      : ownUsable && !botUnavailableReason(ownUsable, meId)?.blocked
        ? ownUsable.id
        : null
  const bot = pickDefaultBot(bots, preferredId, meId)
  const pick = useCallback((id: string) => usePicked.setState({ [groupId]: id }), [groupId])
  return { bots, bot, pick }
}

/** Whether the bot's machine is up, as the group's member list shows it: else its runs wait. */
const botOnline = (b: Pick<BotDto, 'presence'>) => b.presence === 'online' || b.presence === 'running'

/** What a canvas request to `bot` says before it goes: null while the bot is online. */
export const offlineHint = (bot: BotDto | null) =>
  bot && !botOnline(bot) ? t('@{name} 离线，上线后执行', { name: bot.name }) : null

/** The toast once a request went to `bot`: handed over, or queued until it comes online. */
export const handedTo = (bot: BotDto) =>
  toast(
    botOnline(bot)
      ? { type: 'success', message: t('已交给 @{name}', { name: bot.name }) }
      : { type: 'info', message: t('已排队，@{name} 上线后执行', { name: bot.name }) },
  )

/** POST /api/artifacts/:id/commands: the server posts the @bot message as the member. */
export async function sendCommand(artifactId: string, req: ArtifactCommandReq, bot: BotDto) {
  try {
    await api.post(`/artifacts/${artifactId}/commands`, req)
    handedTo(bot)
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

/**
 * One new version from `ops`. A 409 (the head moved, or a run is at work) is said as such; the artifact reloads
 * either way, so the member redoes the edit on what is there now.
 */
export async function saveEdits(run: (ops: ArtifactEditOp[]) => Promise<void>, ops: ArtifactEditOp[]) {
  try {
    await run(ops)
    return true
  } catch (e) {
    if (e instanceof ApiError && e.status === 409)
      toast({ type: 'warning', title: t('产物已更新，已刷新'), message: errorText(e) })
    else toastError(e)
    return false
  }
}

/** What the uploads route takes for a reference, by extension (a browser often types .md as nothing). */
const REF_TYPES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(ARTIFACT_REF_TYPES).map(([type, ext]) => [ext, type])),
  jpeg: 'image/jpeg',
}
export const REF_ACCEPT = Object.keys(REF_TYPES)
  .map((e) => `.${e}`)
  .join(',')

/** POST /api/artifacts/:id/uploads: the image as the raw body; the `asset` op then puts it in place. */
export const uploadImage = (artifactId: string, file: Blob) =>
  api.post<ArtifactUploadRes>(`/artifacts/${artifactId}/uploads`, file)

/** POST /api/artifacts/:id/assets: uploads an image blob for page docs, served from `/api/artifacts/:id/assets/:id`. */
export const uploadAsset = (artifactId: string, file: Blob) =>
  api.post<{ id: string; url: string; sizeBytes: number; contentType: string }>(
    `/artifacts/${artifactId}/assets`,
    file,
  )

/**
 * A file dropped or picked for the canvas as the uploads route takes it (typed by its extension), or the reason it
 * cannot go: not an image, PDF or text file, or over the size limit.
 */
export function refUpload(file: File): Blob | string {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase()
  const type = file.name.includes('.') ? REF_TYPES[ext] : undefined
  if (!type) return t('不支持的文件类型：{name}', { name: file.name })
  const maxBytes = type === 'application/pdf' ? ARTIFACT_UPLOAD_PDF_MAX_BYTES : ARTIFACT_UPLOAD_MAX_BYTES
  if (file.size > maxBytes) return t('{name} 超过 {mb} MB', { name: file.name, mb: maxBytes / 1024 / 1024 })
  return new Blob([file], { type })
}

/** The annotations of one version of the artifact (oldest first). */
export function useAnnotations(artifactId: string, versionId: string | null) {
  const [list, setList] = useState<AnnotationDto[]>([])
  const [tick, setTick] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` reloads on demand
  useEffect(() => {
    if (!versionId) return setList([])
    let live = true
    api
      .get<AnnotationDto[]>(`/artifacts/${artifactId}/annotations?version=${encodeURIComponent(versionId)}`)
      .then(
        (l) => live && setList(l),
        () => live && setList([]),
      )
    return () => {
      live = false
    }
  }, [artifactId, versionId, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { list, reload, tick }
}

/**
 * Every annotation of the artifact, whatever version it was made on (they stay with their version, so a newer one
 * would seem to drop them): the 页面文档 shows them all with their page. `tick` reloads them.
 */
export function useAllAnnotations(artifactId: string, tick: number) {
  const [list, setList] = useState<AnnotationDto[]>([])
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` reloads with the shown version's list
  useEffect(() => {
    let live = true
    api.get<AnnotationDto[]>(`/artifacts/${artifactId}/annotations`).then(
      (l) => live && setList(l),
      () => live && setList([]),
    )
    return () => {
      live = false
    }
  }, [artifactId, tick])
  return list
}

export const createAnnotation = (artifactId: string, req: CreateAnnotationReq) =>
  api.post<AnnotationDto>(`/artifacts/${artifactId}/annotations`, req)
export const updateAnnotation = (id: string, req: UpdateAnnotationReq) =>
  api.patch<AnnotationDto>(`/annotations/${id}`, req)
export const deleteAnnotation = (id: string) => api.del(`/annotations/${id}`)
export const sendAnnotations = (artifactId: string, req: SendAnnotationsReq) =>
  api.post(`/artifacts/${artifactId}/annotations/send`, req)

/** The screens' HTML, one after the other under a comment naming each file (Copy as code, ⌘C, Export › code). */
async function screensCode(screens: { file: string }[], readFile: (file: string) => Promise<string>) {
  const parts = await Promise.all(screens.map(async (s) => `<!-- ${s.file} -->\n${await readFile(s.file)}`))
  return parts.join('\n\n')
}

/** Says an action went through; the canvas shows it over itself, where the action was. */
export type Notify = (message: string) => void
const toastDone: Notify = (message) => toast({ type: 'success', message })

/** Copies the screens' code to the system clipboard; `done` says so, a failure toasts. */
export async function copyScreensCode(
  screens: { file: string }[],
  readFile: (file: string) => Promise<string>,
  done: Notify = toastDone,
) {
  if (!screens.length) return false
  try {
    await copyText(await screensCode(screens, readFile))
    done(t('已复制 {n} 个页面的代码', { n: screens.length }))
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const c = document.createElement('canvas')
  c.width = bitmap.width
  c.height = bitmap.height
  c.getContext('2d')?.drawImage(bitmap, 0, 0)
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error(t('图片转换失败')))), 'image/png'),
  )
}

/** Copy as PNG (⌘⇧C): the screen's thumbnail to the system clipboard. */
export async function copyPng(url: string, done: Notify = toastDone) {
  try {
    // The item takes a promise so the copy still counts as part of the click (Safari).
    const png = fetch(url, { credentials: 'include' }).then(async (res) => {
      if (!res.ok) throw new Error(t('读取缩略图失败'))
      return asPng(await res.blob())
    })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    done(t('已复制为 PNG'))
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}
