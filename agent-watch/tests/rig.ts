import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { mock } from 'claude-code/testing'

import type { Entry } from '../hooks/model'
import type { Ending, Rig } from './scenarios'
import { MAIN, fold } from '../hooks/model'
import { DATA, ROOT, fakeWorld } from './fake-world'

export const SESSION = 'session-1'
export const LOG = `${DATA}/sessions/${SESSION}/log.jsonl`

/** Drives the whole plugin through its hooks, with the engine, git and the disk played by the test. */
export const pluginRig = async ($: Engine, on: On, setUp: (world: ReturnType<typeof fakeWorld>) => void = () => {}) => {
  const world = fakeWorld()
  world.files.set(`${ROOT}/main.txt`, 'first\nsecond\n')
  setUp(world)
  world.mount(on)
  const clock = mock.clock(on, { now: new Date(2026, 11, 22, 14, 30).getTime() })
  const bodies = new Map<string, () => Promise<unknown>>()
  const opened: { id: string; placement?: string }[] = []

  on('command.register', () => ({ value: { command: 'agent-watch' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: SESSION }))
  on('session.cwd', () => ({ value: ROOT }))
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', (_, e) => ({ model: 'm', agentId: e.description }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('tool.run', async (_, e) => (await bodies.get(e.tool_use_id)!()) as never)
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('classic.Stop', () => ({}))
  on('ui.open', (_, e) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })

  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.settle()

  let calls = 0
  const loop = (agent: string) => (agent === MAIN ? {} : { agentId: agent })
  const tick = async () => {
    await clock.settle()
    await clock.advance(1_000)
  }

  const rig: Rig & {
    raise: (agent: string, input: { tool: string } & Record<string, unknown>, body: () => Promise<unknown>) => Promise<unknown>
    observe: (agent: string, tool: string, input: Record<string, unknown>) => Promise<void>
  } = {
    write: async (path, text) => void world.files.set(`${ROOT}/${path}`, text),
    remove: async path => void world.files.delete(`${ROOT}/${path}`),
    commit: async () => {},
    raise: async (agent, input, body) => {
      const id = `call${(calls += 1)}`
      bodies.set(id, body)
      const answer = await $.tool.run({ tool_use_id: id, ...input, ...loop(agent) } as never)
      await $.classic.PostToolUse({ tool_name: input.tool, tool_input: input, tool_response: {}, tool_use_id: id, ...(agent !== MAIN && { agent_id: agent }) })
      return answer
    },
    observe: async (agent, tool, input) => {
      await $.classic.PostToolUse({ tool_name: tool, tool_input: input, tool_response: {}, tool_use_id: `call${(calls += 1)}`, ...(agent !== MAIN && { agent_id: agent }) })
      await tick()
    },
    bash: async (agent, command) => {
      let start = () => {}
      let finish = (_: unknown) => {}
      const started = new Promise<void>(done => (start = done))
      const over = new Promise(done => (finish = done))
      const answer = rig.raise(agent, { tool: 'Bash', command }, () => {
        start()
        return over
      })
      await started
      return {
        end: async ({ output = '', isReadOnly, backgroundTask, exitCode = 0 }: Ending = {}) => {
          const text = exitCode === 0 ? output : `Exit code ${exitCode}\n${output}`
          finish({
            ...(exitCode === 0 ? { result: { stdout: output, stderr: '', interrupted: false, ...(backgroundTask && { backgroundTaskId: backgroundTask }) } } : { result: text, isError: true }),
            text,
            ref: 1,
            ...(isReadOnly && { isReadOnly }),
          })
          await answer
          await tick()
        },
      }
    },
    edit: async (agent, path, text, during = async () => {}) => {
      const file = `${ROOT}/${path}`
      await rig.raise(agent, { tool: 'Write', file_path: file, content: text }, async () => {
        const original = world.files.get(file) ?? null
        world.files.set(file, text)
        await during()
        return { result: { type: original === null ? 'create' : 'update', filePath: file, content: text, originalFile: original, structuredPatch: [], userModified: false }, ref: 1 }
      })
      await tick()
    },
    stop: async tasks => {
      await $.classic.Stop({ stop_hook_active: false, background_tasks: tasks.map(id => ({ id, type: 'shell', status: 'running', description: '' })) })
      await tick()
    },
    finish: async (agent, answer) => {
      await $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...loop(agent) })
      await tick()
    },
    watch: async () => {
      await tick()
      return fold(entries())
    },
    stored: async () => world.stored(),
    setBroken: async value => {
      await tick()
      world.setBroken(value)
    },
  }
  const entries = () => (world.files.get(LOG) ?? '').trim().split('\n').flatMap(line => {
    try {
      return [JSON.parse(line) as Entry]
    } catch {
      return []
    }
  })

  return { ...rig, world, clock, opened, entries, tick }
}
