/** `task` null: changes nobody is known to have made. */
export type FileTab = { kind: 'file'; task: string | null; path: string; page: number; isProcess?: boolean }
export type Tab = FileTab | { kind: 'test'; task: string }

/** The tabs inside the one pane. `shown` null: the list. */
export type View = { tabs: Tab[]; shown: string | null }

declare module 'claude-code' {
  interface PluginState {
    'osyuu-harness': {
      revision: number
      view: View
      /** By tab id: the time of the last change a person has had on screen. */
      seen: Record<string, number>
      open: string[]
    }
  }
}
