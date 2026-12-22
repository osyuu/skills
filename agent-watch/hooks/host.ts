export type RunResult = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean }
export type RunInit = { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }

/** What the recorder needs of the world. `$` may only be spelled at a call site, so it never travels itself. */
export type Host = {
  run: (argv: string[], init?: RunInit) => Promise<RunResult>
  read: (path: string) => Promise<string>
  exists: (path: string) => Promise<boolean>
  list: (path: string) => Promise<{ name: string; isDir: boolean }[]>
  modifiedAt: (path: string) => Promise<number>
  /** The path with every link resolved; undefined where it leads nowhere. */
  realPath: (path: string) => Promise<string | undefined>
  /** The subagents and teammates the engine knows now. */
  agents: () => Promise<{ id: string; name: string; isRunning: boolean }[]>
  now: () => Promise<number>
  sleep: (ms: number) => Promise<void>
}
