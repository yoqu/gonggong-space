import type { RefObject } from 'react'
import { t } from '../../i18n'
import { Button } from '../../ui'
import { stepText } from '../runs/mcp'
import type { FactoryController } from './engine/controller'
import type { FactoryModel } from './model'
import { type FactorySelection, runSelection } from './selection'
import { latestFigure } from './summary'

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
        </>
      ) : null}
    </footer>
  )
}
