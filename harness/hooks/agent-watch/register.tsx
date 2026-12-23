import { atom, read, update } from 'claude-code'
import type { ModelCompleteRequest, ModelCompleteResult, Register, ToolCallResult } from 'claude-code'

import type { Tab, View } from '../../types'
import type { Host } from './host'
import type { Log } from './log'
import type { ActionEntry, FileView, Side, TaskView, Watch } from './model'
import type { CommandEnd, EditContents, Recorder } from './recorder'
import type { Acts, Counts } from './view'
import { expire, openLog } from './log'
import { intentIn, intentRequest } from './intent'
import { MAIN, fold } from './model'
import { createRecorder } from './recorder'
import { count, diffText } from './snapshot'
import { LIST_ONLY, closed, fileOf, opened, standing, stepped, tabId, taskOf } from './tabs'
import { AgentDetail, FileDetail, FileList, TabStrip, TestDetail, partsOf } from './view'

const LIST = 'agent-watch'
/** From `commands/agent-watch.md`: `$.command.register` takes no colon. Typed while an agent works it waits for the end of the turn, the short name does not. */
const FULL_NAME = 'osyuu-harness:agent-watch'
/** Above the prompt a third of the screen shows only a few lines of a diff. */
const ROWS = 20
/** Tasks that wait for an intent when the pane opens late. */
const INTENTS_AT_ONCE = 10
const REDRAW_MS = 150
const READ_BYTES = 4 * 1024 * 1024
/** The engine's own words for an exit code; any other error means the command never finished by itself. */
const EXIT_CODE = /^(?:Error: )?Exit code (\d+)/
const SIGNALS = new Set(['130', '137', '143'])

const revision = atom({ plugin: 'osyuu-harness', key: 'revision' } as const, 0)
const view = atom({ plugin: 'osyuu-harness', key: 'view' } as const, LIST_ONLY)
const seen = atom({ plugin: 'osyuu-harness', key: 'seen' } as const, {})
const open = atom({ plugin: 'osyuu-harness', key: 'open' } as const, [])

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'ToolSearch', 'TaskOutput', 'TaskList', 'TaskGet', 'LSP'])
const TOOLS_SEEN_RUNNING = new Set(['Bash', 'Edit', 'Write', 'NotebookEdit'])

const fieldsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const textOf = (value: unknown) => (typeof value === 'string' ? value : undefined)

const commandEnd = (ran: ToolCallResult | undefined): CommandEnd => {
  if (!ran) return { output: '', hasFailed: true, isUnfinished: true, isReadOnly: false }
  if (ran.deny !== undefined) return { output: ran.deny, hasFailed: true, isUnfinished: true, isReadOnly: false }
  const isReadOnly = ran.isReadOnly === true
  if (ran.isError) {
    const output = ran.text ?? ''
    const code = EXIT_CODE.exec(output)?.[1]
    return { output, hasFailed: true, isUnfinished: code === undefined || SIGNALS.has(code), isReadOnly }
  }
  const { stdout, stderr, interrupted, backgroundTaskId } = fieldsOf(ran.result)
  const backgroundTask = textOf(backgroundTaskId)
  return {
    output: `${textOf(stdout) ?? ran.text ?? ''}\n${textOf(stderr) ?? ''}`,
    hasFailed: false,
    isUnfinished: interrupted === true || backgroundTask !== undefined,
    isReadOnly,
    ...(backgroundTask !== undefined && { backgroundTask }),
  }
}

/** The file's text before and after, from the tool's own record; undefined when the edit failed. */
const editContents = (tool: string, ran: ToolCallResult | undefined): EditContents | undefined => {
  if (!ran || ran.deny !== undefined || ran.isError) return undefined
  const result = fieldsOf(ran.result)
  if (tool === 'NotebookEdit') {
    if (textOf(result.error)) return undefined
    return { before: textOf(result.original_file), after: textOf(result.updated_file) }
  }
  const original = textOf(result.originalFile)
  if (tool === 'Write') return { before: original ?? (result.type === 'create' ? null : undefined), after: textOf(result.content) }

  const found = textOf(result.oldString) ?? ''
  const to = textOf(result.newString) ?? ''
  if (found === '') return { before: original || null, after: to }
  if (original === undefined) return { before: undefined, after: undefined }
  // As the tool does: deleting text up to the end of a line takes the line break too, and where one match ends a line, only such matches go.
  const from = to === '' && !found.endsWith('\n') && original.includes(`${found}\n`) ? `${found}\n` : found
  return { before: original, after: result.replaceAll === true ? original.replaceAll(from, () => to) : original.replace(from, () => to) }
}

const noteOf = (tool: string, input: unknown): Pick<ActionEntry, 'labels' | 'read'> => {
  const { file_path, description } = fieldsOf(input)
  if (tool === 'Read' && typeof file_path === 'string') return { labels: [{ kind: 'read' }], read: file_path }
  if (READ_TOOLS.has(tool)) return { labels: [{ kind: 'read' }] }
  if (tool.startsWith('mcp__') || tool === 'Monitor') return { labels: [{ kind: 'did', text: `用了工具 ${tool}`, mayTest: true }] }
  if (tool === 'Agent') return { labels: [{ kind: 'did', text: `派出 subagent：${textOf(description) ?? ''}` }] }
  return { labels: [{ kind: 'did', text: `用了工具 ${tool}` }] }
}

export const register: Register = on => {
  let recorder: Recorder | undefined
  let log: Log | undefined
  let session = ''
  let projectDir = ''
  let isUnsaved = false
  let failure: string | undefined = '還沒開始'
  let host: Host | undefined
  let redraw = () => {}
  let ask: ((request: ModelCompleteRequest) => Promise<ModelCompleteResult>) | undefined
  const asked = new Set<string>()
  let folded: { size: number; watch: Watch } | undefined
  const diffs = new Map<string, Promise<string>>()
  const tallies = new Map<string, Promise<Counts>>()

  const begin = async (world: Host, data: string, id: string, cwd: string) => {
    const last = recorder
    const isNewSession = id !== session
    session = id
    projectDir = cwd
    try {
      const folder = `${data}/sessions/${id}`
      const made = await world.run(['mkdir', '-p', '-m', '700', folder])
      if (made.exitCode !== 0) throw new Error(made.stderr)
      const loaded = await openLog(world, folder, error => {
        isUnsaved = error !== undefined
        redraw()
      })
      // The last recorder goes on until this moment, or a call that ended meanwhile would be handed on as under way.
      recorder = createRecorder(world, loaded, folder, cwd, isNewSession ? last?.legacy() : undefined)
      log = loaded
      folded = undefined
      failure = undefined
      await recorder.start(cwd)
      if (loaded.brokenLines > 0) await recorder.lose(`有 ${loaded.brokenLines} 筆紀錄讀不出來`)
      void expire(world, `${data}/sessions`, id).catch(() => undefined)
    } catch (error) {
      if (recorder === last) recorder = undefined
      failure = error instanceof Error ? error.message : String(error)
    }
    redraw()
  }

  /** The recorder's own trouble never reaches the agent: it becomes a gap the pane shows. */
  const attempt = async (step: (recorder: Recorder) => Promise<unknown> | void) => {
    if (!recorder) return
    const current = recorder
    try {
      await step(current)
    } catch (error) {
      await current.lose(error instanceof Error ? error.message : String(error)).catch(() => undefined)
    }
  }

  on('session.start', async ($, e, next) => {
    let isDue = false
    redraw = () => {
      if (isDue) return
      isDue = true
      $.clock.after(REDRAW_MS, () => {
        isDue = false
        void update($, revision, n => n + 1)
      })
    }
    const world: Host = {
      run: (argv, init) => $.process.run(argv, init),
      read: async path => {
        const { size } = await $.fs.stat(path)
        const bytes = new Uint8Array(size)
        for (let offset = 0; offset < size; offset += READ_BYTES) {
          const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: Math.min(READ_BYTES, size - offset) })
          bytes.set(Uint8Array.from(atob(base64), char => char.charCodeAt(0)), offset)
        }
        return new TextDecoder().decode(bytes)
      },
      exists: path => $.fs.exists(path),
      list: async path => (await $.fs.list(path)).map(({ name, kind }) => ({ name, isDir: kind === 'dir' })),
      modifiedAt: async path => (await $.fs.stat(path)).mtimeMs,
      realPath: async path => (await $.fs.stat(path, { resolve: true }).catch(() => undefined))?.realPath,
      agents: async () => (await $.agent.list()).map(({ id, description, type, status }) => ({ id, name: description || type, isRunning: status === 'running' || status === 'waiting' || status === 'pending' })),
      now: () => $.clock.now(),
      sleep: ms => $.clock.sleep(ms),
    }
    host = world
    ask = request => $.model.complete(request)
    try {
      await $.command.register({ name: LIST, description: '看每個 agent 改了哪些檔案', immediate: true })
      const { CLAUDE_PLUGIN_DATA: data } = await $.process.hookEnv()
      if (!data) throw new Error('CLAUDE_PLUGIN_DATA 沒有設定')
      await begin(world, data, await $.session.id(), e.cwd)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await attempt(current => Promise.race([current.settled(), $.clock.sleep(Math.min(1_000, next.budget.remainingMs / 2))]))
    return next(e)
  })

  on('command.run', { command: [LIST, FULL_NAME] }, async $ => {
    const pane = await $.ui.open({ id: LIST, title: 'Agent 改動', rows: ROWS })
    void tellIntents()
    return pane.isPlaced ? {} : { text: `沒辦法開啟面板：${pane.reason}`, isTextDisplayOnly: true }
  })

  on('prompt.submit', async ($, e, next) => {
    // `/clear` moves to a new session id and raises no `session.start`.
    const id = await $.session.id()
    if (host && session !== '' && id !== session) {
      const { CLAUDE_PLUGIN_DATA: data } = await $.process.hookEnv()
      if (data) await begin(host, data, id, projectDir)
    }
    const isNotice = e.origin.kind === 'task-notification'
    // A Monitor's events come the same way while it runs on; only an end has a status.
    const task = isNotice && e.text.includes('<status>') ? /<task-id>([^<]+)<\/task-id>/.exec(e.text)?.[1] : undefined
    await attempt(async current => {
      if (task !== undefined) await current.endBackground(task)
      else if (!isNotice && !e.isMeta) await current.prompt(MAIN, e.text)
    })
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    await attempt(current => current.meet(e.agentId ?? MAIN))
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    await attempt(current => current.endAgent(e.agentId ?? MAIN, e.answer))
    // They cost a little, so only somebody who looks pays for them.
    if ((await $.ui.panes()).some(pane => pane.id === LIST)) void tellIntents()
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const id = spawned.deny === undefined ? spawned.agentId : undefined
    if (id !== undefined) {
      await attempt(async current => {
        await current.beginAgent(id, e.description)
        await current.prompt(id, e.prompt)
      })
    }
    return spawned
  })

  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    const call = {
      id: e.tool_use_id,
      agent: e.agentId ?? MAIN,
      at: await $.clock.now(),
      cwd: await $.session.cwd(),
      command: e.command,
      ...(e.description !== undefined && { description: e.description }),
    }
    await attempt(current => current.beginCommand(call))
    redraw()
    let ran: ToolCallResult<'Bash'> | undefined
    try {
      ran = await next(e)
      return ran
    } finally {
      await attempt(current => current.endCommand(call, commandEnd(ran)))
    }
  })

  // Spelled out: a hook that might match a web or MCP tool switches off part of how that tool runs.
  on('tool.run', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const call = { id: e.tool_use_id, agent: e.agentId ?? MAIN, at: await $.clock.now(), cwd: await $.session.cwd() }
    const file = e.tool === 'NotebookEdit' ? e.notebook_path : e.file_path
    await attempt(current => current.beginEdit(call, file))
    let ran: ToolCallResult | undefined
    try {
      ran = await next(e)
      return ran
    } finally {
      await attempt(current => current.endEdit(call, file, editContents(e.tool, ran)))
    }
  })

  // `classic.PreToolUse` does not say whose call it is. A question about a call that is none has no id.
  on('tool.check', { tool: /^mcp__/ }, async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    if (id !== undefined && verdict.decision !== 'deny') await attempt(current => current.beginOpaque(id, e.agentId ?? MAIN))
    return verdict
  })

  // The one event that names a refused call, whoever refused it.
  on('classic.PostToolBatch', async ($, e, next) => {
    await attempt(async current => {
      for (const { tool_name, tool_use_id } of e.tool_calls) if (tool_name.startsWith('mcp__')) await current.endOpaque(tool_use_id)
    })
    return next(e)
  })

  type Ended = { tool_name: string; tool_use_id: string; tool_input: unknown; agent_id?: string; duration_ms?: number; cwd: string }
  const ended = async (e: Ended, now: number, result: { hasFailed: boolean; response?: unknown; error?: string }) => {
    await attempt(async current => {
      const agent = e.agent_id ?? MAIN
      // Its own hook belongs to the module before a reload, whose recorder no longer counts.
      if (e.tool_name === 'Bash' && current.isInherited(e.tool_use_id)) {
        const { command, description } = fieldsOf(e.tool_input)
        const ran = (result.hasFailed ? { isError: true, text: result.error } : { result: result.response }) as ToolCallResult
        await current.endCommand({ id: e.tool_use_id, agent, at: now - (e.duration_ms ?? 0), cwd: e.cwd, command: textOf(command) ?? '', ...(typeof description === 'string' && { description }) }, commandEnd(ran))
      }
      if (e.tool_name.startsWith('mcp__')) await current.endOpaque(e.tool_use_id)
      const task = e.tool_name === 'Monitor' ? textOf(fieldsOf(result.response).taskId) : undefined
      if (task !== undefined) await current.startBackground(task, now - (e.duration_ms ?? 0), textOf(fieldsOf(e.tool_input).command))
      if (TOOLS_SEEN_RUNNING.has(e.tool_name)) return current.settleEdit(e.tool_use_id)
      await current.note({ id: e.tool_use_id, agent, at: now - (e.duration_ms ?? 0) }, { ...noteOf(e.tool_name, e.tool_input), ...(result.hasFailed && { hasFailed: true as const }) })
    })
  }

  // `next` first: beneath it run the settings hooks, a formatter among them.
  on('classic.PostToolUse', async ($, e, next) => {
    const answer = await next(e)
    await ended(e, await $.clock.now(), { hasFailed: false, response: e.tool_response })
    return answer
  })

  on('classic.PostToolUseFailure', async ($, e, next) => {
    const answer = await next(e)
    await ended(e, await $.clock.now(), { hasFailed: true, error: e.error })
    return answer
  })

  on('classic.Stop', async ($, e, next) => {
    await attempt(current => e.background_tasks && current.setBackground(e.background_tasks))
    return next(e)
  })

  on('classic.SubagentStop', async ($, e, next) => {
    await attempt(current => e.background_tasks && current.setBackground(e.background_tasks))
    return next(e)
  })

  const watchNow = (): Watch => {
    const entries = log?.entries ?? []
    if (folded?.size !== entries.length) folded = { size: entries.length, watch: fold(entries) }
    return folded.watch
  }

  const once = <T,>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>) => {
    const found = cache.get(key) ?? make()
    cache.set(key, found)
    found.catch(() => cache.delete(key))
    return found
  }

  const pairKey = (store: string, before: Side, after: Side) => `${store} ${before?.oid} ${after?.oid}`

  const tallyOf = async (world: Host, file: FileView): Promise<Counts> => {
    const parts = await Promise.all(file.segments.map(({ changes, store, before, after }) =>
      changes.length === 1 ? changes[0]! : once(tallies, pairKey(store, before, after), () => count(world, { dir: store }, file.path, before, after)),
    ))
    return { added: parts.reduce((sum, part) => sum + part.added, 0), removed: parts.reduce((sum, part) => sum + part.removed, 0) }
  }

  const diffOf = (world: Host) => (store: string, before: Side, after: Side) => once(diffs, pairKey(store, before, after), () => diffText(world, store, before, after))

  const tellIntent = async (world: Host, into: Log, task: TaskView) => {
    if (asked.has(task.id) || !ask) return
    asked.add(task.id)
    try {
      const files = task.files.filter(file => file.place === 'project')
      const at = await world.now()
      const found = await Promise.all(files.map(async file => {
        const parts = await partsOf(file, diffOf(world))
        const diff = parts.flatMap(part => part.pages).join('')
        return { path: file.path.replace(`${projectDir}/`, ''), ...(diff !== '' && { diff }) }
      }))
      const reply = await ask(intentRequest(task, found))
      const text = reply.isAnswered ? intentIn(reply.text) : undefined
      if (reply.isAnswered || reply.reason === 'empty-reply') into.append({ kind: 'intent', at, task: task.id, ...(text !== undefined && { text }) })
    } catch {
      // The task keeps the words it was given with.
    } finally {
      asked.delete(task.id)
    }
  }
  const tellIntents = async () => {
    const [world, into] = [host, log]
    if (!world || !into) return
    await recorder?.settled().catch(() => undefined)
    const due = watchNow().tasks.filter(task => task.isIntentDue && !task.isRunning && task.files.some(file => file.place === 'project'))
    await Promise.all(due.slice(0, INTENTS_AT_ONCE).map(task => tellIntent(world, into, task)))
  }

  const status = () => ({ isGit: recorder?.isGit() ?? true, isUnsaved, hasBackground: recorder?.hasBackground() ?? false, ...(failure !== undefined && { failure }) })

  on('ui.render', { component: 'Pane', requestId: LIST }, async ($, e) => {
    await read($, revision)
    const watch = watchNow()
    const now = standing(await read($, view), watch)
    const keys = await read($, open)
    const kit = $.ui.resolve(e)

    /** What leaves the screen and what comes on it both count as seen. */
    const go = async (change: (from: View) => View) => {
      const next = change(now)
      const current = watchNow()
      const stamps = next.tabs.concat(now.tabs).flatMap(tab => {
        const [id, file] = [tabId(tab), fileOf(current, tab)]
        return file && (id === now.shown || id === next.shown) ? [[id, file.lastAt] as const] : []
      })
      if (stamps.length > 0) await update($, seen, all => ({ ...all, ...Object.fromEntries(stamps) }))
      await update($, view, () => next)
      if (next.shown === now.shown) return
      const isBack = next.shown === null && now.shown !== null
      await $.ui.scroll(isBack ? { in: LIST, to: { key: now.shown! } } : { in: LIST, to: 'start' }).catch(() => undefined)
    }
    const acts: Acts = {
      toggle: key => update($, open, all => (all.includes(key) ? all.filter(one => one !== key) : [...all, key])),
      show: tab => go(from => opened(from, tab)),
      step: tab => go(from => stepped(from, tab)),
      back: () => go(from => ({ ...from, shown: null })),
      close: id => go(from => closed(from, id)),
      turn: to => go(from => ({ ...from, tabs: from.tabs.map((tab): Tab => (tab.kind === 'file' && tabId(tab) === from.shown ? { ...tab, ...to } : tab)) })),
    }

    const bodyOf = async () => {
      const tab = now.tabs.find(one => tabId(one) === now.shown)
      const task = tab && taskOf(watch, tab)
      if (tab?.kind === 'test' && task?.failedTest) return TestDetail(kit, task, task.failedTest)
      const file = tab && fileOf(watch, tab)
      if (tab?.kind === 'file' && file && host) {
        const agent = tab.isProcess ? watch.agents.find(one => one.id === task?.agent) : undefined
        if (agent) return AgentDetail(kit, { watch, status: status(), agent, open: keys }, acts)
        return FileDetail(kit, { watch, tab, task, file, parts: await partsOf(file, diffOf(host)), projectDir }, acts)
      }
      const counts = new Map<FileView, Counts | undefined>()
      if (host) {
        const world = host
        const files = [...watch.tasks.flatMap(one => one.files), ...watch.unknown]
        await Promise.all(files.map(async one => counts.set(one, await tallyOf(world, one).catch(() => undefined))))
      }
      return FileList(kit, { watch, status: status(), open: keys, seen: await read($, seen), projectDir, countsOf: one => counts.get(one) }, acts)
    }

    const { Box } = kit
    // Of one height once a file is open, or going from file to file would move the whole screen.
    return (
      <Box flexDirection="column" {...(now.tabs.length > 0 && { minHeight: ROWS })}>
        {TabStrip(kit, now, acts)}
        {await bodyOf()}
      </Box>
    )
  })
}
