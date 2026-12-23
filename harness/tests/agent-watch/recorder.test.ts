import { expect, test } from 'claude-code/testing'

import { MAIN, changesOf } from '../../hooks/agent-watch/model'
import { DATA, ROOT } from './fake-world'
import { LOG, SESSION, pluginRig } from './rig'
import { scenarios } from './scenarios'

for (const { name, run } of scenarios) test(name, async ($, on) => run(await pluginRig($, on)))

test("the tool's result comes back untouched while the recorder cannot work", async ($, on) => {
  const rig = await pluginRig($, on)
  await rig.setBroken(true)
  let runs = 0
  const answer = { result: { stdout: 'out', stderr: '', interrupted: false }, text: 'out', ref: 7 }
  const got = await rig.raise('a', { tool: 'Bash', command: 'sh a.sh' }, async () => {
    runs += 1
    return answer
  })
  expect(got).toEqual(answer)
  expect(runs).toBe(1)
  expect((await rig.watch()).gaps).toHaveLength(1)
})

test('a recorder that hangs lets the tool run after five seconds and opens a gap', async ($, on) => {
  let release = () => {}
  const hung = new Promise<void>(done => (release = done))
  let isHanging = false
  const rig = await pluginRig($, on, world => {
    world.setDelay(async argv => {
      if (isHanging && argv[3] === 'scan') await hung
    })
  })
  isHanging = true
  let hasRun = false
  const answer = rig.raise('a', { tool: 'Bash', command: 'sh a.sh' }, async () => {
    hasRun = true
    return { result: { stdout: '', stderr: '', interrupted: false }, ref: 1 }
  })
  await rig.clock.advance(4_000)
  expect(hasRun).toBe(false)
  await rig.clock.advance(1_500)
  expect(hasRun).toBe(true)
  release()
  await answer
  const watch = await rig.watch()
  expect(watch.gaps).toHaveLength(1)
  // The late snapshot belongs to the time before the gap, so it must not be what closes it.
  expect(watch.gaps[0]!.to!).toBeGreaterThan(watch.gaps[0]!.at)
  expect(watch.unknown).toHaveLength(0)
})

test('an MCP tool at work makes another agent\'s changes unknown', async ($, on) => {
  const rig = await pluginRig($, on)
  const command = await rig.bash('b', 'sh b.sh')
  await $.tool.call({ tool: 'mcp__ide__format', agentId: 'a' } as never)
  await rig.write('who.txt', '?\n')
  await command.end()
  const { unknown } = await rig.watch()
  expect(unknown.map(file => file.segments[0]!.changes[0]!.doubt)).toEqual(['background'])
})

for (const [how, isNamed] of [['is refused', true], ['is still under way when its agent ends', false]] as const) {
  test(`an MCP call that ${how} is over, while the main agent works on`, async ($, on) => {
    const begun: string[] = []
    on('tool.check', (_, e) => {
      begun.push(e.tool_use_id!)
      return { decision: 'ask' }
    })
    on('classic.PermissionRequest', () => ({ decision: { behavior: 'deny' } }))
    on('classic.PostToolBatch', () => ({}))
    const rig = await pluginRig($, on)
    const write = async (name: string) => {
      const command = await rig.bash('b', 'sh b.sh')
      await rig.write(name, 'x\n')
      await command.end()
    }
    await (await rig.bash(MAIN, 'ls')).end({ isReadOnly: true })
    await $.tool.call({ tool: 'mcp__ide__format', agentId: 'a' } as never)
    await write('who.txt')
    if (isNamed) await $.classic.PostToolBatch({ tool_calls: [{ tool_name: 'mcp__ide__format', tool_input: {}, tool_use_id: begun[0]! }], agent_id: 'a' })
    else await rig.finish('a', 'done')
    await rig.tick()
    await write('mine.txt')
    const { agents, unknown } = await rig.watch()
    expect([agents.find(one => one.id === 'b')!.files, unknown].map(files => files.map(file => file.path))).toEqual([[`${ROOT}/mine.txt`], [`${ROOT}/who.txt`]])
  })
}

test('an MCP call a rule refuses never counts', async ($, on) => {
  on('tool.check', () => ({ decision: 'deny', reason: 'no' }))
  const rig = await pluginRig($, on)
  await $.tool.call({ tool: 'mcp__ide__format', agentId: 'a' } as never)
  const command = await rig.bash('b', 'sh b.sh')
  await rig.write('mine.txt', 'x\n')
  await command.end()
  expect((await rig.watch()).unknown).toHaveLength(0)
})

for (const [name, old, replaceAll, original, after, counts] of [
  ['a whole line', 'second', false, 'first\nsecond\nthird\n', 'first\nthird\n', [0, 1]],
  ['a line with its break', 'second\n', false, 'first\nsecond\nthird\n', 'first\nthird\n', [0, 1]],
  ['a part of a line', 'sec', false, 'first\nsecond\nthird\n', 'first\nond\nthird\n', [1, 1]],
  // Copied from the real tool: only the matches that end a line go.
  ['every match', 'x', true, 'keep x here\nx\nx\nend x', 'keep x here\nend x', [0, 2]],
] as const) {
  test(`an Edit that deletes ${name} is that and no more, while a server runs`, async ($, on) => {
    const file = `${ROOT}/main.txt`
    const rig = await pluginRig($, on, world => void world.files.set(file, original))
    await (await rig.bash('a', 'npm run dev')).end({ backgroundTask: 'task1' })
    await rig.raise('b', { tool: 'Edit', file_path: file, old_string: old, new_string: '', replace_all: replaceAll }, async () => {
      rig.world.files.set(file, after)
      return { result: { filePath: file, oldString: old, newString: '', originalFile: original, structuredPatch: [], userModified: false, replaceAll }, ref: 1 }
    })
    await rig.tick()
    await (await rig.bash('b', 'sh b.sh')).end()
    const { agents, unknown } = await rig.watch()
    expect([agents.find(one => one.id === 'b')!.files.flatMap(changesOf).map(one => [one.added, one.removed]), unknown.length]).toEqual([[counts], 0])
  })
}

test('a command whose own hook went with the module before a reload ends with its PostToolUse', async ($, on) => {
  const old = [
    { kind: 'agent', at: 1_000, id: 'a', name: 'login', status: 'running' },
    { kind: 'background', at: 2_000, id: 'call:x', process: '1', agent: 'a', command: 'npm test', roots: [ROOT] },
    { kind: 'background', at: 2_000, id: 'call:y', process: '1' },
  ]
  const rig = await pluginRig($, on, world => world.files.set(LOG, `${old.map(entry => JSON.stringify(entry)).join('\n')}\n`))
  const write = async (name: string) => {
    const command = await rig.bash('b', 'sh b.sh')
    await rig.write(name, '?\n')
    await command.end()
  }
  await $.classic.PostToolUse({ tool_name: 'mcp__ide__format', tool_input: {}, tool_response: {}, tool_use_id: 'y', cwd: ROOT } as never)
  await write('who.txt')
  await $.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\nTests:       2 failed, 3 passed, 5 total', tool_use_id: 'x', agent_id: 'a', cwd: ROOT } as never)
  await write('mine.txt')
  const { agents, unknown } = await rig.watch()
  expect([agents.find(one => one.id === 'b')!.files, unknown].map(files => files.map(file => file.path))).toEqual([[`${ROOT}/mine.txt`], [`${ROOT}/who.txt`]])
  expect(agents.find(one => one.id === 'a')!.facts).toContain('最後一次測試失敗，2 個沒過')
})

test('a resumed session keeps its records and marks the time it did not watch', async ($, on) => {
  const old = [
    { kind: 'agent', at: 1_000, id: 'a', name: 'login', status: 'running' },
    { kind: 'action', id: 'x', agent: 'a', at: 2_000, end: 3_000, labels: [{ kind: 'read' }] },
  ]
  const rig = await pluginRig($, on, world => world.files.set(LOG, `${old.map(entry => JSON.stringify(entry)).join('\n')}\n{"kind":"cha`))
  const watch = await rig.watch()
  const agent = watch.agents.find(one => one.id === 'a')!
  expect([agent.name, agent.isRunning, agent.lines.length]).toEqual(['subagent：login', false, 1])
  expect(watch.gaps[0]).toMatchObject({ at: 2_000, to: expect.any(Number) })
  expect(watch.gaps.some(gap => gap.reason.includes('讀不出來'))).toBe(true)
})

test('a gap still open when the session ended closes on resume', async ($, on) => {
  const old = [{ kind: 'gap', id: '1000-3', at: 1_000, reason: 'git' }, { kind: 'answer', at: 2_000, agent: MAIN, text: 'done' }]
  const rig = await pluginRig($, on, world => world.files.set(LOG, `${old.map(entry => JSON.stringify(entry)).join('\n')}\n`))
  const { gaps } = await rig.watch()
  expect(gaps.map(gap => [gap.at, gap.to !== undefined])).toEqual([[1_000, true], [2_000, true]])
})

test('a subagent or a finished task on the engine\'s list is no writer of its own', async ($, on) => {
  const rig = await pluginRig($, on)
  await (await rig.bash('a', 'sh serve.sh')).end({ backgroundTask: 'task1' })
  await $.prompt.submit({ text: '<task-id>task1</task-id>\n<status>completed</status>', origin: { kind: 'task-notification' } } as never)
  const listed = (id: string, type: string, command?: string) => ({ id, type, status: 'running', description: '', ...(command && { command }) })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [listed('task1', 'shell'), listed('s1', 'subagent'), listed('t2', 'shell', 'tail -f log')] })
  await rig.tick()
  const command = await rig.bash('b', 'sh b.sh')
  await rig.write('mine.txt', 'b\n')
  await command.end()
  const { agents, unknown } = await rig.watch()
  expect([agents.find(one => one.id === 'b')!.files.length, unknown.length]).toEqual([1, 0])
})

for (const [tool, input] of [['mcp__very-good-cli__test', {}], ['Monitor', { command: 'npm test 2>&1 | grep FAIL' }]] as const) {
  test(`${tool} may have run the tests`, async ($, on) => {
    const rig = await pluginRig($, on)
    await rig.observe('a', tool, input)
    expect((await rig.watch()).agents.find(one => one.id === 'a')!.facts.at(-1)).toContain('沒有看到可辨識的測試執行')
  })
}

test('an event of a Monitor does not end it', async ($, on) => {
  const rig = await pluginRig($, on)
  await $.classic.PostToolUse({ tool_name: 'Monitor', tool_input: {}, tool_response: { taskId: 'm1' }, tool_use_id: 'm' } as never)
  await $.prompt.submit({ text: '<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "x"</summary>\n<event>line</event>\n</task-notification>', origin: { kind: 'task-notification' } } as never)
  const command = await rig.bash('b', 'sh b.sh')
  await rig.write('who.txt', '?\n')
  await command.end()
  expect((await rig.watch()).unknown.map(file => file.path)).toEqual([`${ROOT}/who.txt`])
})

test('what a Monitor leaves behind may write on after it ended', async ($, on) => {
  const rig = await pluginRig($, on)
  const stop = await rig.leave()
  await $.classic.PostToolUse({ tool_name: 'Monitor', tool_input: { command: 'sh watch.sh' }, tool_response: { taskId: 'm1' }, tool_use_id: 'm', duration_ms: 500 } as never)
  await rig.notice('m1')
  for (const name of ['who.txt', 'mine.txt']) {
    if (name === 'mine.txt') await stop()
    const command = await rig.bash('b', 'sh b.sh')
    await rig.write(name, '?\n')
    await command.end()
  }
  const { agents, unknown } = await rig.watch()
  expect([agents.find(one => one.id === 'b')!.files, unknown].map(files => files.map(file => file.path))).toEqual([[`${ROOT}/mine.txt`], [`${ROOT}/who.txt`]])
})

test('only session folders older than a week are deleted', async ($, on) => {
  const rig = await pluginRig($, on, world => {
    const now = new Date(2026, 11, 22, 14, 30).getTime()
    for (const [path, days] of [[`${DATA}/sessions/old/log.jsonl`, 8], [`${DATA}/sessions/recent/log.jsonl`, 6], [`${DATA}/sessions/not a session/log.jsonl`, 8], [`${DATA}/other/log.jsonl`, 8]] as const) {
      world.files.set(path, '{}\n')
      world.ages.set(path, now - days * 86_400_000)
    }
  })
  await rig.tick()
  const left = [...rig.world.files.keys()].filter(path => path.startsWith(DATA) && !path.startsWith(`${DATA}/sessions/${SESSION}/`))
  expect(left).toEqual([`${DATA}/sessions/recent/log.jsonl`, `${DATA}/sessions/not a session/log.jsonl`, `${DATA}/other/log.jsonl`])
})

test('outside git, edits are recorded and Bash changes are not', async ($, on) => {
  const rig = await pluginRig($, on, world => world.setGit(false))
  const command = await rig.bash(MAIN, 'sh a.sh')
  await rig.write('bash.txt', 'unseen\n')
  await command.end()
  const { agents, gaps } = await rig.watch()
  expect([agents[0]!.files.length, agents[0]!.lines.length, gaps.length]).toEqual([0, 1, 0])
  expect(rig.world.files.has(`${ROOT}/bash.txt`)).toBe(true)
})
