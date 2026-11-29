import { type RefObject, useEffect, useRef } from 'react'
import { type ControllerOptions, FactoryController } from './engine/controller'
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

/** The 3D campus: the engine adds its canvas here and keeps the DOM name plates above it. */
export function FactoryStage({ model, selected, controllerRef, theme, onPick, label, onUnavailable }: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const controller = useRef<FactoryController | null>(null)
  const latest = useRef({ onPick, label, onUnavailable, model, theme, controllerRef })
  latest.current = { onPick, label, onUnavailable, model, theme, controllerRef }

  useEffect(() => {
    const stage = stageRef.current
    const overlay = overlayRef.current
    if (!stage || !overlay) return
    let c: FactoryController
    try {
      c = new FactoryController(stage, overlay, {
        theme: latest.current.theme,
        onPick: (target) => latest.current.onPick(target),
        label: (target) => latest.current.label(target),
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

  useEffect(() => controller.current?.setModel(model), [model])
  useEffect(() => controller.current?.setTheme(theme), [theme])
  useEffect(() => {
    controller.current?.setSelected(selected)
    if (selected) controller.current?.focus(selected)
  }, [selected])

  return (
    <div ref={stageRef} className="factory__stage">
      <div ref={overlayRef} className="factory__plates" aria-hidden="true" />
    </div>
  )
}
