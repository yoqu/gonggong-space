import { useRef } from 'react'
import { useNavigate } from 'react-router'
import { useSession } from '../../app/session'
import { alertCount, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { SegmentedControl } from '../../ui'
import { type ShellMode, useShellMode } from './mode'
import { usePersonalStore } from './store'

/** Compact `个人 | 协作` mode switcher shared by PersonalSidebar and collab ShellBar. */
export function ModeSwitcher() {
  const navigate = useNavigate()
  const userId = useSession((s) => s.user?.id)
  const mode = useShellMode((s) => s.mode)
  const switchMode = useShellMode((s) => s.switchMode)
  const hasTask = usePersonalStore((s) => s.hasTask)
  const personalAlert = usePersonalStore((s) =>
    s.tasks.some((task) => task.unreadCompleted || task.status === 'awaiting'),
  )
  const collabAlert = useWorkspace((s) => s.notifCount > 0 || s.groups.some((g) => alertCount(g) > 0))
  const prevPersonal = useRef(personalAlert)
  const personalPop = useRef(false)
  if (personalAlert && !prevPersonal.current) personalPop.current = true
  else if (!personalAlert) personalPop.current = false
  prevPersonal.current = personalAlert

  const prevCollab = useRef(collabAlert)
  const collabPop = useRef(false)
  if (collabAlert && !prevCollab.current) collabPop.current = true
  else if (!collabAlert) collabPop.current = false
  prevCollab.current = collabAlert

  return (
    <div className="personal-mode-switch">
      <SegmentedControl<ShellMode>
        size="small"
        aria-label={t('切换个人与协作模式')}
        value={mode}
        onChange={(next) => switchMode(next, navigate, userId, { hasTask })}
        items={[
          {
            value: 'personal',
            label: (
              <span className="personal-mode-switch__label">
                <span>{t('个人')}</span>
                {mode === 'collab' && personalAlert ? (
                  <span
                    className="personal-mode-switch__dot"
                    data-pop={personalPop.current || undefined}
                    aria-hidden="true"
                  />
                ) : null}
              </span>
            ),
          },
          {
            value: 'collab',
            label: (
              <span className="personal-mode-switch__label">
                <span>{t('协作')}</span>
                {mode === 'personal' && collabAlert ? (
                  <span
                    className="personal-mode-switch__dot"
                    data-pop={collabPop.current || undefined}
                    aria-hidden="true"
                  />
                ) : null}
              </span>
            ),
          },
        ]}
      />
    </div>
  )
}
