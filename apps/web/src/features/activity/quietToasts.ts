import { countsInBadge, notificationView } from '@gonggong/protocol'
import { useEffect } from 'react'
import { t } from '../../i18n'
import { realtime } from '../../lib/realtime'
import { toast } from '../../ui'
import { otherTeam } from '../teams/store'

/** Outcomes that add nothing to the 动态 badge still say so once, while the page is on screen. */
export function useQuietToasts() {
  useEffect(
    () =>
      realtime.subscribe((e) => {
        if (e.t !== 'notification.new' || document.hidden) return
        const n = e.notification
        if (countsInBadge(n.type) || otherTeam(n.teamId)) return
        const v = notificationView(n, t.text)
        toast({ type: 'info', title: v.label, message: v.text })
      }),
    [],
  )
}
