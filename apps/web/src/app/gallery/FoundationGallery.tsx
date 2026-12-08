import { useState } from 'react'
import { avatarSrc, type PersonaRole, ROLES, roleCostume } from '../../features/bots/avatars'
import { IpFigure, IpPerch } from '../../features/bots/IpFigure'
import type { IpMood } from '../../features/bots/ip2Svg'
import { FIGURE_KINDS, type FigureKind } from '../../features/home/stage/looks'
import {
  Button,
  ComingSoonArt,
  DeniedArt,
  EmptyChatArt,
  FailedArt,
  Icon,
  type IconName,
  MASCOT_SCENES,
  Mascot,
  NoBotsArt,
  NoChangesArt,
  NoDataArt,
  NoGroupsArt,
  NoKnowledgeArt,
  NoMachinesArt,
  NoMembersArt,
  NoNotificationsArt,
  NoPluginsArt,
  NoResultsArt,
  NoSchedulesArt,
  NoSecretsArt,
  NoTabsArt,
  NoWorksArt,
  PickChatArt,
  UnsupportedArt,
} from '../../ui'
import { DRAWN_PATHS } from '../../ui/icons/drawn'
import { PANE_PATHS } from '../../ui/icons/pane'

const THEMES = ['light', 'dark', 'hc-light', 'hc-dark'] as const
const ARTS = {
  EmptyChatArt,
  PickChatArt,
  DeniedArt,
  FailedArt,
  NoBotsArt,
  NoMembersArt,
  NoNotificationsArt,
  NoResultsArt,
  NoDataArt,
  NoMachinesArt,
  NoGroupsArt,
  NoChangesArt,
  ComingSoonArt,
  UnsupportedArt,
  NoWorksArt,
  NoPluginsArt,
  NoSchedulesArt,
  NoKnowledgeArt,
  NoSecretsArt,
  NoTabsArt,
}
const SWATCHES = [
  'window-bg',
  'content-bg',
  'sidebar-bg',
  'label',
  'label-secondary',
  'label-tertiary',
  'separator',
  'accent',
  'accent-text',
  'focus-ring',
  'menu-highlight',
  'selection-inactive',
  'row-alt',
  'control-outline',
  'scrim',
  'bubble-in',
  'bubble-out',
  'system-red',
  'system-green',
  'system-orange',
  'brand-blue',
  'brand-amber',
  'brand-ink',
  'brand-pupil',
  'brand-blue-wash',
  'brand-amber-wash',
]

function IconGrid({ title, names }: { title: string; names: string[] }) {
  return (
    <>
      <h3 className="eyebrow">
        {title} · {names.length}
      </h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 4 }}>
        {names.map((name) => (
          <div
            key={name}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6,
              padding: '10px 4px',
            }}
          >
            <Icon name={name as IconName} size={24} />
            <span style={{ fontSize: 'var(--text-subheadline-size)', color: 'var(--label-secondary)' }}>
              {name}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

const QA_KINDS: FigureKind[] = ['gong', 'claude', 'codex', 'steps', 'kimi']
const QA_LODS = [
  { size: 18, label: '18px · micro' },
  { size: 32, label: '32px · bust' },
  { size: 44, label: '44px · full' },
  { size: 76, label: '76px · stage' },
] as const
const QA_MOODS: IpMood[] = ['online', 'running', 'offline', 'error']

/** Dual-theme visual QA matrix for IP 2.0 2D LOD, moods, click-to-poke stage, and composer perch. */
function Ip2dQaMatrix() {
  const [all25, setAll25] = useState(false)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {(['light', 'dark'] as const).map((theme) => (
        <div
          key={theme}
          data-theme={theme}
          style={{
            background: 'var(--window-bg)',
            color: 'var(--label)',
            padding: 12,
            borderRadius: 'var(--radius-menu)',
            boxShadow: 'var(--shadow-outline)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 'var(--text-callout-size)', fontWeight: 600 }}>
            {theme} · 4 档 LOD + 情绪态 + 趴框
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}>
            {QA_LODS.map(({ size, label }) => (
              <div key={size} style={{ display: 'grid', justifyItems: 'center', gap: 4 }}>
                <span style={{ borderRadius: size <= 64 ? '28%' : 18, overflow: 'hidden' }}>
                  <IpFigure
                    kind="claude"
                    size={size}
                    interactive={size > 64}
                    phaseSeed={`qa-${theme}-${size}`}
                  />
                </span>
                <span style={{ fontSize: 11, color: 'var(--label-secondary)' }}>{label}</span>
              </div>
            ))}
            {QA_MOODS.map((mood) => (
              <div key={mood} style={{ display: 'grid', justifyItems: 'center', gap: 4 }}>
                <span style={{ borderRadius: '28%', overflow: 'hidden' }}>
                  <IpFigure kind="gong" size={40} mood={mood} phaseSeed={`qa-m-${mood}`} />
                </span>
                <span style={{ fontSize: 11, color: 'var(--label-secondary)' }}>{mood}</span>
              </div>
            ))}
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, paddingBottom: 4 }}>
              {QA_KINDS.slice(0, 3).map((k) => (
                <IpPerch key={k} kind={k} mood="online" gaze={[0.25, 0.2]} width={42} />
              ))}
            </div>
          </div>
        </div>
      ))}
      <div>
        <Button size="small" onClick={() => setAll25((v) => !v)}>
          {all25 ? '收起全部 25 角色 LOD' : '展开全部 25 角色 × 4 档 LOD'}
        </Button>
      </div>
      {all25 ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: 8,
          }}
        >
          {FIGURE_KINDS.map((k) => (
            <div
              key={k}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: 8,
                borderRadius: 'var(--radius-field)',
                background: 'var(--content-bg)',
                border: '1px solid var(--separator)',
              }}
            >
              <span style={{ width: 68, fontSize: 11, color: 'var(--label-secondary)' }}>{k}</span>
              {[18, 28, 40].map((s) => (
                <span key={s} style={{ borderRadius: '28%', overflow: 'hidden' }}>
                  <IpFigure kind={k} size={s} phaseSeed={`all-${k}-${s}`} />
                </span>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 24 roles × 14 actions × 2 sizes is 672 animated figures: drawn on demand, not on every gallery load. */
function RoleMascots() {
  const [shown, setShown] = useState(false)
  if (!shown)
    return (
      <Button size="small" onClick={() => setShown(true)}>
        显示全部角色动作
      </Button>
    )
  return (
    <>
      <div
        style={{ display: 'flex', gap: 4, paddingLeft: 96, color: 'var(--label-secondary)', fontSize: 11 }}
      >
        {MASCOT_SCENES.map((a) => (
          <span key={a} style={{ width: 84, textAlign: 'center' }}>
            {a}
          </span>
        ))}
      </div>
      {(Object.keys(ROLES) as (keyof typeof ROLES)[])
        .filter((k): k is PersonaRole => k !== 'role-gong')
        .map((k) => (
          <div key={k} data-role-row={k} style={{ display: 'grid', gap: 2 }}>
            {[84, 32].map((size) => (
              <div key={size} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <span style={{ width: 92, fontSize: 12 }}>
                  {size === 84 ? `${ROLES[k].name} · ${ROLES[k].mix}` : ''}
                </span>
                {MASCOT_SCENES.map((a) => (
                  <span key={a} style={{ width: 84, display: 'grid', placeItems: 'center' }}>
                    <Mascot action={a} size={size} costume={roleCostume(k)} />
                  </span>
                ))}
              </div>
            ))}
          </div>
        ))}
    </>
  )
}

/** Pane tokens in all four themes and the full icon set (Pane originals vs glyphs drawn for this app). */
export function FoundationGallery() {
  return (
    <>
      <section className="gallery__section" data-testid="token-swatches">
        <h2 className="eyebrow">TOKENS · 4 THEMES</h2>
        {THEMES.map((theme) => (
          <div
            key={theme}
            data-theme={theme}
            style={{
              background: 'var(--window-bg)',
              color: 'var(--label)',
              padding: 12,
              borderRadius: 'var(--radius-menu)',
              boxShadow: 'var(--shadow-outline)',
            }}
          >
            <div style={{ fontSize: 'var(--text-callout-size)', fontWeight: 600, marginBottom: 8 }}>
              {theme}
            </div>
            <div
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(64px, 1fr))', gap: 8 }}
            >
              {SWATCHES.map((token) => (
                <div key={token} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span
                    style={{
                      height: 28,
                      borderRadius: 'var(--radius-field)',
                      background: `var(--${token})`,
                      boxShadow: 'var(--shadow-control)',
                    }}
                  />
                  <span style={{ fontSize: 'var(--text-footnote-size)', color: 'var(--label-secondary)' }}>
                    {token}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>

      <section className="gallery__section" data-testid="mascot-overview">
        <h2 className="eyebrow">MASCOT · 共字君</h2>
        {(['light', 'dark'] as const).map((theme) => (
          <div
            key={theme}
            data-theme={theme}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))',
              gap: 8,
              padding: 12,
              background: 'var(--window-bg)',
              borderRadius: 'var(--radius-menu)',
            }}
          >
            {MASCOT_SCENES.map((a) => (
              <div
                key={a}
                style={{ display: 'grid', justifyItems: 'center', gap: 4, color: 'var(--label-secondary)' }}
              >
                <Mascot action={a} size={104} />
                {a}
              </div>
            ))}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Mascot crop="head" size={32} />
              <Mascot crop="head" size={24} action="sleep" />
            </div>
          </div>
        ))}
      </section>

      <section className="gallery__section" data-testid="ip2d-qa-matrix">
        <h2 className="eyebrow">IP 2.0 2D · 4 档 LOD / 情绪态 / 趴框验收矩阵</h2>
        <Ip2dQaMatrix />
      </section>

      <section className="gallery__section" data-testid="role-overview">
        <h2 className="eyebrow">BOT ROLES · 静态 / 运行中</h2>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12 }}
        >
          {Object.entries(ROLES).map(([k, r]) => (
            <div key={k} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <img
                src={avatarSrc(k as keyof typeof ROLES)}
                alt=""
                width={48}
                style={{ borderRadius: '28%' }}
              />
              <img
                src={avatarSrc(k as keyof typeof ROLES, true)}
                alt=""
                width={48}
                style={{ borderRadius: '28%' }}
              />
              <div>
                <b>{r.name}</b> · {r.mix}
                <div style={{ fontSize: 'var(--text-footnote-size)', color: 'var(--label-secondary)' }}>
                  {r.line}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="gallery__section" data-testid="role-mascots">
        <h2 className="eyebrow">ROLE MASCOTS · 对话界面动作（84px / 32px）</h2>
        <RoleMascots />
      </section>

      <section className="gallery__section" data-testid="art-overview">
        <h2 className="eyebrow">EMPTY STATE ART</h2>
        {(['light', 'dark'] as const).map((theme) => (
          <div
            key={theme}
            data-theme={theme}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))',
              gap: 8,
              padding: 12,
              background: 'var(--content-bg)',
              borderRadius: 'var(--radius-menu)',
            }}
          >
            {Object.entries(ARTS).map(([name, Art]) => (
              <div
                key={name}
                style={{ display: 'grid', justifyItems: 'center', color: 'var(--label-secondary)' }}
              >
                <div style={{ width: 160 }}>
                  <Art />
                </div>
                {name}
              </div>
            ))}
          </div>
        ))}
      </section>

      <section className="gallery__section" data-testid="icon-overview">
        <h2 className="eyebrow">
          ICONS · {Object.keys(PANE_PATHS).length + Object.keys(DRAWN_PATHS).length}
        </h2>
        <IconGrid title="PANE" names={Object.keys(PANE_PATHS)} />
        <IconGrid title="DRAWN" names={Object.keys(DRAWN_PATHS)} />
      </section>
    </>
  )
}
