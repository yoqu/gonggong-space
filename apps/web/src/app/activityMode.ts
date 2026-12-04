import { create } from 'zustand'

/** Whether the sidebar shows 动态 instead of the conversation list; 消息 on the NavRail switches back. */
export const useActivityMode = create<{ on: boolean; set: (on: boolean) => void }>()((set) => ({
  on: false,
  set: (on) => set({ on }),
}))
