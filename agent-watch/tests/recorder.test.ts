import { expect, test } from 'claude-code/testing'

import { MAIN } from '../hooks/model'
import { DATA, ROOT } from './fake-world'
import { LOG, pluginRig } from './rig'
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

test('only session folders older than a week are deleted', async ($, on) => {
  const rig = await pluginRig($, on, world => {
    const now = new Date(2026, 11, 22, 14, 30).getTime()
    for (const [path, days] of [[`${DATA}/sessions/old/log.jsonl`, 8], [`${DATA}/sessions/recent/log.jsonl`, 6], [`${DATA}/sessions/not a session/log.jsonl`, 8], [`${DATA}/other/log.jsonl`, 8]] as const) {
      world.files.set(path, '{}\n')
      world.ages.set(path, now - days * 86_400_000)
    }
  })
  await rig.tick()
  const left = [...rig.world.files.keys()].filter(path => path.startsWith(DATA) && path !== LOG)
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
