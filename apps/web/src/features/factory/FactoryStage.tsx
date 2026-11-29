import { type RefObject, useEffect, useRef } from 'react'
import { type ControllerOptions, FactoryController } from './engine/controller'
import { layoutCampus, placeOf } from './engine/layout'
import type { FactoryModel } from './model'

interface Props extends Omit<ControllerOptions, 'onLost'> {
  model: FactoryModel
  /** Selection key: highlighted, and flown to whenever it changes. */
  selected: string | null
  /** The live controller, for camera commands of the page. */
  controllerRef?: RefObject<FactoryController | null>
  /** WebGL2 is missing, the scene failed to build, or the context was lost. */
  onUnavailable: () => void
}

function flyWhenPlaced(c: FactoryController | null, model: FactoryModel, pending: RefObject<string | null>) {
  const key = pending.current
  if (!c || !key || !placeOf(layoutCampus(model), key)) return
  pending.current = null
  c.focus(key)
}

/** The 3D campus: the engine adds its canvas here and keeps the DOM name plates above it. */
export function FactoryStage({ model, selected, controllerRef, theme, onPick, onUnavailable }: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const controller = useRef<FactoryController | null>(null)
  const latest = useRef({ onPick, onUnavailable, model, theme, controllerRef })
  latest.current = { onPick, onUnavailable, model, theme, controllerRef }
  /** A selection not yet flown to because its place isn't on the campus yet (e.g. restored before the runs load). */
  const unfocused = useRef<string | null>(null)

  useEffect(() => {
    const stage = stageRef.current
    const overlay = overlayRef.current
    if (!stage || !overlay) return
    let c: FactoryController
    try {
      c = new FactoryController(stage, overlay, {
        theme: latest.current.theme,
        onPick: (target) => latest.current.onPick(target),
        onLost: () => latest.current.onUnavailable(),
      })
    } catch (err) {
      console.warn('3D factory unavailable:', err)
      latest.current.onUnavailable()
      return
    }
    c.setModel(latest.current.model)
    controller.current = c
    const shared = latest.current.controllerRef
    if (shared) shared.current = c
    return () => {
      controller.current = null
      if (shared) shared.current = null
      c.dispose()
    }
  }, [])

  useEffect(() => {
    controller.current?.setModel(model)
    flyWhenPlaced(controller.current, model, unfocused)
  }, [model])
  useEffect(() => controller.current?.setTheme(theme), [theme])
  useEffect(() => {
    controller.current?.setSelected(selected)
    unfocused.current = selected
    flyWhenPlaced(controller.current, latest.current.model, unfocused)
  }, [selected])

  return (
    <div ref={stageRef} className="factory__stage">
      <div ref={overlayRef} className="factory__plates" aria-hidden="true" />
    </div>
  )
}
