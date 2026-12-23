/** The main conversation's id here; every other agent has the engine's own. */
export const MAIN = 'main'

export type TestOutcome = 'failed' | 'passed' | 'unknown'

/** What fixed rules read from a tool call. `unknown` is a command no rule recognised. */
export type Label =
  | { kind: 'read' }
  /** `isExitHidden`: only its summary says that it passed. `isExitClean`: it ended cleanly, and how its runner reports is not known. */
  | { kind: 'test'; outcome: TestOutcome; failures?: number; isExitHidden?: true; isExitClean?: true }
  | { kind: 'edit'; path: string }
  /** `mayTest`: tests may have run inside it, and nothing says so. `keepsFiles`: it changes no file itself. */
  | { kind: 'did'; text: string; mayTest?: true; keepsFiles?: true }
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
  /** The command may hold a secret file's content, so its text was not kept. `unchecked`: not all it names could be looked at. */
  isCommandWithheld?: true | 'unchecked'
  description?: string
  hasFailed?: true
  /** The tests its output names as failed. */
  failedTests?: string[]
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

/**
 * A process that may go on writing after its call returned, or a call (`call:` and its id) while it is under way.
 * Kept so that a reload or `/clear` does not forget it.
 */
export type BackgroundEntry = { kind: 'background'; at: number; id: string; hasEnded?: true; process?: string } & Reach
/**
 * Where it may write: the work trees it started in and those its command names. No command: anywhere. `agent`: whose call it is, where that is known.
 * `groups`: the process groups a command left running; it is over once the system lists none of them.
 * `since`, `mayDetach`: when a background task began, and that its text says it may leave a process behind.
 */
export type Reach = { agent?: string; command?: string; roots?: string[]; groups?: number[]; since?: number; mayDetach?: true }

/** One call to the small model for a task's one-line intent. `text` absent: it answered nothing usable, and is not asked again. */
export type IntentEntry = { kind: 'intent'; at: number; task: string; text?: string }

export type Entry = IntentEntry | BackgroundEntry | AgentEntry | PromptEntry | AnswerEntry | ActionEntry | ChangeEntry | GapEntry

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

/** What an agent did for one prompt: here what a commit is to an IDE. */
export type TaskView = {
  id: string
  agent: string
  /** Its intent in one line; until a model has written one, what it was asked. */
  title: string
  isIntent: boolean
  /** The intent was written before the last of its changes, or never. */
  isIntentDue: boolean
  prompt?: string
  answer?: string
  files: FileView[]
  isRunning: boolean
  /** Its last test run failed, and no run after it, whoever made it, passed: a test is often made to fail once on purpose. */
  failedTest?: ActionEntry
  lastAt: number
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
  /** What to say where no change is recorded. */
  noChange: string
  lines: Line[]
  facts: string[]
}

export type Watch = {
  agents: AgentView[]
  /** Running ones first, then the latest. */
  tasks: TaskView[]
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
      if (label.outcome === 'passed') return label.isExitHidden ? '跑了測試：摘要顯示通過，看不到結束碼' : '跑了測試：通過'
      if (label.outcome === 'unknown') return label.isExitClean ? '跑了測試：指令正常結束，但看不出測試結果' : '跑了測試：結果看不出來'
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
  const testOf = (action: ActionEntry) => action.labels.findLast(label => label.kind === 'test')
  const last = actions.findLast(action => testOf(action))
  const hasUnclassified = actions.some(action => action.labels.some(label => label.kind === 'unknown'))
  const mayHaveTested = actions.some(action => action.labels.some(label => label.kind === 'did' && label.mayTest))
  if (!last) {
    if (hasUnclassified) return ['沒有看到可辨識的測試執行（有無法歸類的指令）']
    return [mayHaveTested ? '沒有看到可辨識的測試執行（有些指令或外部工具可能跑了測試）' : '這個 agent 沒有跑測試']
  }

  const facts: string[] = []
  const test = testOf(last)!
  const after = last.labels.slice(last.labels.lastIndexOf(test) + 1)
  // Calls overlap: one that began before the run may have ended after it.
  const at = actions.indexOf(last)
  const later = actions.filter((action, n) => n > at || (n < at && action.end > last.end))
  const mayBeRerun = [...after, ...later.flatMap(action => action.labels)].some(label => label.kind === 'unknown' || (label.kind === 'did' && label.mayTest))
  const name = mayBeRerun ? '最後一次認得出的測試' : '最後一次測試'
  const doubt = mayBeRerun ? '，之後有指令或工具看不出是不是測試' : ''
  const countText = (label: typeof test) => (label.failures ? `，${label.failures} 個沒過` : '')
  if (test.outcome === 'failed') facts.push(`${name}失敗${countText(test)}${doubt}`)
  if (test.outcome === 'passed') facts.push(`${name}${test.isExitHidden ? '的摘要顯示通過，但看不到結束碼' : '通過'}${doubt}`)
  if (test.outcome === 'unknown') {
    facts.push(`${name}的${test.isExitClean ? '指令正常結束，但看不出測試結果' : '結果看不出來'}${doubt}`)
    const known = actions.map(testOf).findLast(label => label && label.outcome !== 'unknown')
    if (known?.outcome === 'failed') facts.push(`在那之前，最後一次看得出結果的測試失敗${countText(known)}`)
  }

  const isLater = (change: ChangeEntry) => change.action !== last.id && change.at > last.end
  const changed = new Set(changes.filter(change => change.agent === agent && isLater(change)).map(change => change.path))
  if (changed.size > 0) facts.push(`${name}之後又改了 ${changed.size} 個檔案${mayBeRerun ? '' : '，沒有重跑'}`)
  // One command's changes are compared once, at its end, so which of them came after its test is not known.
  const mayWrite = after.some(label => label.kind !== 'read' && !(label.kind === 'did' && label.keepsFiles))
  if (mayWrite && changes.some(change => change.agent === agent && change.action === last.id)) {
    facts.push(`跑${name}的那個指令還有別的步驟，它改的檔案可能有些在測試之後`)
  }
  if (changes.some(change => change.agent === null && change.running?.includes(agent) && isLater(change))) {
    facts.push(`${name}之後還有檔案被改，不確定是誰改的`)
  }
  return facts
}

const TITLE_CHARS = 40

/** The first line of a prompt that says something: a paste comes in tags. */
const headOf = (prompt: string) => prompt.replace(/<\/?[a-z_]+(?: [^<>]*)?>/g, '').split('\n').map(line => line.trim()).find(line => line !== '') ?? ''

const outcomeOf = (action: ActionEntry) => action.labels.findLast(label => label.kind === 'test')?.outcome

type Agent = { entry: AgentEntry; prompts: PromptEntry[]; answers: AnswerEntry[]; actions: ActionEntry[] }

const tasksOf = ({ entry, prompts, answers, actions }: Agent, changes: ChangeEntry[], intents: Map<string, IntentEntry>, passedAt: number): TaskView[] => {
  const starts = prompts.length === 0 ? [-Infinity] : [-Infinity, ...prompts.slice(1).map(prompt => prompt.at)]
  return starts.flatMap((from, n) => {
    const isWithin = ({ at }: { at: number }) => at >= from && at < (starts[n + 1] ?? Infinity)
    const id = `${entry.id}:${n}`
    const files = filesOf(entry.id, changes.filter(change => change.agent !== entry.id || isWithin(change)))
    const answer = answers.findLast(isWithin)
    const isLast = n === starts.length - 1
    const prompt = prompts[n]
    const isRunning = isLast && (entry.id === MAIN ? prompt !== undefined && answer === undefined : entry.status !== 'ended')
    const tested = actions.filter(isWithin).findLast(action => action.labels.some(label => label.kind === 'test'))
    const failedTest = tested !== undefined && tested.at > passedAt && outcomeOf(tested) === 'failed' ? tested : undefined
    if (files.length === 0 && !isRunning && !failedTest) return []
    const lastAt = Math.max(files[0]?.lastAt ?? 0, prompt?.at ?? entry.at)
    const intent = intents.get(id)
    return [{
      id,
      agent: entry.id,
      title: intent?.text ?? ((entry.id !== MAIN && n === 0 && entry.name) || headOf(prompt?.text ?? '') || '沒有記錄到任務').replace(new RegExp(`^(.{${TITLE_CHARS}}).+$`, 'su'), '$1…'),
      isIntent: intent?.text !== undefined,
      isIntentDue: files.length > 0 && !(intent && intent.at >= files[0]!.lastAt),
      ...(prompt && { prompt: prompt.text }),
      ...(answer && { answer: answer.text }),
      files,
      isRunning,
      ...(failedTest && { failedTest }),
      lastAt,
    }]
  })
}

export const fold = (entries: readonly Entry[]): Watch => {
  const agents = new Map<string, { from: number; entry: AgentEntry; prompts: PromptEntry[]; answers: AnswerEntry[]; actions: ActionEntry[] }>()
  const intents: IntentEntry[] = []
  const gaps = new Map<string, GapEntry>()
  const recorded: ChangeEntry[] = []
  const unconfirmed = new Set<string>()
  const agentOf = (id: string, at: number) => {
    const found = agents.get(id) ?? { from: at, entry: { kind: 'agent', at, id }, prompts: [], answers: [], actions: [] }
    found.from = Math.min(found.from, at)
    agents.set(id, found)
    return found
  }

  for (const entry of entries) {
    if (entry.kind === 'agent') {
      const found = agentOf(entry.id, entry.at)
      found.entry = { ...found.entry, ...entry }
    } else if (entry.kind === 'prompt') agentOf(entry.agent, entry.at).prompts.push(entry)
    else if (entry.kind === 'answer') agentOf(entry.agent, entry.at).answers.push(entry)
    else if (entry.kind === 'intent') intents.push(entry)
    else if (entry.kind === 'action') {
      agentOf(entry.agent, entry.at).actions.push(entry)
      if (entry.isUnconfirmed) unconfirmed.add(entry.id)
    } else if (entry.kind === 'change') {
      recorded.push(entry)
      if (entry.agent !== null) agentOf(entry.agent, entry.at)
    } else if (entry.kind === 'gap') gaps.set(entry.id, { ...gaps.get(entry.id), ...entry })
  }

  const changes = recorded.map(change =>
    change.readers?.some(id => unconfirmed.has(id)) ? { ...change, agent: null, doubt: 'unconfirmed' as const } : change,
  )
  const views = [...agents.values()].map(({ from, entry, prompts, answers, actions }): AgentView => {
    const answer = answers.at(-1)
    const ordered = actions.toSorted((a, b) => a.at - b.at)
    const files = filesOf(entry.id, changes)
    const unknownNearby = new Set(changes.filter(change => change.agent === null && change.running?.includes(entry.id)).map(change => change.path)).size
    const isRunning = entry.id === MAIN || entry.status !== 'ended'
    const hasGap = [...gaps.values()].some(gap => (gap.to ?? Infinity) > from && (isRunning || gap.at < entry.at))
    const noChange = hasGap ? '沒有記錄到改動，但紀錄可能有漏' : '沒有檔案改動'
    return {
      id: entry.id,
      name: entry.id === MAIN ? '主 agent' : `subagent：${entry.name ?? `沒有名字（${entry.id}）`}`,
      isRunning,
      isWorktree: entry.isWorktree ?? false,
      prompts,
      ...(answer && { answer }),
      files,
      unknownNearby,
      noChange,
      lines: linesOf(ordered, changes),
      facts: [
        files.length > 0 ? `改了 ${files.length} 個檔案` : noChange,
        ...(unknownNearby > 0 ? [`它在跑的時候有 ${unknownNearby} 個檔案被改，不確定是不是它改的`] : []),
        ...factsOf(entry.id, ordered, changes),
      ],
    }
  })

  const lastIntents = new Map(intents.map(intent => [intent.task, intent]))
  const passedAt = entries.reduce((last, entry) => (entry.kind === 'action' && outcomeOf(entry) === 'passed' ? Math.max(last, entry.at) : last), -Infinity)
  const tasks = [...agents.values()].flatMap(agent => tasksOf(agent, changes, lastIntents, passedAt)).sort((a, b) => Number(b.isRunning) - Number(a.isRunning) || b.lastAt - a.lastAt)
  return {
    tasks,
    agents: [...views.filter(view => view.isRunning), ...views.filter(view => !view.isRunning)],
    unknown: filesOf(null, changes),
    gaps: [...gaps.values()].sort((a, b) => a.at - b.at),
    names: new Map(views.map(view => [view.id, view.name])),
  }
}
