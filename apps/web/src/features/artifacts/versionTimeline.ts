import type { ArtifactVersionDto } from '@gonggong/protocol'
import { t } from '../../i18n'

/** Maximum gap between consecutive sessionless operations to fold them into one auto-saved version. */
const SESSIONLESS_GAP_MS = 30 * 60_000

export interface VersionTimelineItem {
  id: string
  /** Representative version selected when clicking the row. */
  version: ArtifactVersionDto
  kind: 'manual' | 'auto'
  /** True when the group consists of unsealed action rows (active or interrupted session). */
  unsealed: boolean
  /** True when `headId` is this version or one of its nested actions. */
  isCurrent: boolean
  /** All per-step operations folded into this auto version, newest first. */
  actions: ArtifactVersionDto[]
}

/** Formats a version timestamp as local `YYYY-MM-DD HH:mm`. */
export function formatVersionDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`
}

/** Human editor name for a version (replaces AI bot labels with the person who edited or triggered it). */
export function versionEditorName(
  v: Pick<ArtifactVersionDto, 'editorName' | 'authorName' | 'source'>,
  fallbackName?: string | null,
): string {
  return v.editorName ?? (v.source !== 'run' ? v.authorName : null) ?? fallbackName ?? t('系统')
}

/** Human editor avatar URL for a version. */
export function versionEditorAvatar(
  v: Pick<ArtifactVersionDto, 'editorAvatar' | 'authorAvatar' | 'source'>,
): string | undefined {
  const src = v.editorAvatar !== undefined ? v.editorAvatar : v.source !== 'run' ? v.authorAvatar : null
  return src ?? undefined
}

function editorGroupKey(v: ArtifactVersionDto): string {
  return v.editorId ?? v.userId ?? v.editorName ?? (v.source !== 'run' ? v.authorName : null) ?? ''
}

function isRestoreCheckpoint(v: ArtifactVersionDto): boolean {
  return (v.kind ?? 'auto') !== 'manual' && Boolean(v.summary?.startsWith('还原自'))
}

function isBackupCheckpoint(v: ArtifactVersionDto): boolean {
  return (v.kind ?? 'auto') !== 'manual' && v.label === '还原前自动备份'
}

/**
 * Collapses raw version rows into a linear timeline of manual milestones and auto-saved versions:
 * - manual milestones stay distinct and act as hard boundaries
 * - operations sharing an editing `sessionId` always fold into one auto version
 * - contiguous sessionless operations (AI runs, legacy auto rows, or mixed AI + canvas edits)
 *   by the same human editor within 30 minutes fold into one auto version instead of spawning
 *   a standalone version record per operation
 */
export function groupVersionTimeline(
  versions: readonly ArtifactVersionDto[],
  headId: string | null,
): VersionTimelineItem[] {
  const ordered = [...versions].sort((a, b) => b.n - a.n)
  const consumed = new Set<string>()
  const out: VersionTimelineItem[] = []

  for (let i = 0; i < ordered.length; i++) {
    const v = ordered[i]
    if (!v || consumed.has(v.id)) continue
    consumed.add(v.id)

    const kind = v.kind ?? 'auto'
    if (kind === 'manual') {
      out.push({
        id: v.id,
        version: v,
        kind: 'manual',
        unsealed: false,
        isCurrent: v.id === headId,
        actions: [],
      })
      continue
    }

    const actions: ArtifactVersionDto[] = [v]
    if (!isRestoreCheckpoint(v)) {
      let groupSessionId = v.sessionId ?? null
      const groupEditor = editorGroupKey(v)
      let prevMs = Date.parse(v.createdAt)

      for (let j = i + 1; j < ordered.length; j++) {
        const cand = ordered[j]
        if (!cand || consumed.has(cand.id)) continue
        const candKind = cand.kind ?? 'auto'
        if (candKind === 'manual') break
        if (cand.stale !== v.stale) break
        if (isRestoreCheckpoint(cand) || isBackupCheckpoint(cand)) break

        const candSessionId = cand.sessionId ?? null
        const candEditor = editorGroupKey(cand)
        const candMs = Date.parse(cand.createdAt)
        const withinGap =
          Number.isFinite(prevMs) && Number.isFinite(candMs) && prevMs - candMs <= SESSIONLESS_GAP_MS

        if (groupSessionId && candSessionId) {
          if (candSessionId !== groupSessionId) break
        } else {
          if (candEditor !== groupEditor || !withinGap) break
          if (!groupSessionId && candSessionId) groupSessionId = candSessionId
        }

        consumed.add(cand.id)
        actions.push(cand)
        if (Number.isFinite(candMs)) prevMs = candMs
      }
    }

    out.push({
      id: v.id,
      version: v,
      kind: 'auto',
      unsealed: kind === 'action',
      isCurrent: actions.some((a) => a.id === headId),
      actions,
    })
  }

  return out
}

/**
 * Restricts top-bar Undo/Redo targets to steps belonging to the current version record so
 * stepping backward or forward never crosses into an earlier or later version record.
 */
export function scopedUndoRedo(
  versions: readonly ArtifactVersionDto[],
  headId: string | null,
  serverUndoId: string | null | undefined,
  serverRedoId: string | null | undefined,
): { undoId: string | null; redoId: string | null } {
  if (!headId) return { undoId: null, redoId: null }
  const current = groupVersionTimeline(versions, headId).find((item) => item.isCurrent)
  if (!current || current.kind === 'manual' || current.actions.length <= 1) {
    return { undoId: null, redoId: null }
  }
  const members = new Set(current.actions.map((step) => step.id))
  return {
    undoId: serverUndoId && members.has(serverUndoId) ? serverUndoId : null,
    redoId: serverRedoId && members.has(serverRedoId) ? serverRedoId : null,
  }
}

/** Translates server-generated version labels and restore summaries to the current UI locale. */
export function localizeVersionText(text: string | null | undefined): string {
  if (!text) return ''
  if (text === '还原前自动备份') return t('还原前自动备份')
  if (text.startsWith('还原自 ')) {
    const rest = text.slice('还原自 '.length)
    const ref =
      rest.startsWith('「') && rest.endsWith('」') ? t('「{label}」', { label: rest.slice(1, -1) }) : rest
    return t('还原自 {ref}', { ref })
  }
  return text
}

/** Concise plain-language operation description shown inside an expanded version's step list. */
export function versionStepSummary(
  v: Pick<ArtifactVersionDto, 'summary' | 'label' | 'source' | 'kind'>,
): string {
  if (v.summary) return localizeVersionText(v.summary)
  if (v.kind !== 'manual' && v.label) return localizeVersionText(v.label)
  if (v.source === 'run') return t('更新原型内容')
  if (v.source === 'local') return t('同步本地改动')
  if (v.source === 'host') return t('上传新版本')
  return t('编辑画布')
}

/** Human-readable display title for a version row or dialog target. */
export function versionDisplayTitle(
  v: Pick<ArtifactVersionDto, 'n' | 'kind' | 'label' | 'source' | 'summary'> & { createdAt?: string },
): string {
  if (v.label) return v.kind === 'manual' ? v.label : localizeVersionText(v.label)
  if (v.kind !== 'manual' && v.summary?.startsWith('还原自')) return localizeVersionText(v.summary)
  if (v.createdAt) return formatVersionDateTime(v.createdAt)
  if (v.source === 'local') return t('本机改动')
  if (v.source === 'host') return t('托管上传')
  return t('自动保存')
}

/** Target reference label shown inside restore confirmation headings (e.g. 「评审前定稿」 or v4). */
export function versionTargetRef(
  v: Pick<ArtifactVersionDto, 'n' | 'label'> & { kind?: ArtifactVersionDto['kind'] },
): string {
  const label = v.label ? (v.kind === 'manual' ? v.label : localizeVersionText(v.label)) : null
  return label ? t('「{label}」', { label }) : `v${v.n}`
}
