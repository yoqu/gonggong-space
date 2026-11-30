import type { RefObject } from 'react'
import { t } from '../../i18n'
import { Button, Popover } from '../../ui'
import { stepText } from '../runs/mcp'
import type { FactoryController } from './engine/controller'
import type { FactoryModel } from './model'
import credits from './props/credits.json'
import { type FactorySelection, runSelection } from './selection'
import { latestFigure } from './summary'

const CREDITS = Object.values(credits)

/** The strip under the campus: the latest activity (a click flies to it) and, in 3D, the camera resets. */
export function FactoryStatusBar({
  model,
  onSelect,
  camera,
}: {
  model: FactoryModel
  onSelect: (s: FactorySelection) => void
  /** The 3D view's controller; null in the list. */
  camera: RefObject<FactoryController | null> | null
}) {
  const latest = latestFigure(model)
  const step = latest ? stepText(latest) : ''
  return (
    <footer className="factory-bar">
      {latest ? (
        <button
          type="button"
          key={`${latest.id}:${latest.lastActivityAt}`}
          className="factory-bar__latest"
          onClick={() => onSelect(runSelection(latest))}
        >
          <span className="factory-bar__pulse" />
          <span className="factory-bar__name">{latest.name}</span>
          {step ? <span className="factory-bar__step">{step}</span> : null}
        </button>
      ) : null}
      <span className="spacer" />
      {camera ? (
        <>
          <Button size="small" variant="plain" onClick={() => camera.current?.overview()}>
            {t('全景')}
          </Button>
          {model.lounge.length ? (
            <Button size="small" variant="plain" onClick={() => camera.current?.focus('lounge')}>
              {t('休闲区')}
            </Button>
          ) : null}
          {/* CC-BY models must name their authors where they are shown. */}
          {CREDITS.length ? (
            <Popover
              placement="top-end"
              width="min(300px, calc(100vw - 24px))"
              aria-label={t('署名')}
              trigger={
                <Button size="small" variant="plain">
                  {t('署名')}
                </Button>
              }
            >
              <ul className="factory-credits">
                {CREDITS.map((c) => (
                  <li key={c.url}>
                    <a href={c.url} target="_blank" rel="noreferrer">
                      {c.name.replace(/\s+/g, ' ')}
                    </a>{' '}
                    · {c.author} · {c.license}
                  </li>
                ))}
              </ul>
            </Popover>
          ) : null}
        </>
      ) : null}
    </footer>
  )
}
