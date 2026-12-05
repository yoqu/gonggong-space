import { create } from 'zustand'

export type ActivityTab = 'all' | 'mentions' | 'threads' | 'later'

export interface ActivityTools {
  showBulk: boolean
  busy: boolean
  canReadAll: boolean
  canClearRead: boolean
  onReadAll?: () => void
  onClearRead?: () => void
}

/**
 * Messaging sidebar view state: 会话 vs 动态, active 动态 sub-tab, 未读 filter, and current 动态 bulk actions
 * so ShellBar stays mounted (keeping the tab thumb spring animation and keyboard focus intact).
 */
export const useActivityMode = create<{
  on: boolean
  tab: ActivityTab
  onlyUnread: boolean
  tools: ActivityTools | null
  set: (on: boolean) => void
  openTab: (tab: ActivityTab) => void
  setTab: (tab: ActivityTab) => void
  setOnlyUnread: (v: boolean) => void
  setTools: (tools: ActivityTools | null) => void
}>()((set) => ({
  on: false,
  tab: 'all',
  onlyUnread: false,
  tools: null,
  set: (on) => set({ on }),
  openTab: (tab) => set({ on: true, tab }),
  setTab: (tab) => set({ tab }),
  setOnlyUnread: (onlyUnread) => set({ onlyUnread }),
  setTools: (tools) => set({ tools }),
}))
