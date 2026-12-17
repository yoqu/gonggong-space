import {
  type ArtifactEditOp,
  AUTO_DESIGN_SYSTEM,
  type BuiltinDesignSystemDto,
  type DesignSystemDto,
  type GroupDesignSystemDto,
  groupDesignSystemKey,
  teamDesignSystemKey,
} from '@gonggong/protocol'
import { type ReactNode, useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'
import { t } from '../../i18n'
import { errorText } from '../../lib/api'
import { Alert, Button, ConfirmActionDialog, Icon, Tag } from '../../ui'
import { ImportDesignDialog, type ImportedDesignSystem } from '../plugins/ImportDesignDialog'
import type { Notify } from './actions'
import { applyDesignSystem, type DesignSystemPreset } from './designSystem'
import { editArtifact, setArtifactDesignSystem } from './store'
import { parseTokens } from './tokens'

export function ManageDesignSystemsButton({ onBefore }: { onBefore?: (go: () => void) => void }) {
  return useInRouterContext() ? <RouterManageButton onBefore={onBefore} /> : null
}

function RouterManageButton({ onBefore }: { onBefore?: (go: () => void) => void }) {
  const navigate = useNavigate()
  return (
    <Button
      size="small"
      variant="plain"
      onClick={() => {
        const go = () => navigate('/works?section=design-systems')
        if (onBefore) onBefore(go)
        else go()
      }}
    >
      {t('管理')}
    </Button>
  )
}

/**
 * Shown in the right-hand 设计系统 panel whenever the artifact has no editable tokens.css yet:
 * - Before v1 (`versionId === null`): picks/imports the design system that AI will use for the first version.
 * - After v1 without tokens.css: applies a preset or custom design system straight onto the current version.
 */
export function DesignSystemPicker({
  header,
  artifactId,
  groupId,
  isWorks,
  versionId,
  designSystemId,
  presets,
  presetsError,
  onRetryPresets,
  builtinCatalog,
  teamDs,
  groupImported,
  readOnly,
  bot,
  notify,
  onEdit,
  onApplied,
}: {
  header: (title: ReactNode) => ReactNode
  artifactId: string
  groupId: string
  isWorks: boolean
  versionId: string | null
  designSystemId: string | null
  presets: DesignSystemPreset[]
  presetsError?: string
  onRetryPresets?: () => void
  builtinCatalog: BuiltinDesignSystemDto[]
  teamDs: DesignSystemDto[]
  groupImported: GroupDesignSystemDto[]
  readOnly: boolean
  bot: { id: string; name: string } | null
  notify: Notify
  onEdit?: (baseVersionId: string, ops: ArtifactEditOp[]) => Promise<void>
  onApplied: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [applyPreset, setApplyPreset] = useState<{ id: string; title: string } | null>(null)
  const [applyAi, setApplyAi] = useState<{ key: string; title: string } | null>(null)

  const currentKey = designSystemId ?? AUTO_DESIGN_SYSTEM
  const activeTokensCss =
    builtinCatalog.find((b) => b.id === currentKey)?.tokensCss ??
    teamDs.find((d) => teamDesignSystemKey(d.id) === currentKey)?.tokensCss ??
    null
  const previewColors = activeTokensCss
    ? parseTokens(activeTokensCss)
        .vars.filter(([k]) => k.startsWith('--color-'))
        .slice(0, 8)
    : []

  const selectForEmpty = async (key: string | null, title: string) => {
    if (readOnly || busy) return
    setBusy(true)
    setError('')
    try {
      await setArtifactDesignSystem(artifactId, key)
      notify(t('已选择设计系统「{name}」', { name: title }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const pickPreset = (p: DesignSystemPreset) => {
    if (!versionId) return void selectForEmpty(p.id, p.title)
    setApplyPreset({ id: p.id, title: p.title })
  }

  const pickTeam = (d: DesignSystemDto) => {
    const key = teamDesignSystemKey(d.id)
    if (!versionId) return void selectForEmpty(key, d.title)
    if (d.tokensCss) setApplyPreset({ id: key, title: d.title })
    else if (bot) setApplyAi({ key, title: d.title })
    else setError(t('暂无可用 Bot'))
  }

  const pickGroup = (d: GroupDesignSystemDto) => {
    const key = groupDesignSystemKey(d.id)
    if (!versionId) return void selectForEmpty(key, d.title)
    if (bot) setApplyAi({ key: d.id, title: d.title })
    else setError(t('暂无可用 Bot'))
  }

  const onImported = (ds: ImportedDesignSystem) => {
    setImporting(false)
    const key = isWorks ? teamDesignSystemKey(ds.id) : groupDesignSystemKey(ds.id)
    if (!versionId) {
      void selectForEmpty(key, ds.title)
      return
    }
    if ('tokensCss' in ds && ds.tokensCss) {
      setApplyPreset({ id: key, title: ds.title })
    } else if (bot) {
      setApplyAi({ key: isWorks ? key : ds.id, title: ds.title })
    } else {
      notify(t('已导入「{name}」', { name: ds.title }))
    }
  }

  return (
    <aside className="art-panel art-panel--wide art-dsp" aria-label={t('设计系统')}>
      {header(
        <>
          <h3 className="art-dsp__title">{t('设计系统')}</h3>
          <ManageDesignSystemsButton />
          <Button
            size="small"
            variant="plain"
            icon="plus"
            disabled={readOnly || busy}
            onClick={() => setImporting(true)}
          >
            {t('导入')}
          </Button>
        </>,
      )}
      <div className="art-panel__body art-dsp__body art-dsp__picker">
        {error ? <Alert variant="error" description={error} /> : null}
        {presetsError ? <Alert variant="error" description={presetsError} onRetry={onRetryPresets} /> : null}
        {!versionId ? (
          <section className="art-dsp__section">
            <h4 className="art-panel__label">{t('当前选择')}</h4>
            <button
              type="button"
              className="art-dsp__choice"
              aria-pressed={currentKey === AUTO_DESIGN_SYSTEM}
              disabled={readOnly || busy}
              onClick={() => void selectForEmpty(null, t('自动选择'))}
            >
              <Icon name="sparkle" size={14} />
              <span className="art-dsp__choice-body">
                <strong>{t('自动选择')}</strong>
                <span>{t('由 AI 按需求挑最合适的预设')}</span>
              </span>
              {currentKey === AUTO_DESIGN_SYSTEM ? <Icon name="check" size={14} /> : null}
            </button>
          </section>
        ) : null}

        {presets.length ? (
          <section className="art-dsp__section">
            <h4 className="art-panel__label">{t('系统内置')}</h4>
            <ul className="art-dsp__choices">
              {presets.map((p) => {
                const active = !versionId && currentKey === p.id
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="art-dsp__choice"
                      aria-pressed={active}
                      disabled={readOnly || busy}
                      onClick={() => pickPreset(p)}
                    >
                      <SwatchBar colors={p.swatches} />
                      <span className="art-dsp__choice-body">
                        <strong>{p.title}</strong>
                        {p.description ? <span>{p.description}</span> : null}
                      </span>
                      {active ? <Icon name="check" size={14} /> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        <section className="art-dsp__section">
          <div className="art-dsp__sec-head">
            <h4 className="art-panel__label">{t('团队设计系统')}</h4>
          </div>
          {teamDs.length ? (
            <ul className="art-dsp__choices">
              {teamDs.map((d) => {
                const key = teamDesignSystemKey(d.id)
                const active = !versionId && currentKey === key
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      className="art-dsp__choice"
                      aria-pressed={active}
                      disabled={readOnly || busy}
                      onClick={() => pickTeam(d)}
                    >
                      <SwatchBar colors={d.swatches} />
                      <span className="art-dsp__choice-body">
                        <strong>
                          {d.title}
                          {d.tokensCss ? <Tag tone="blue">Tokens</Tag> : null}
                        </strong>
                        <span>{d.description || d.url || d.repo || 'DESIGN.md'}</span>
                      </span>
                      {active ? <Icon name="check" size={14} /> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <Button size="small" icon="plus" disabled={readOnly || busy} onClick={() => setImporting(true)}>
              {t('导入团队设计系统')}
            </Button>
          )}
        </section>

        {!isWorks && groupImported.length ? (
          <section className="art-dsp__section">
            <h4 className="art-panel__label">{t('本群导入')}</h4>
            <ul className="art-dsp__choices">
              {groupImported.map((d) => {
                const key = groupDesignSystemKey(d.id)
                const active = !versionId && currentKey === key
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      className="art-dsp__choice"
                      aria-pressed={active}
                      disabled={readOnly || busy}
                      onClick={() => pickGroup(d)}
                    >
                      <SwatchBar colors={d.swatches} />
                      <span className="art-dsp__choice-body">
                        <strong>{d.title}</strong>
                        <span>{d.url || d.repo || 'DESIGN.md'}</span>
                      </span>
                      {active ? <Icon name="check" size={14} /> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {previewColors.length ? (
          <section className="art-dsp__section">
            <h4 className="art-panel__label">{t('色板预览')}</h4>
            <div className="art-dsp__preview-swatches">
              {previewColors.map(([k, v]) => (
                <span key={k} className="art-dsp__preview-chip" title={`${k}: ${v}`}>
                  <i style={{ background: v }} />
                  <span>{k.slice('--color-'.length)}</span>
                </span>
              ))}
            </div>
          </section>
        ) : null}
      </div>
      {!versionId ? (
        <footer className="art-dsp__foot">
          <p className="art-dsp__hint">{t('在对话中描述需求后，AI 将按当前选定的设计系统生成第一版。')}</p>
        </footer>
      ) : null}

      {importing ? (
        <ImportDesignDialog
          groupId={isWorks ? undefined : groupId}
          scope={isWorks ? 'team' : 'group'}
          onClose={() => setImporting(false)}
          onImported={onImported}
        />
      ) : null}

      {applyPreset && versionId ? (
        <ConfirmActionDialog
          title={t('要套用预设「{name}」吗？', { name: applyPreset.title })}
          message={t('套用预设会覆盖当前主题')}
          consequences={[t('DESIGN.md 与 tokens.css 换成预设的内容，生成一个新版本'), t('可以用撤销恢复')]}
          variant="primary"
          label={t('套用')}
          done={t('已套用预设')}
          run={async () => {
            const ops: ArtifactEditOp[] = [{ kind: 'design-system', id: applyPreset.id }]
            if (onEdit) await onEdit(versionId, ops)
            else await editArtifact(artifactId, versionId, ops)
            onApplied()
          }}
          onClose={() => setApplyPreset(null)}
        />
      ) : null}

      {applyAi && bot ? (
        <ConfirmActionDialog
          title={t('要让 {bot} 套用「{name}」吗？', { bot: bot.name, name: applyAi.title })}
          message={t('AI 按它重写 DESIGN.md 和 tokens.css，再统一所有页面的视觉')}
          consequences={[t('会覆盖当前主题，完成后生成新版本'), t('可以用撤销恢复')]}
          variant="primary"
          label={t('交给 AI')}
          done={t('已交给 AI')}
          run={() => applyDesignSystem(artifactId, bot.id, applyAi.key)}
          onDone={() => {
            notify(t('已让 {bot} 套用「{name}」', { bot: bot.name, name: applyAi.title }))
            setApplyAi(null)
          }}
          onClose={() => setApplyAi(null)}
        />
      ) : null}
    </aside>
  )
}

function SwatchBar({ colors }: { colors: string[] }) {
  if (!colors.length) return <Icon name="palette" size={14} />
  return (
    <span className="art-dsp__chips" aria-hidden="true">
      {colors.slice(0, 4).map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: colours may repeat
        <i key={i} style={{ background: c }} />
      ))}
    </span>
  )
}
