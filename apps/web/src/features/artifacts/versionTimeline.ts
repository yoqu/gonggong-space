import type { ArtifactVersionDto } from '@gonggong/protocol'
import { t } from '../../i18n'

/** Maximum gap between consecutive sessionless actions to group them into one auto-save cluster. */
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
  /** Per-step actions belonging to this auto-saved/unsealed session, newest first. */
  actions: ArtifactVersionDto[]
}

/**
 * Collapses raw version rows into a linear timeline of manual milestones and auto-saved nodes,
 * nesting per-step `'action'` rows inside their session's auto-save entry (including unsealed
 * sessions from abnormal disconnects so nothing is ever lost).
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

    if (kind === 'auto') {
      const actions: ArtifactVersionDto[] = []
      if (v.sessionId) {
        actions.push(v)
        for (let j = i + 1; j < ordered.length; j++) {
          const cand = ordered[j]
          if (!cand || consumed.has(cand.id)) continue
          if ((cand.kind ?? 'auto') === 'action' && cand.sessionId === v.sessionId) {
            consumed.add(cand.id)
            actions.push(cand)
          }
        }
      }
      out.push({
        id: v.id,
        version: v,
        kind: 'auto',
        unsealed: false,
        isCurrent: v.id === headId || actions.some((a) => a.id === headId),
        actions,
      })
      continue
    }

    // Unsealed `'action'` row (active editing session or crashed/disconnected session).
    const actions: ArtifactVersionDto[] = [v]
    let prevMs = Date.parse(v.createdAt)
    for (let j = i + 1; j < ordered.length; j++) {
      const cand = ordered[j]
      if (!cand || consumed.has(cand.id)) continue
      if ((cand.kind ?? 'auto') !== 'action') {
        if (!v.sessionId) break
        continue
      }
      if (v.sessionId) {
        if (cand.sessionId === v.sessionId) {
          consumed.add(cand.id)
          actions.push(cand)
        }
      } else {
        const candMs = Date.parse(cand.createdAt)
        if (
          cand.sessionId === null &&
          cand.userId === v.userId &&
          Number.isFinite(prevMs) &&
          Number.isFinite(candMs) &&
          prevMs - candMs <= SESSIONLESS_GAP_MS
        ) {
          consumed.add(cand.id)
          actions.push(cand)
          prevMs = candMs
        } else {
          break
        }
      }
    }

    out.push({
      id: v.id,
      version: v,
      kind: 'auto',
      unsealed: true,
      isCurrent: actions.some((a) => a.id === headId),
      actions,
    })
  }

  return out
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

/** Human-readable display title for a version row or dialog target. */
export function versionDisplayTitle(
  v: Pick<ArtifactVersionDto, 'n' | 'kind' | 'label' | 'source' | 'summary'>,
): string {
  if (v.label) return v.kind === 'manual' ? v.label : localizeVersionText(v.label)
  if (v.source === 'run') return t('AI 生成')
  if (v.kind !== 'manual' && v.summary?.startsWith('还原自')) return localizeVersionText(v.summary)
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
