import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import { MAIN } from '../../hooks/agent-watch/model'
import { pages, visible } from '../../hooks/agent-watch/view'
import { LOG, pluginRig } from './rig'

const mountPane = ($: Engine, id: string) =>
  $.ui.mount({
    plugin: 'osyuu-harness',
    surface: 'terminal',
    component: 'Pane',
    requestId: id,
    props: { title: id, isFocused: true, bodyColumns: 100, placement: id === 'agent-watch' ? 'dock' : 'full', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
type Pane = Awaited<ReturnType<typeof mountPane>>

const shown = async (pane: Pane) => (await pane.findAll({ type: 'Text' })).map(one => one.text).concat((await pane.findAll({ type: 'Button' })).map(one => one.text)).join('\n')
const sources = async (pane: Pane) => (await pane.findAll({ type: 'Code' })).map(one => one.props.source)

const story = async ($: Engine, on: On) => {
  const rig = await pluginRig($, on)
  await $.agent.spawn({ description: '修登入', prompt: '把登入修好', subagentType: 'general-purpose' } as never)
  await rig.edit('修登入', 'main.txt', 'first\nchanged\n')
  return rig
}
const openPane = ($: Engine) => $.command.run({ command: 'agent-watch', args: '' } as never)
const FILE = 'file:修登入:0:/project/main.txt'
/** The pane after a press on a row of its list. */
const follow = async ($: Engine, _rig: unknown, key: string, shut?: string) => {
  const pane = await mountPane($, 'agent-watch')
  if (shut !== undefined) await pane.press({ key: shut })
  await pane.press({ key })
  return pane
}

test('/agent-watch opens the pane, and nothing else does', async ($, on) => {
  const rig = await story($, on)
  expect(rig.opened).toEqual([])
  await $.command.run({ command: 'agent-watch', args: '' } as never)
  await $.command.run({ command: 'osyuu-harness:agent-watch', args: '' } as never)
  expect(rig.opened.map(one => one.id)).toEqual(['agent-watch', 'agent-watch'])
})

test('the list shows each task with the files it changed', async ($, on) => {
  const rig = await story($, on)
  await $.prompt.submit({ text: '\n<pasted_content id="x">\n補上筆記\n第二行', origin: { kind: 'human' } } as never)
  await rig.edit(MAIN, 'ignored/notes.txt', 'draft\n')
  await rig.edit(MAIN, 'b.txt', 'x\n')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'task:修登入:0' }))?.text).toBe('▾ ● 修登入')
  expect((await pane.find({ key: FILE }))?.text).toContain('main.txt  +1 −1')
  expect((await pane.find({ key: `task:${MAIN}:0` }))?.text).toBe('▾ ● 補上筆記')
  expect(await pane.find({ key: `file:${MAIN}:0:/project/ignored/notes.txt` })).toBeUndefined()
  await pane.press({ key: `others:${MAIN}:0` })
  expect(await pane.find({ key: `file:${MAIN}:0:/project/ignored/notes.txt` })).toBeDefined()
  await pane.unmount()
})

test('each prompt is a task of its own, the latest stands open and an older one opens on a press', async ($, on) => {
  const rig = await pluginRig($, on)
  for (const [text, file] of [['第一件', 'a.txt'], ['只是問問', ''], ['第二件', 'b.txt']] as const) {
    await $.prompt.submit({ text, origin: { kind: 'human' } } as never)
    if (file !== '') await rig.edit(MAIN, file, 'x\n')
    await rig.finish(MAIN, '好了')
  }
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: `task:${MAIN}:2` }))?.text).toBe('▾ 第二件')
  expect((await pane.find({ key: `task:${MAIN}:0` }))?.text).toBe('▸ 第一件')
  expect(await pane.find({ key: `task:${MAIN}:1` })).toBeUndefined()
  expect(await pane.find({ key: `file:${MAIN}:0:/project/a.txt` })).toBeUndefined()
  await pane.press({ key: `task:${MAIN}:0` })
  expect(await pane.find({ key: `file:${MAIN}:0:/project/a.txt` })).toBeDefined()
  await pane.press({ key: `task:${MAIN}:2` })
  expect(await pane.find({ key: `file:${MAIN}:2:/project/b.txt` })).toBeUndefined()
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
  expect(text).toMatch(/14:3\d 起可能有漏，還沒恢復/)
  expect(text).toContain('有背景程式在跑')
  expect(text).toContain('？ 不確定是誰改的')
  await rig.setBroken(false)
  await (await rig.bash('b', 'sh b.sh')).end()
  expect(await shown(pane)).toMatch(/14:3\d 到 14:3\d 可能有漏/)
  await pane.unmount()
  const tab = await follow($, rig, 'file::/project/mine.txt')
  expect(await shown(tab)).toContain('沒有對應的指令，也可能是你自己改的。當時在跑：')
  await tab.unmount()
})

test('a git that cannot count lines leaves every recorded file on the list', async ($, on) => {
  const rig = await story($, on)
  await rig.edit('修登入', 'main.txt', 'first\nchanged\nmore\n')
  await rig.edit('b', 'other.txt', 'x\n')
  await rig.setBroken(true)
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: FILE }))?.text).toContain('行數讀不出來')
  expect((await pane.find({ key: 'file:b:0:/project/other.txt' }))?.text).toContain('+1 −0')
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
  expect(await shown(pane)).toContain('還沒有改動')
  await pane.unmount()
})

test('files open as tabs inside the pane, and one pressed again shows the tab it has', async ($, on) => {
  const rig = await story($, on)
  await rig.edit('修登入', 'two.txt', 'x\n')
  await openPane($)
  const TWO = 'file:修登入:0:/project/two.txt'
  const pane = await follow($, rig, FILE)
  expect(await sources(pane)).toEqual(['@@ -1,2 +1,2 @@\n first\n-second\n+changed\n'])
  expect(await shown(pane)).not.toContain('把登入修好')
  await pane.press({ key: 'tab:list' })
  await pane.press({ key: TWO })
  expect((await sources(pane))[0]).toContain('+x')
  await pane.press({ key: 'tab:list' })
  await pane.press({ key: FILE })
  expect((await sources(pane))[0]).toContain('+changed')
  expect((await pane.findAll({ type: 'Button' })).filter(one => one.text === '✕ ').length).toBe(2)
  await pane.press({ key: `tab:${TWO}` })
  expect((await sources(pane))[0]).toContain('+x')
  await pane.press({ key: `close:${TWO}` })
  expect((await sources(pane))[0]).toContain('+changed')
  await pane.press({ key: `close:${FILE}` })
  expect(await pane.find({ key: FILE })).toBeDefined()
  expect(rig.opened.map(one => one.id)).toEqual(['agent-watch'])
  await pane.unmount()
})

test('a person leafs through the files in one tab', async ($, on) => {
  const rig = await story($, on)
  await rig.edit('修登入', 'two.txt', 'x\n')
  await rig.edit('b', 'three.txt', 'y\n')
  const pane = await follow($, rig, 'file:b:0:/project/three.txt')
  const seenHere = [(await sources(pane))[0]]
  while (await pane.find({ key: 'file:next' })) {
    await pane.press({ key: 'file:next' })
    seenHere.push((await sources(pane))[0])
  }
  while (await pane.find({ key: 'file:previous' })) await pane.press({ key: 'file:previous' })
  expect([seenHere.length, new Set(seenHere).size]).toEqual([3, 3])
  expect((await pane.findAll({ type: 'Button' })).filter(one => one.text === '✕ ').length).toBe(1)
  await pane.unmount()
})

test('a file that was looked at is ticked until it changes again', async ($, on) => {
  const rig = await story($, on)
  const pane = await follow($, rig, FILE)
  await pane.press({ key: 'tab:list' })
  expect((await pane.find({ key: FILE }))?.text).toContain('✓ main.txt')
  await rig.edit('修登入', 'main.txt', 'first\nagain\n')
  await rig.tick()
  expect((await pane.find({ key: FILE }))?.text).not.toContain('✓')
  await pane.unmount()
})

test("another agent's change splits the diff", async ($, on) => {
  const rig = await story($, on)
  await rig.edit('b', 'main.txt', 'first\nchanged\nby b\n')
  await rig.edit('修登入', 'main.txt', 'first\nchanged\nby b\nmore\n')
  const pane = await follow($, rig, FILE)
  expect(await shown(pane)).toContain('別人也改過')
  expect(await shown(pane)).toContain('分成 2 段')
  expect(await sources(pane)).toEqual(['@@ -1,2 +1,2 @@\n first\n-second\n+changed\n'])
  await pane.press({ key: 'next' })
  expect(await sources(pane)).toEqual(['@@ -1,3 +1,4 @@\n first\n changed\n by b\n+more\n'])
  await pane.unmount()
})

test('a secret file opens on the reason, and the model never reads it', async ($, on) => {
  const rig = await story($, on)
  await openPane($)
  await $.prompt.submit({ text: '換 token', origin: { kind: 'human' } } as never)
  await rig.edit(MAIN, '.env', 'TOKEN=hunter2\n')
  await rig.finish(MAIN, '換好了')
  expect(rig.asked.at(-1)!.prompt).toContain('.env')
  expect(JSON.stringify(rig.asked)).not.toContain('hunter2')
  const pane = await follow($, rig, `file:${MAIN}:0:/project/.env`, `task:${MAIN}:0`)
  expect(await sources(pane)).toEqual([])
  expect(await shown(pane)).toContain('機密檔：只記錄有改動，不保存內容')
  expect(await shown(pane)).not.toContain('hunter2')
  await pane.unmount()
})

test('a finished task gets a one-line intent, written only for somebody who looks', async ($, on) => {
  const rig = await story($, on)
  await rig.finish('修登入', '做完了')
  expect(rig.asked).toEqual([])
  await openPane($)
  await rig.tick()
  expect(rig.asked.length).toBe(1)
  for (const part of ['把登入修好', '做完了', '+changed']) expect(rig.asked[0]!.prompt).toContain(part)
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'task:修登入:0' }))?.text).toBe('▾ 修正登入逾時後卡住 AI')
  await openPane($)
  await rig.finish(MAIN, '沒有新改動')
  expect(rig.asked.length).toBe(1)
  await rig.edit('修登入', 'main.txt', 'first\nagain\n')
  await rig.finish('修登入', '又改了')
  expect(rig.asked.length).toBe(2)
  await pane.unmount()
})

test('a model that answers nothing leaves the words the task was given with, and is not asked again', async ($, on) => {
  const rig = await story($, on)
  rig.setReply(' \n ')
  await openPane($)
  await rig.finish('修登入', '做完了')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'task:修登入:0' }))?.text).toBe('▾ 修登入')
  await rig.finish(MAIN, '好')
  expect(rig.asked.length).toBe(1)
  await pane.unmount()
})

test('a reply that is no Chinese sentence is not shown as the intent', async ($, on) => {
  const rig = await story($, on)
  await openPane($)
  rig.setReply('Traditional Chinese subject line, at most 25 characters')
  await rig.finish('修登入', '做完了')
  const pane = await mountPane($, 'agent-watch')
  expect((await pane.find({ key: 'task:修登入:0' }))?.text).toBe('▾ 修登入')
  await rig.edit('修登入', 'main.txt', 'first\nagain\n')
  rig.setReply('{"line":"登入逾時後不再卡住。"}')
  await rig.finish('修登入', '又改了')
  expect((await pane.find({ key: 'task:修登入:0' }))?.text).toBe('▾ 登入逾時後不再卡住 AI')
  await pane.unmount()
})

test('a failed last test run is marked with what failed, and the way there is a press away', async ($, on) => {
  const rig = await story($, on)
  await (await rig.bash('修登入', 'flutter test')).end({ exitCode: 1, output: '00:02 +5 -1: cart totals [E]\n00:03 +5 -2: coupon floors [E]\n00:03 +5 -2: Some tests failed.' })
  await (await rig.bash('修登入', 'deploy-thing --now')).end()
  await rig.finish('修登入', '全部測試通過')
  const list = await mountPane($, 'agent-watch')
  await list.press({ key: 'test:修登入:0' })
  for (const part of ['的測試失敗，2 個沒過', '・cart totals', '・coupon floors', '$ flutter test']) expect(await shown(list)).toContain(part)
  await list.press({ key: 'tab:list' })
  await list.unmount()
  const pane = await follow($, rig, FILE)
  await pane.press({ key: 'agent' })
  const text = await shown(pane)
  for (const part of ['把登入修好', '最後一次認得出的測試失敗，2 個沒過', '最後的總結（自述）', '全部測試通過', '執行了 1 個無法歸類的指令', '看不到：Bash 改的被忽略檔案']) expect(text).toContain(part)
  expect(text).not.toContain('deploy-thing')
  await pane.press({ key: 'line:call3' })
  expect(await shown(pane)).toContain('deploy-thing --now')
  await pane.press({ key: 'diff' })
  expect((await sources(pane)).length).toBe(1)
  await pane.unmount()
})

test('a failure that a later run by anybody got past is not marked', async ($, on) => {
  const rig = await story($, on)
  await (await rig.bash('修登入', 'flutter test')).end({ exitCode: 1, output: '00:03 +5 -2: Some tests failed.' })
  await (await rig.bash(MAIN, 'flutter test')).end({ output: '00:03 +7: All tests passed!' })
  const list = await mountPane($, 'agent-watch')
  expect((await list.find({ key: 'task:修登入:0' }))?.text).toBe('▾ ● 修登入')
  expect(await list.find({ key: 'test:修登入:0' })).toBeUndefined()
  await list.unmount()
})

test('a command withheld unchecked is not said to name a secret file', async ($, on) => {
  const withheld = (id: string, isCommandWithheld: true | 'unchecked') => JSON.stringify({ kind: 'action', id, agent: MAIN, at: 1, end: 2, labels: [{ kind: 'did', text: id }], isCommandWithheld })
  const rig = await pluginRig($, on, world => world.files.set(LOG, `${withheld('named', true)}\n${withheld('open', 'unchecked')}\n`))
  await rig.edit(MAIN, 'a.txt', 'x\n')
  const pane = await follow($, rig, `file:${MAIN}:0:/project/a.txt`)
  await pane.press({ key: 'agent' })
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
