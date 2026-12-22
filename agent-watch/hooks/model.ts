/** The main conversation's id here; every other agent has the engine's own. */
export const MAIN = 'main'

export type TestOutcome = 'failed' | 'passed' | 'unknown'

/** What fixed rules read from a tool call. `unknown` is a command no rule recognised. */
export type Label =
  | { kind: 'read' }
  | { kind: 'test'; outcome: TestOutcome; failures?: number }
  | { kind: 'edit'; path: string }
  | { kind: 'did'; text: string }
  | { kind: 'unknown' }

export type AgentEntry = {
  kind: 'agent'
  at: number
  id: string
  name?: string
  status?: 'running' | 'ended'
  /** Works in a git worktree of its own. */
  isWorktree?: boolean
}
export type PromptEntry = { kind: 'prompt'; at: number; agent: string; text: string }
export type AnswerEntry = { kind: 'answer'; at: number; agent: string; text: string }
export type ActionEntry = {
  kind: 'action'
  id: string
  agent: string
  at: number
  end: number
  labels: Label[]
  /** Files the call named as read. */
  read?: string
  command?: string
  /** The command may hold a secret file's content, so its text was not kept. */
  isCommandWithheld?: true
  description?: string
  hasFailed?: true
  /** Skipped as read-only, but the engine did not confirm it: it may have written. */
  isUnconfirmed?: true
}

/** A file's content by its git hash; null where the file does not exist. */
export type Side = { oid: string; mode: string } | null

/** Why the content was not kept. `missing`: git no longer has it. */
export type Withheld = 'secret' | 'binary' | 'large' | 'missing'

/** Why a change has no author. */
export type Doubt = 'overlap' | 'background' | 'no-command' | 'unconfirmed' | 'after-edit'

export type ChangeEntry = {
  kind: 'change'
  at: number
  /** The tool call that made it, when one is known. */
  action?: string
  /** null: unknown source. */
  agent: string | null
  doubt?: Doubt
  /** Agents that ran while the change could have been made. */
  running?: string[]
  /** Calls skipped as read-only that were still running: one that proves unconfirmed voids `agent`. */
  readers?: string[]
  /** The git store that holds the contents. */
  store: string
  path: string
  place: 'project' | 'ignored' | 'outside'
  before: Side
  after: Side
  added: number
  removed: number
  withheld?: Withheld
}

/** `to` absent: not recovered yet. Written again with the same `id` once it is. */
export type GapEntry = { kind: 'gap'; id: string; at: number; to?: number; reason: string }

export type Entry = AgentEntry | PromptEntry | AnswerEntry | ActionEntry | ChangeEntry | GapEntry

/** Changes that each start from the content the one before ended with, so they join into one diff. */
export type Segment = { changes: ChangeEntry[]; store: string; before: Side; after: Side; withheld?: Withheld }

export type FileView = {
  path: string
  place: ChangeEntry['place']
  segments: Segment[]
  lastAt: number
  isSharedWithAgent: boolean
  isSharedWithUnknown: boolean
}

export type Line = { key: string; at: number; end: number; text: string; actions: ActionEntry[] }

export type AgentView = {
  id: string
  name: string
  isRunning: boolean
  isWorktree: boolean
  prompts: PromptEntry[]
  answer?: AnswerEntry
  files: FileView[]
  /** Files somebody unknown changed while this agent ran: it may be the one. */
  unknownNearby: number
  lines: Line[]
  facts: string[]
}

export type Watch = {
  agents: AgentView[]
  unknown: FileView[]
  gaps: GapEntry[]
  names: Map<string, string>
}

export const changesOf = (file: FileView) => file.segments.flatMap(segment => segment.changes)

const baseName = (path: string) => path.split('/').at(-1) ?? path

const plusMinus = (changes: ChangeEntry[]) =>
  changes
    .map(change => `${baseName(change.path)}${change.withheld ? '（不顯示內容）' : `（+${change.added} −${change.removed}）`}`)
    .join('、')

const segmentsOf = (changes: ChangeEntry[]): Segment[] => {
  const segments: Segment[] = []
  for (const change of changes) {
    const last = segments.at(-1)
    if (last && last.store === change.store && last.after?.oid === change.before?.oid) {
      last.changes.push(change)
      last.after = change.after
      if (change.withheld) last.withheld = change.withheld
    } else {
      segments.push({ changes: [change], store: change.store, before: change.before, after: change.after, ...(change.withheld && { withheld: change.withheld }) })
    }
  }
  return segments
}

const filesOf = (group: string | null, changes: ChangeEntry[]): FileView[] => {
  const paths = new Map<string, ChangeEntry[]>()
  for (const change of changes) {
    if (change.agent === group) paths.set(change.path, [...(paths.get(change.path) ?? []), change])
  }
  return [...paths]
    .map(([path, own]) => {
      const others = changes.filter(change => change.path === path && change.agent !== group)
      return {
        path,
        place: own.at(-1)!.place,
        segments: segmentsOf(own),
        lastAt: own.at(-1)!.at,
        isSharedWithAgent: others.some(change => change.agent !== null),
        isSharedWithUnknown: others.some(change => change.agent === null),
      }
    })
    .sort((a, b) => b.lastAt - a.lastAt)
}

const labelText = (label: Label): string => {
  switch (label.kind) {
    case 'read':
      return '看了資料'
    case 'edit':
      return `改了 ${baseName(label.path)}`
    case 'did':
      return label.text
    case 'unknown':
      return '執行了 1 個無法歸類的指令'
    case 'test':
      if (label.outcome === 'passed') return '跑了測試：通過'
      if (label.outcome === 'unknown') return '跑了測試：結果看不出來'
      return label.failures ? `跑了測試：失敗，${label.failures} 個沒過` : '跑了測試：失敗'
  }
}

const isOnly = (kind: Label['kind']) => (action: ActionEntry) => action.labels.length > 0 && action.labels.every(label => label.kind === kind)

const readText = (actions: ActionEntry[]) => {
  const names = [...new Set(actions.flatMap(action => (action.read === undefined ? [] : [baseName(action.read)])))]
  const others = actions.filter(action => action.read === undefined).length
  const files = names.length === 0 ? '' : `看了 ${names.length} 個檔案：${names.slice(0, 3).join('、')}${names.length > 3 ? '…' : ''}`
  if (others === 0) return files
  return files === '' ? `查了 ${others} 次資料` : `${files}；另外查了 ${others} 次資料`
}

const actionText = (action: ActionEntry, changes: ChangeEntry[]) => {
  const isEdit = action.labels.some(label => label.kind === 'edit')
  if (isEdit && action.hasFailed) return `${action.labels.map(labelText).join('、')}：失敗，沒有改到`
  if (isEdit && changes.length > 0) return `改了 ${plusMinus(changes)}`

  const labels = action.labels.length === 0 ? '執行了輔助指令（cd、echo、sleep 之類）' : action.labels.map(labelText).join('、')
  const failure = action.hasFailed && !action.labels.some(label => label.kind === 'test') ? '（失敗）' : ''
  return `${labels}${failure}${changes.length > 0 ? `，改了 ${plusMinus(changes)}` : ''}`
}

const linesOf = (actions: ActionEntry[], changes: ChangeEntry[]): Line[] => {
  const made = new Map<string, ChangeEntry[]>()
  for (const change of changes) {
    if (change.action !== undefined && change.agent !== null) made.set(change.action, [...(made.get(change.action) ?? []), change])
  }
  const mergers = [
    { fits: isOnly('read'), text: readText },
    { fits: isOnly('unknown'), text: (merged: ActionEntry[]) => `執行了 ${merged.length} 個無法歸類的指令` },
  ]
  const lines: (Line & { merger?: (typeof mergers)[number] })[] = []
  for (const action of actions) {
    const own = made.get(action.id) ?? []
    const merger = own.length === 0 && !action.hasFailed ? mergers.find(one => one.fits(action)) : undefined
    const last = lines.at(-1)
    if (merger && last?.merger === merger) {
      last.actions.push(action)
      last.end = Math.max(last.end, action.end)
      last.text = merger.text(last.actions)
    } else {
      const text = merger ? merger.text([action]) : actionText(action, own)
      lines.push({ key: action.id, at: action.at, end: action.end, text, actions: [action], ...(merger && { merger }) })
    }
  }
  return lines.map(({ merger: _, ...line }) => line)
}

/** What the record can say about tests, for the user to hold against the agent's summary. */
const factsOf = (agent: string, actions: ActionEntry[], changes: ChangeEntry[]): string[] => {
  const testOf = (action: ActionEntry) => action.labels.find(label => label.kind === 'test')
  const last = actions.findLast(action => testOf(action))
  const hasUnclassified = actions.some(action => action.labels.some(label => label.kind === 'unknown'))
  if (!last) return [hasUnclassified ? '沒有看到可辨識的測試執行（有無法歸類的指令）' : '這個 agent 沒有跑測試']

  const facts: string[] = []
  const test = testOf(last)!
  if (test.outcome === 'failed') facts.push(`最後一次測試失敗${test.failures ? `，${test.failures} 個沒過` : ''}`)
  if (test.outcome === 'unknown') facts.push('最後一次測試的結果看不出來')
  if (test.outcome === 'passed') facts.push('最後一次測試通過')

  const afterTest = last.labels.slice(last.labels.indexOf(test) + 1).some(label => label.kind !== 'read')
  const isLater = (change: ChangeEntry) => (change.action === last.id ? afterTest : change.at > last.end)
  const later = new Set(changes.filter(change => change.agent === agent && isLater(change)).map(change => change.path))
  if (later.size > 0) facts.push(`最後一次測試之後又改了 ${later.size} 個檔案，沒有重跑`)
  if (changes.some(change => change.agent === null && change.running?.includes(agent) && isLater(change))) {
    facts.push('最後一次測試之後還有來源不明的改動')
  }
  return facts
}

export const fold = (entries: readonly Entry[]): Watch => {
  const agents = new Map<string, { entry: AgentEntry; prompts: PromptEntry[]; answer?: AnswerEntry; actions: ActionEntry[] }>()
  const gaps = new Map<string, GapEntry>()
  const recorded: ChangeEntry[] = []
  const unconfirmed = new Set<string>()
  const agentOf = (id: string) => {
    const found = agents.get(id) ?? { entry: { kind: 'agent', at: 0, id }, prompts: [], actions: [] }
    agents.set(id, found)
    return found
  }

  for (const entry of entries) {
    if (entry.kind === 'agent') agentOf(entry.id).entry = { ...agentOf(entry.id).entry, ...entry }
    else if (entry.kind === 'prompt') agentOf(entry.agent).prompts.push(entry)
    else if (entry.kind === 'answer') agentOf(entry.agent).answer = entry
    else if (entry.kind === 'action') {
      agentOf(entry.agent).actions.push(entry)
      if (entry.isUnconfirmed) unconfirmed.add(entry.id)
    } else if (entry.kind === 'change') {
      recorded.push(entry)
      if (entry.agent !== null) agentOf(entry.agent)
    } else gaps.set(entry.id, { ...gaps.get(entry.id), ...entry })
  }

  const changes = recorded.map(change =>
    change.readers?.some(id => unconfirmed.has(id)) ? { ...change, agent: null, doubt: 'unconfirmed' as const } : change,
  )
  const views = [...agents.values()].map(({ entry, prompts, answer, actions }): AgentView => {
    const ordered = actions.toSorted((a, b) => a.at - b.at)
    const files = filesOf(entry.id, changes)
    const unknownNearby = new Set(changes.filter(change => change.agent === null && change.running?.includes(entry.id)).map(change => change.path)).size
    return {
      id: entry.id,
      name: entry.id === MAIN ? '主 agent' : `subagent：${entry.name ?? `沒有名字（${entry.id}）`}`,
      isRunning: entry.id === MAIN || entry.status !== 'ended',
      isWorktree: entry.isWorktree ?? false,
      prompts,
      ...(answer && { answer }),
      files,
      unknownNearby,
      lines: linesOf(ordered, changes),
      facts: [
        files.length > 0 ? `改了 ${files.length} 個檔案` : '沒有檔案改動',
        ...(unknownNearby > 0 ? [`它在跑的時候有 ${unknownNearby} 個檔案被改，來源不明，可能是它也可能不是`] : []),
        ...factsOf(entry.id, ordered, changes),
      ],
    }
  })

  return {
    agents: [...views.filter(view => view.isRunning), ...views.filter(view => !view.isRunning)],
    unknown: filesOf(null, changes),
    gaps: [...gaps.values()].sort((a, b) => a.at - b.at),
    names: new Map(views.map(view => [view.id, view.name])),
  }
}
