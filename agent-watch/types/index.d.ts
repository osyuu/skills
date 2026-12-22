/** What the full-window view shows; null while it was never opened. */
export type Detail =
  | { kind: 'agent'; agent: string }
  /** `agent` null: the unknown-source group. `change` null: the whole change, else one of them by position. */
  | { kind: 'file'; agent: string | null; path: string; change: number | null; page: number }

declare module 'claude-code' {
  interface PluginState {
    'agent-watch': {
      revision: number
      detail: Detail | null
      open: string[]
    }
  }
}
