import {
  AGENT_META,
  type BotDto,
  type CreationStep,
  creationSteps,
  type GroupDto,
  type GroupPluginDto,
  type MessageDto,
  type PluginInput,
  templateInputs,
  usesDesignSystem,
} from '@gonggong/protocol'
import { type ChangeEvent, useRef, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import {
  Alert,
  AlertDialog,
  Button,
  Dialog,
  EmptyState,
  Form,
  FormRow,
  Icon,
  Presence,
  SearchField,
  SegmentedControl,
  Switch,
  Tag,
  TextField,
} from '../../ui'
import { AttachmentChips, useUploads } from '../attachments/ComposerAttachments'
import { BotAvatar } from '../bots/avatars'
import { blockerText, CATEGORY, type CreationDraft, newDraft, previewUrl, requestOf } from './model'
import { PluginTile, pluginIcon, Swatches } from './PluginTile'
import { PromptComposer } from './PromptComposer'
import { type CreationOpen, closeCreation, createInGroup } from './store'
import './plugins.css'

const reducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

const STEP_LABEL: Record<CreationStep, string> = {
  template: t('类型与模板'),
  design: t('设计系统'),
  content: t('内容与参数'),
  bot: t('交给谁'),
}

const blockerOf = (p: GroupPluginDto, botId: string) => p.bots.find((b) => b.botId === botId)?.blocker ?? null

/** A template group or design-system category; null = none, undefined = 全部. */
type Facet = string | null | undefined

const matches = (f: Facet, k: string | null) => f === undefined || f === k

/** More than 8 design systems get a search. */
const SEARCH_FROM = 9

const valueText = (v: string | boolean | undefined) =>
  typeof v === 'boolean' ? (v ? t('是') : t('否')) : (v ?? '').trim()

const normInput = (v: string | boolean | undefined) => (typeof v === 'boolean' ? v : (v ?? '').trim())

/**
 * 创作 (prototype #sheet-0~3): type and template → design system → content → bot, with the summary on the right. The
 * steps follow the plugin and template (creationSteps): no design system step for a template with its own look, and
 * 交给谁 folds into the last step when exactly one bot can take it.
 */
export function CreationSheet({
  group,
  plugins,
  open,
  onSent,
}: {
  group: GroupDto
  plugins: GroupPluginDto[]
  open: CreationOpen
  onSent: (m: MessageDto) => void
}) {
  const allBots = useWorkspace((s) => s.bots)
  const bots = group.botIds.map((id) => allBots.find((b) => b.id === id)).filter((b): b is BotDto => !!b)
  const usableBot = (p: GroupPluginDto) => bots.find((b) => !blockerOf(p, b.id))?.id ?? null
  const [draft, setDraft] = useState<CreationDraft>(() => {
    if (open.draft) return open.draft
    const p = plugins.find((x) => x.id === open.pluginId) ?? (plugins[0] as GroupPluginDto)
    return newDraft(p, usableBot(p))
  })
  const [baseline, setBaseline] = useState(() => ({
    inputs: draft.inputs,
    directions: draft.directions,
  }))
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const facetsOf = (d: CreationDraft) => {
    const pm = (plugins.find((p) => p.id === d.pluginId) ?? (plugins[0] as GroupPluginDto)).manifest
    return {
      group: pm.templates.find((x) => x.id === d.templateId)?.group as Facet,
      category: pm.designSystems.find((x) => x.id === d.designSystemId)?.category as Facet,
      query: '',
    }
  }
  const [filter, setFilter] = useState(() => facetsOf(draft))
  const [stepKey, setStep] = useState<CreationStep>(open.step ?? 'template')
  const [maxReached, setMaxReached] = useState(0)
  const [sideOpen, setSideOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const uploads = useUploads(group.id)
  const fileInput = useRef<HTMLInputElement>(null)
  const plugin = plugins.find((p) => p.id === draft.pluginId) ?? (plugins[0] as GroupPluginDto)
  const m = plugin.manifest
  const template = m.templates.find((x) => x.id === draft.templateId)
  const ds = m.designSystems.find((x) => x.id === draft.designSystemId)
  const usable = bots.filter((b) => !blockerOf(plugin, b.id))
  const steps = creationSteps(m, template, usable.length)
  const step = steps.includes(stepKey) ? stepKey : 'content'
  const at = steps.indexOf(step)
  const reached = Math.max(maxReached, at)
  const goStep = (next: CreationStep) => {
    const idx = steps.indexOf(next)
    if (idx > maxReached) setMaxReached(idx)
    setStep(next)
  }
  const asksBot = steps.includes('bot')
  const bot = m.composer
    ? (usable.find((b) => b.id === draft.botId) ?? usable[0])
    : asksBot
      ? bots.find((b) => b.id === draft.botId)
      : usable[0]
  const asked = templateInputs(m, template)
  const set = (patch: Partial<CreationDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const pickTemplate = (id: string) => {
    const tp = m.templates.find((x) => x.id === id)
    const keep = draft.designSystemId ?? m.designSystems[0]?.id ?? null
    set({ templateId: id, designSystemId: usesDesignSystem(m, tp) ? keep : null })
  }
  const setInput = (id: string, v: string | boolean) =>
    setDraft((d) => ({ ...d, inputs: { ...d.inputs, [id]: v } }))
  const pickPlugin = (p: GroupPluginDto) => {
    if (busy || p.id === draft.pluginId) return
    const keep = draft.botId && !blockerOf(p, draft.botId) ? draft.botId : usableBot(p)
    const next = newDraft(p, keep)
    setDraft(next)
    setBaseline({ inputs: next.inputs, directions: next.directions })
    setFilter(facetsOf(next))
  }
  const query = filter.query.trim().toLowerCase()
  const templates = m.templates.filter((x) => matches(filter.group, x.group))
  const systems = m.designSystems.filter(
    (x) =>
      matches(filter.category, x.category) &&
      (!query || `${x.title}\n${x.description}`.toLowerCase().includes(query)),
  )

  const filled = asked.flatMap((i) => {
    const v = valueText(draft.inputs[i.id])
    return v ? [{ label: i.label, value: v }] : []
  })
  const blocker = bot ? blockerOf(plugin, bot.id) : null
  const contentIdx = steps.indexOf('content')
  const botIdx = steps.indexOf('bot')
  const problemItems: { text: string; active: boolean }[] = [
    ...asked
      .filter((i) => i.required && !valueText(draft.inputs[i.id]))
      .map((i) => ({
        text: t('请填写{label}', { label: i.label }),
        active: contentIdx >= 0 && reached >= contentIdx,
      })),
    ...(!bot
      ? [{ text: t('请选择交给哪个 Bot'), active: botIdx < 0 || reached >= botIdx }]
      : blocker
        ? [{ text: `${bot.name}：${blockerText(blocker, m, bot.name)}`, active: true }]
        : []),
  ]
  const problems = problemItems.map((p) => p.text)
  const hasActiveProblem = problemItems.some((p) => p.active)

  const submit = async () => {
    if (busy) return
    const req = requestOf({ ...draft, botId: bot?.id ?? null }, uploads.ids, m)
    if (!req) return
    setBusy(true)
    try {
      onSent(await createInGroup(group.id, req))
      closeCreation()
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }

  const inputKeys = new Set([...Object.keys(draft.inputs), ...Object.keys(baseline.inputs)])
  const hasUnsavedContent =
    uploads.items.length > 0 ||
    draft.directions !== baseline.directions ||
    [...inputKeys].some((k) => normInput(draft.inputs[k]) !== normInput(baseline.inputs[k]))
  const requestClose = () => {
    if (busy) return
    if (hasUnsavedContent) setConfirmDiscard(true)
    else closeCreation()
  }
  const discardDialog = (
    <Presence>
      {confirmDiscard ? (
        <AlertDialog
          open
          title={t('要放弃当前填写的创作内容吗？')}
          message={t('关闭后，已填写的主题和参数不会保留。')}
          onClose={() => setConfirmDiscard(false)}
          actions={[
            { label: t('继续填写'), onClick: () => setConfirmDiscard(false) },
            {
              label: t('放弃内容'),
              variant: 'destructive',
              onClick: () => {
                setConfirmDiscard(false)
                closeCreation()
              },
            },
          ]}
        />
      ) : null}
    </Presence>
  )

  if (m.composer)
    return (
      <>
        <PromptComposer
          group={group}
          plugins={plugins}
          plugin={plugin}
          draft={draft}
          onDraft={set}
          onPickPlugin={pickPlugin}
          usable={usable}
          bot={bot}
          uploads={uploads}
          busy={busy}
          problems={problems}
          onClose={requestClose}
          onSubmit={() => void submit()}
        />
        {discardDialog}
      </>
    )

  const subtitles: Record<CreationStep, string> = {
    template: [m.title, template?.title].filter(Boolean).join(' · '),
    design: ds?.title ?? '—',
    content:
      asked
        .flatMap((i) => (i.type === 'select' || i.type === 'boolean' ? [] : [valueText(draft.inputs[i.id])]))
        .find(Boolean) ?? '—',
    bot: bot?.name ?? t('未选'),
  }
  const last = at === steps.length - 1
  const missing = asked.some((i) => i.required && !valueText(draft.inputs[i.id]))
  const done = (key: CreationStep, i: number) =>
    i < at && !(key === 'content' && missing) && !(key === 'bot' && !bot)

  return (
    <>
      <Dialog
        open
        width={1200}
        title={t('创作')}
        message={t('选好以后由 AI 一键完成，结果发到本群')}
        onClose={requestClose}
        closeOnBackdrop={false}
        footer={<span className="plg-sheet__count">{`${at + 1} / ${steps.length}`}</span>}
        actions={[
          { label: t('取消'), disabled: busy, onClick: requestClose },
          ...(at > 0
            ? [{ label: t('上一步'), disabled: busy, onClick: () => goStep(steps[at - 1] as CreationStep) }]
            : []),
          last
            ? {
                label: !asksBot && bot ? t('交给 {bot}', { bot: bot.name }) : t('交给 AI'),
                variant: 'primary' as const,
                loading: busy,
                disabled: busy || problems.length > 0 || uploads.uploading,
                onClick: () => void submit(),
              }
            : {
                label: t('下一步'),
                variant: 'primary' as const,
                onClick: () => goStep(steps[at + 1] as CreationStep),
              },
        ]}
      >
        <div className="plg-sheet">
          <nav className="plg-steps" aria-label={t('步骤')}>
            {steps.map((key, i) => (
              <button
                key={key}
                type="button"
                className={cx('plg-step', i === at && 'plg-step--on')}
                aria-current={i === at ? 'step' : undefined}
                onClick={() => goStep(key)}
              >
                <span className={cx('plg-step__n', done(key, i) && 'plg-step__n--done')}>
                  {done(key, i) ? <Icon name="check" size={10} /> : i + 1}
                </span>
                <span className="plg-step__text">
                  <span>{STEP_LABEL[key]}</span>
                  <span className="plg-step__sub">{subtitles[key]}</span>
                </span>
              </button>
            ))}
          </nav>
          <div className="plg-pane">
            {step === 'template' ? (
              <>
                {usable.length ? null : (
                  <Alert
                    variant="warning"
                    title={t('本群暂时没有 Bot 能接这个任务')}
                    description={t('可以先选好内容，最后一步会写明每个 Bot 不能用的原因。')}
                  />
                )}
                <section>
                  <h3 className="plg-heading">{t('做什么')}</h3>
                  <div className="gs-note">
                    {t('只显示本群已启用的插件。还想要别的类型，请群管理员到群设置里启用。')}
                  </div>
                  <div className="plg-chips">
                    {plugins.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="plg-chip"
                        aria-pressed={p.id === plugin.id}
                        onClick={() => pickPlugin(p)}
                      >
                        <PluginTile m={p.manifest} size={20} src={pluginIcon(p)} />
                        {p.manifest.title}
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  <h3 className="plg-heading">{t('选一个模板')}</h3>
                  <div className="gs-note">
                    {t('{desc} · {n} 个模板', { desc: m.description, n: m.templates.length })}
                  </div>
                  <Facets
                    label={t('模板分组')}
                    keys={m.templates.map((x) => x.group)}
                    value={filter.group}
                    onChange={(group) => setFilter((f) => ({ ...f, group }))}
                  />
                  <div className="plg-grid plg-grid--tpl">
                    {templates.map((tp) => (
                      <button
                        key={tp.id}
                        type="button"
                        className="plg-card"
                        aria-pressed={tp.id === draft.templateId}
                        onClick={() => pickTemplate(tp.id)}
                        onPointerEnter={() => tp.demo && !reducedMotion() && setHovered(tp.id)}
                        onPointerLeave={() => setHovered(null)}
                      >
                        <span className="plg-card__check" aria-hidden="true">
                          <Icon name="check" size={10} />
                        </span>
                        {tp.preview ? (
                          <img
                            className="plg-card__thumb"
                            src={previewUrl(plugin.id, (hovered === tp.id && tp.demo) || tp.preview)}
                            alt={tp.title}
                          />
                        ) : (
                          <span
                            className="plg-card__thumb plg-card__thumb--none"
                            style={{ background: CATEGORY[m.category].color }}
                          >
                            <Icon name={CATEGORY[m.category].icon} size={22} />
                          </span>
                        )}
                        <b>{tp.title}</b>
                        <span className="plg-card__desc">{tp.description}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            ) : step === 'design' ? (
              <section>
                <h3 className="plg-heading">{t('设计系统')}</h3>
                <div className="gs-note">{t('决定颜色、字体和组件样式，只对这一次创作生效。')}</div>
                {m.designSystems.length ? (
                  <div className="plg-filters">
                    <Facets
                      label={t('设计系统分类')}
                      keys={m.designSystems.map((x) => x.category)}
                      value={filter.category}
                      onChange={(category) => setFilter((f) => ({ ...f, category }))}
                    />
                    {m.designSystems.length >= SEARCH_FROM ? (
                      <SearchField
                        className="plg-filters__search"
                        placeholder={t('搜索设计系统')}
                        value={filter.query}
                        onChange={(q) => setFilter((f) => ({ ...f, query: q }))}
                      />
                    ) : null}
                  </div>
                ) : null}
                {systems.length ? (
                  <div className="plg-grid">
                    {systems.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        className="plg-card"
                        aria-pressed={d.id === draft.designSystemId}
                        onClick={() => set({ designSystemId: d.id })}
                      >
                        <span className="plg-card__check" aria-hidden="true">
                          <Icon name="check" size={10} />
                        </span>
                        <Swatches colors={d.swatches} />
                        <b>{d.title}</b>
                        <span className="plg-card__desc">{d.description}</span>
                      </button>
                    ))}
                  </div>
                ) : m.designSystems.length ? (
                  <EmptyState compact icon="search" title={t('没有匹配的设计系统')} />
                ) : (
                  <EmptyState compact icon="appearance" title={t('这个插件没有设计系统，由 AI 自由发挥')} />
                )}
              </section>
            ) : step === 'content' ? (
              <section>
                <h3 className="plg-heading">{t('内容与参数')}</h3>
                <div className="gs-note">{t('带 * 的为必填项。')}</div>
                <Form className="plg-form">
                  {asked.map((i) => (
                    <FormRow
                      key={i.id}
                      label={i.required ? `${i.label} *` : i.label}
                      align={i.type === 'text' ? 'top' : 'center'}
                    >
                      <InputField input={i} value={draft.inputs[i.id]} onChange={(v) => setInput(i.id, v)} />
                    </FormRow>
                  ))}
                  <FormRow label={t('参考资料')} align="top">
                    <div className="plg-files">
                      <Button size="small" icon="paperclip" onClick={() => fileInput.current?.click()}>
                        {t('添加附件…')}
                      </Button>
                      <input
                        ref={fileInput}
                        type="file"
                        multiple
                        hidden
                        aria-label={t('添加附件')}
                        onChange={(e) => {
                          uploads.add([...(e.target.files ?? [])])
                          e.target.value = ''
                        }}
                      />
                      <AttachmentChips uploads={uploads} />
                    </div>
                  </FormRow>
                  <FormRow label={t('视觉方向')}>
                    <Switch
                      ariaLabel={t('视觉方向')}
                      checked={draft.directions}
                      onChange={(directions) => set({ directions })}
                      labelPosition="after"
                      label={t('先出 2–3 个方向草图，在群里选定后再做完整稿（多一轮生成）')}
                    />
                  </FormRow>
                </Form>
              </section>
            ) : (
              <section>
                <h3 className="plg-heading">{t('交给谁')}</h3>
                <div className="gs-note">
                  {t('列出本群的 Bot。只能选在线、并且能用这个插件的 Bot；不能用的会写明原因。')}
                </div>
                <div className="plg-bots" role="radiogroup" aria-label={t('交给谁')}>
                  {bots.map((b) => {
                    const why = blockerOf(plugin, b.id)
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: a bot row with avatar and reason, not a bare radio input
                      <button
                        key={b.id}
                        type="button"
                        role="radio"
                        aria-checked={b.id === draft.botId}
                        aria-disabled={why ? true : undefined}
                        className={cx('plg-botrow', why && 'plg-botrow--off')}
                        onClick={() => (why ? undefined : set({ botId: b.id }))}
                      >
                        <BotAvatar id={b.id} name={b.name} size={28} />
                        <span className="plg-botrow__text">
                          <span className="plg-botrow__name">
                            <b>{b.name}</b>
                            <Tag tone="gray">{AGENT_META[b.agentKind].name}</Tag>
                          </span>
                          <span className="plg-botrow__sub">
                            {why
                              ? `⚠ ${blockerText(why, m, b.name)} · ${t('主人 {name}', { name: b.ownerName })}`
                              : `${t('在线 · 支持该插件')} · ${t('主人 {name}', { name: b.ownerName })}`}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}
          </div>
          <aside className={cx('plg-side', sideOpen && 'plg-side--open')}>
            <button
              type="button"
              className="plg-side__toggle"
              aria-expanded={sideOpen}
              onClick={() => setSideOpen((o) => !o)}
            >
              <span>
                {problemItems.length
                  ? t('检查：{n} 项未完成', { n: problemItems.length })
                  : t('检查：可以开始')}
              </span>
              <Icon name={sideOpen ? 'chevron-down' : 'chevron-right'} size={12} />
            </button>
            <div className="plg-side__body">
              <h4 className="plg-side__title">{t('将交给 AI 的内容')}</h4>
              <section className="plg-side__box" aria-label={t('将交给 AI 的内容')}>
                <div>{`${m.title} v${m.version}`}</div>
                {template ? <div>{t('模板：{title}', { title: template.title })}</div> : null}
                {ds ? <div>{t('设计系统：{title}', { title: ds.title })}</div> : null}
                {filled.map((f) => (
                  <div key={f.label}>{`${f.label}：${f.value}`}</div>
                ))}
                {draft.directions ? <div>{t('先出视觉方向：是')}</div> : null}
                {uploads.items.length ? (
                  <div>{t('参考附件：{n} 个', { n: uploads.items.length })}</div>
                ) : null}
                {!asksBot && bot ? <div>{t('交给：{bot}', { bot: bot.name })}</div> : null}
              </section>
              <h4 className="plg-side__title">{t('发出后群里会看到')}</h4>
              <div className="plg-side__box">
                {t('一张「创作请求」卡片，并自动 @{bot}。群成员都能看到参数，也可以「再来一版」。', {
                  bot: bot?.name ?? t('选中的 Bot'),
                })}
              </div>
              <h4 className="plg-side__title">{t('检查')}</h4>
              <div
                className={cx(
                  'plg-check',
                  !problemItems.length
                    ? 'plg-check--ok'
                    : hasActiveProblem
                      ? 'plg-check--warn'
                      : 'plg-check--muted',
                )}
              >
                {problemItems.length ? (
                  problemItems.map((p) => (
                    <div
                      key={p.text}
                      className={cx('plg-check__item', !p.active && 'plg-check__item--muted')}
                    >
                      <span aria-hidden="true">{p.active ? '⚠' : '·'}</span>
                      <span>{p.text}</span>
                    </div>
                  ))
                ) : (
                  <div className="plg-check__item">
                    <span aria-hidden="true">✓</span>
                    <span>{t('可以开始：Bot 在线，插件可用，密钥齐全')}</span>
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      </Dialog>
      {discardDialog}
    </>
  )
}

/** Filter chips: 全部 and each key in first-seen order, with counts; none for a single key. */
function Facets({
  label,
  keys,
  value,
  onChange,
}: {
  label: string
  keys: (string | null)[]
  value: Facet
  onChange: (v: Facet) => void
}) {
  const counts = new Map<string | null, number>()
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1)
  if (counts.size < 2) return null
  const chip = (k: Facet, text: string, n: number) => (
    <button
      key={k === undefined ? '*' : (k ?? '')}
      type="button"
      className="plg-chip plg-chip--filter"
      aria-pressed={value === k}
      onClick={() => onChange(k)}
    >
      {text}
      <span className="plg-chip__n">{n}</span>
    </button>
  )
  return (
    <fieldset className="plg-chips plg-chips--facets" aria-label={label}>
      {chip(undefined, t('全部'), keys.length)}
      {[...counts].map(([k, n]) => chip(k, k ?? t('其他'), n))}
    </fieldset>
  )
}

function InputField({
  input: i,
  value,
  onChange,
}: {
  input: PluginInput
  value: string | boolean | undefined
  onChange: (v: string | boolean) => void
}) {
  if (i.type === 'boolean')
    return <Switch ariaLabel={i.label} checked={value === true} onChange={(v) => onChange(v)} />
  if (i.type === 'select')
    return (
      <SegmentedControl
        aria-label={i.label}
        size="small"
        items={i.options.map((o) => ({ value: o, label: o }))}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
      />
    )
  return (
    <TextField
      aria-label={i.label}
      multiline={i.type === 'text'}
      rows={i.type === 'text' ? 3 : undefined}
      placeholder={i.placeholder ?? undefined}
      value={typeof value === 'string' ? value : ''}
      onChange={(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value)}
    />
  )
}
