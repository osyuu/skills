import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import { MAIN } from '../hooks/model'
import { pages, saidBefore, visible } from '../hooks/view'
import { LOG, pluginRig } from './rig'

const mountPane = ($: Engine, id: string) =>
  $.ui.mount({
    plugin: 'agent-watch',
    surface: 'terminal',
    component: 'Pane',
    requestId: id,
    props: { title: id, isFocused: true, bodyColumns: 100, placement: id === 'agent-watch' ? 'dock' : 'full', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
type Pane = Awaited<ReturnType<typeof mountPane>>

const shown = async (pane: Pane) => (await pane.findAll({ type: 'Text' })).map(one => one.text).concat((await pane.findAll({ type: 'Button' })).map(one => one.text)).join('\n')
const sources = async (pane: Pane) => (await pane.findAll({ type: 'Code' })).map(one => one.props.source)

const story = async ($: Engine, on: On) => {
  on('session.messages', () => ({
    value: [
      { role: 'user', text: '修登入', toolUses: [] },
      { role: 'assistant', text: '我要改 token 的檢查', toolUses: [{ tool_use_id: 'call1', tool: 'Write', input: {} }] },
    ] as never,
  }))
  const rig = await pluginRig($, on)
  await $.agent.spawn({ description: '修登入', prompt: '把登入修好', subagentType: 'general-purpose' } as never)
  await rig.edit('修登入', 'main.txt', 'first\nchanged\n')
  return rig
}

test('/agent-watch opens the pane, and nothing else does', async ($, on) => {
  const rig = await story($, on)
  expect(rig.opened).toEqual([])
  await $.command.run({ command: 'agent-watch', args: '' } as never)
  expect(rig.opened.map(one => one.id)).toEqual(['agent-watch'])
})

test('the list shows each agent, its files and what cannot be seen', async ($, on) => {
  const rig = await story($, on)
  await rig.edit(MAIN, 'ignored/notes.txt', 'draft\n')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'file:修登入:/project/main.txt' }))?.text).toContain('main.txt')
  expect((await pane.find({ key: 'file:修登入:/project/main.txt' }))?.text).toContain('+1 −1')
  expect((await pane.find({ key: `others:${MAIN}` }))?.text).toContain('其他 1 個檔案')
  expect(await pane.find({ key: `file:${MAIN}:/project/ignored/notes.txt` })).toBeUndefined()
  await pane.press({ key: `others:${MAIN}` })
  expect((await pane.find({ key: `file:${MAIN}:/project/ignored/notes.txt` }))?.text).toContain('notes.txt')
  expect(await shown(pane)).toContain('看不到：Bash 改的被忽略檔案')
  await pane.unmount()
})

test('while a command that may write runs, the pane says its changes are still to come', async ($, on) => {
  const rig = await story($, on)
  const pane = await mountPane($, 'agent-watch')
  const command = await rig.bash(MAIN, 'sh a.sh')
  await rig.tick()
  expect(await shown(pane)).toContain('要等結束才會列出')
  await command.end()
  expect(await shown(pane)).not.toContain('要等結束才會列出')
  await pane.unmount()
})

test('an ended agent folds, one that changed nothing says so, and an open pane follows along', async ($, on) => {
  const rig = await story($, on)
  await rig.finish('修登入', '做完了')
  await $.agent.spawn({ description: '空轉', prompt: 'x', subagentType: 'general-purpose' } as never)
  await rig.finish('空轉', '全部完成')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'agent:修登入' }))?.text).toBe('subagent：修登入（已結束，1 個檔案）')
  expect((await pane.find({ key: 'agent:空轉' }))?.text).toBe('subagent：空轉（已結束，沒有檔案改動）')
  expect(await pane.find({ key: 'file:修登入:/project/main.txt' })).toBeUndefined()
  await pane.press({ key: 'toggle:修登入' })
  expect(await pane.find({ key: 'file:修登入:/project/main.txt' })).toBeDefined()
  await rig.edit(MAIN, 'later.txt', 'x\n')
  expect(await pane.find({ key: `file:${MAIN}:/project/later.txt` })).toBeDefined()
  await pane.unmount()
})

test('gaps, unknown sources and background commands are stated on the list', async ($, on) => {
  const rig = await story($, on)
  await rig.write('mine.txt', 'user\n')
  await (await rig.bash('b', 'sh serve.sh')).end({ backgroundTask: 'task1' })
  await rig.setBroken(true)
  await (await rig.bash('b', 'sh b.sh')).end()
  const pane = await mountPane($, 'agent-watch')
  const text = await shown(pane)
  expect(text).toMatch(/14:3\d 起的紀錄不完整，還沒恢復/)
  expect(text).toContain('有背景指令或外部工具在跑')
  expect(text).toContain('？ 來源不明')
  expect(text).toContain('沒有對應的指令，也可能是你自己改的。當時在跑：')
  await rig.setBroken(false)
  await (await rig.bash('b', 'sh b.sh')).end()
  expect(await shown(pane)).toMatch(/14:3\d 到 14:3\d 的紀錄不完整/)
  await pane.unmount()
})

test('an agent with a gap in its time is not listed as one that changed nothing', async ($, on) => {
  const rig = await story($, on)
  await $.agent.spawn({ description: '空轉', prompt: 'x', subagentType: 'general-purpose' } as never)
  await rig.setBroken(true)
  await (await rig.bash('b', 'sh b.sh')).end()
  await rig.finish('空轉', '沒改任何東西')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'agent:空轉' }))?.text).toBe('subagent：空轉（已結束，沒有記錄到改動，紀錄不完整）')
  expect(await shown(pane)).not.toContain('沒有檔案改動')
  await pane.unmount()
})

test('a git that cannot count lines leaves every recorded file on the list', async ($, on) => {
  const rig = await story($, on)
  await rig.edit('修登入', 'main.txt', 'first\nchanged\nmore\n')
  await rig.edit('b', 'other.txt', 'x\n')
  await rig.setBroken(true)
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'file:修登入:/project/main.txt' }))?.text).toContain('行數讀不出來')
  expect((await pane.find({ key: 'file:b:/project/other.txt' }))?.text).toContain('+1 −0')
  await pane.unmount()
})

test('a git that fails at the start is a gap, not a project without git', async ($, on) => {
  const rig = await pluginRig($, on, world => world.setBroken(true))
  const pane = await mountPane($, 'agent-watch')
  expect(await shown(pane)).toContain('還沒恢復')
  expect(await shown(pane)).not.toContain('這不是 git 專案')
  await rig.setBroken(false)
  await (await rig.bash('b', 'sh b.sh')).end()
  expect(await shown(pane)).not.toContain('還沒恢復')
  await pane.unmount()
})

test('outside git the list says what is not tracked', async ($, on) => {
  await pluginRig($, on, world => world.setGit(false))
  const pane = await mountPane($, 'agent-watch')
  expect(await shown(pane)).toContain('這不是 git 專案')
  expect(await shown(pane)).toContain('記錄中，還沒有任何活動')
  await pane.unmount()
})

test('a file opens on its diff, then the task, what was done and what was said', async ($, on) => {
  const rig = await story($, on)
  const list = await mountPane($, 'agent-watch')
  await list.press({ key: 'file:修登入:/project/main.txt' })
  expect(rig.opened.at(-1)).toMatchObject({ id: 'agent-watch-detail', placement: 'full' })
  await list.unmount()
  const pane = await mountPane($, 'agent-watch-detail')
  expect(await sources(pane)).toEqual(['@@ -1,2 +1,2 @@\n first\n-second\n+changed\n'])
  const text = await shown(pane)
  for (const part of ['把登入修好', '改之前說了什麼（自述）', '我要改 token 的檢查']) expect(text).toContain(part)
  await pane.unmount()
})

test("single changes open one by one, and another agent's change splits the diff", async ($, on) => {
  const rig = await story($, on)
  await rig.edit('b', 'main.txt', 'first\nchanged\nby b\n')
  await rig.edit('修登入', 'main.txt', 'first\nchanged\nby b\nmore\n')
  const list = await mountPane($, 'agent-watch')
  expect((await list.find({ key: 'file:修登入:/project/main.txt' }))?.text).toContain('另一個 agent 也改過')
  await list.press({ key: 'file:修登入:/project/main.txt' })
  await list.unmount()
  const pane = await mountPane($, 'agent-watch-detail')
  expect(await shown(pane)).toContain('分成 2 段')
  expect(await sources(pane)).toEqual(['@@ -1,2 +1,2 @@\n first\n-second\n+changed\n'])
  await pane.press({ key: 'next' })
  expect(await sources(pane)).toEqual(['@@ -1,3 +1,4 @@\n first\n changed\n by b\n+more\n'])
  await pane.press({ key: 'change:0' })
  expect(await sources(pane)).toEqual(['@@ -1,2 +1,2 @@\n first\n-second\n+changed\n'])
  await pane.unmount()
})

test('a secret file opens on the reason, not on a diff', async ($, on) => {
  const rig = await story($, on)
  await rig.edit(MAIN, '.env', 'TOKEN=hunter2\n')
  const list = await mountPane($, 'agent-watch')
  await list.press({ key: `file:${MAIN}:/project/.env` })
  await list.unmount()
  const pane = await mountPane($, 'agent-watch-detail')
  expect(await sources(pane)).toEqual([])
  const text = await shown(pane)
  expect(text).toContain('機密檔：只記錄有改動，不保存內容')
  expect(text).not.toContain('hunter2')
  await pane.unmount()
})

test("an agent opens on its task, the facts beside its own summary, and commands behind their lines", async ($, on) => {
  const rig = await story($, on)
  await (await rig.bash('修登入', 'flutter test')).end({ exitCode: 1, output: '00:03 +5 -2: Some tests failed.' })
  await (await rig.bash('修登入', 'deploy-thing --now')).end()
  await rig.finish('修登入', '全部測試通過')
  const list = await mountPane($, 'agent-watch')
  await list.press({ key: 'agent:修登入' })
  await list.unmount()
  const pane = await mountPane($, 'agent-watch-detail')
  const text = await shown(pane)
  for (const part of ['把登入修好', '最後一次認得出的測試失敗，2 個沒過', '最後的總結（自述）', '全部測試通過', '執行了 1 個無法歸類的指令']) expect(text).toContain(part)
  expect(text).not.toContain('deploy-thing')
  await pane.press({ key: 'line:call3' })
  expect(await shown(pane)).toContain('deploy-thing --now')
  await pane.unmount()
})

test('a command withheld unchecked is not said to name a secret file', async ($, on) => {
  const withheld = (id: string, isCommandWithheld: true | 'unchecked') => JSON.stringify({ kind: 'action', id, agent: MAIN, at: 1, end: 2, labels: [{ kind: 'did', text: id }], isCommandWithheld })
  await pluginRig($, on, world => world.files.set(LOG, `${withheld('named', true)}\n${withheld('open', 'unchecked')}\n`))
  const list = await mountPane($, 'agent-watch')
  await list.press({ key: `agent:${MAIN}` })
  await list.unmount()
  const pane = await mountPane($, 'agent-watch-detail')
  await pane.press({ key: 'line:open' })
  expect(await shown(pane)).toContain('指令裡的路徑沒能全部檢查，所以原文沒有保存')
  expect(await shown(pane)).not.toContain('機密檔')
  await pane.press({ key: 'line:named' })
  expect(await shown(pane)).toContain('指令提到機密檔')
  await pane.unmount()
})

test('a long diff splits into pages that each parse alone and lose no line', () => {
  const body = Array.from({ length: 400 }, (_, n) => (n % 3 === 0 ? `-old ${n}` : n % 3 === 1 ? `+new ${n}` : ` same ${n}`))
  const [old, now] = [body.filter(line => !line.startsWith('+')).length, body.filter(line => !line.startsWith('-')).length]
  const found = pages(`@@ -10,${old} +20,${now} @@\n${body.join('\n')}\n`, 1_000)
  expect(found.length).toBeGreaterThan(3)
  let [from, to] = [10, 20]
  const seen: string[] = []
  for (const page of found) {
    let left = [0, 0]
    for (const line of page.trimEnd().split('\n')) {
      const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(line)
      if (header) {
        expect(left).toEqual([0, 0])
        expect([Number(header[1]), Number(header[3])]).toEqual([from, to])
        left = [Number(header[2]), Number(header[4])]
        from += left[0]!
        to += left[1]!
      } else {
        seen.push(line)
        if (!line.startsWith('+')) left[0]! -= 1
        if (!line.startsWith('-')) left[1]! -= 1
      }
    }
    expect(left).toEqual([0, 0])
  }
  expect(seen).toEqual(body)
})

test('characters that act on the terminal or reorder text are drawn as marks', () => {
  expect(visible('a\u001b[31mb\u202Ec\td\n')).toBe('a␛[31mb<U+202E>c\td\n')
})

test('what was said is looked for before the call, within its turn', () => {
  const rows = [
    { role: 'assistant', text: 'older turn', toolUses: [] },
    { role: 'user', text: 'go', toolUses: [] },
    { role: 'assistant', text: 'I will edit', toolUses: [{ tool_use_id: 'one' }] },
    { role: 'user', text: '', toolUses: [], toolResults: [{}] },
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'two' }] },
  ] as never
  expect([saidBefore(rows, 'two'), saidBefore(rows, 'gone')]).toEqual(['I will edit', undefined])
})
