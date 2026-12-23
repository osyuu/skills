import { expect, test } from 'claude-code/testing'

import type { ActionEntry, ChangeEntry, Entry, Label, Side } from '../../hooks/agent-watch/model'
import { MAIN, changesOf, fold } from '../../hooks/agent-watch/model'

const side = (oid: string | null): Side => (oid === null ? null : { oid, mode: '100644' })
const change = (at: number, agent: string | null, path: string, before: string | null, after: string | null, more: Partial<ChangeEntry> = {}): ChangeEntry => ({
  kind: 'change', at, agent, store: 's', path: `/p/${path}`, place: 'project', before: side(before), after: side(after), added: 1, removed: 0, ...more,
})
const action = (at: number, agent: string, labels: Label[], more: Partial<ActionEntry> = {}): ActionEntry => ({ kind: 'action', id: `x${at}`, agent, at, end: at + 1, labels, ...more })
const agent = (at: number, id: string, status: 'running' | 'ended'): Entry => ({ kind: 'agent', at, id, name: id, status })
const read = (at: number, path?: string) => action(at, 'a', [{ kind: 'read' }], path === undefined ? {} : { read: path })
const ran = (at: number, outcome: 'failed' | 'passed' | 'unknown', failures?: number) => action(at, 'a', [{ kind: 'test', outcome, ...(failures && { failures }) }])

const viewOf = (entries: Entry[], id = 'a') => fold(entries).agents.find(one => one.id === id)!
const linesOf = (entries: Entry[]) => viewOf(entries).lines.map(line => line.text)

test('running agents come first, and the latest changed file first within a group', () => {
  const watch = fold([
    agent(1, 'done', 'running'), agent(2, 'busy', 'running'), agent(3, 'done', 'ended'),
    change(4, 'busy', 'old.txt', null, '1'), change(5, 'busy', 'new.txt', null, '2'), change(6, 'busy', 'old.txt', '1', '3'), change(7, 'busy', 'last.txt', null, '4'),
  ])
  expect(watch.agents.map(one => [one.id, one.isRunning])).toEqual([['busy', true], ['done', false]])
  expect(watch.agents[0]!.files.map(file => file.path)).toEqual(['/p/last.txt', '/p/old.txt', '/p/new.txt'])
})

test('an agent that changed nothing is listed with that fact', () => {
  const view = viewOf([agent(1, 'a', 'running'), { kind: 'answer', at: 2, agent: 'a', text: 'all done' }])
  expect([view.files.length, view.facts[0]]).toEqual([0, '沒有檔案改動'])
})

test('unknown changes made while an agent ran are held against its empty list', () => {
  const view = viewOf([agent(1, 'a', 'running'), change(2, null, 'x.txt', null, '1', { doubt: 'overlap', running: ['a', 'b'] })])
  expect(view.unknownNearby).toBe(1)
  expect(view.facts[1]).toContain('不確定是不是它改的')
})

test('a file two agents changed is in both groups, marked; an unknown change marks it apart', () => {
  const watch = fold([change(1, 'a', 'x.txt', '0', '1'), change(2, 'b', 'x.txt', '1', '2'), change(3, 'a', 'y.txt', '0', '1'), change(4, null, 'y.txt', '1', '2')])
  const marks = watch.agents.flatMap(one => one.files.map(file => [one.id, file.path, file.isSharedWithAgent, file.isSharedWithUnknown]))
  expect(marks).toEqual([['a', '/p/y.txt', false, true], ['a', '/p/x.txt', true, false], ['b', '/p/x.txt', true, false]])
})

test("changes join only where one starts from the other's end", () => {
  const file = viewOf([change(1, 'a', 'x', '0', '1'), change(2, 'a', 'x', '1', '2'), change(3, 'b', 'x', '2', '3'), change(4, 'a', 'x', '3', '4')]).files[0]!
  expect(file.segments.map(({ changes, before, after }) => [changes.length, before!.oid, after!.oid])).toEqual([[2, '0', '2'], [1, '3', '4']])
  expect(changesOf(file)).toHaveLength(3)
})

test('one withheld change withholds the joined diff', () => {
  const file = viewOf([change(1, 'a', 'x', '0', '1', { withheld: 'large' }), change(2, 'a', 'x', '1', '2')]).files[0]!
  expect(file.segments[0]!.withheld).toBe('large')
})

test('consecutive reads and unclassified commands merge; nothing else does', () => {
  expect(linesOf([
    read(1, '/p/auth.dart'), read(3, '/p/login.dart'), read(5, '/p/auth.dart'), read(7),
    action(9, 'a', [{ kind: 'unknown' }]), action(11, 'a', [{ kind: 'unknown' }]),
    action(13, 'a', [{ kind: 'edit', path: '/p/auth.dart' }]), change(14, 'a', 'auth.dart', '0', '1', { action: 'x13', added: 12, removed: 3 }),
    read(15, '/p/auth.dart'), ran(17, 'failed', 2),
  ])).toEqual(['看了 2 個檔案：auth.dart、login.dart；另外查了 1 次資料', '執行了 2 個無法歸類的指令', '改了 auth.dart（+12 −3）', '看了 1 個檔案：auth.dart', '跑了測試：失敗，2 個沒過'])
})

test('a failed command and an unclassified one that changed files say so', () => {
  expect(linesOf([
    action(1, 'a', [{ kind: 'did', text: '跑了建置' }], { hasFailed: true }),
    action(3, 'a', [{ kind: 'unknown' }]), change(4, 'a', 'x', '0', '1', { action: 'x3' }),
    action(5, 'a', [{ kind: 'edit', path: '/p/y' }], { hasFailed: true }),
  ])).toEqual(['跑了建置（失敗）', '執行了 1 個無法歸類的指令，改了 x（+1 −0）', '改了 y：失敗，沒有改到'])
})

test('test facts: failed, changed since, never run, and none recognised', () => {
  const facts = (...entries: Entry[]) => viewOf(entries).facts.slice(1)
  expect(facts(ran(1, 'passed'), ran(3, 'failed', 2))).toEqual(['最後一次測試失敗，2 個沒過'])
  expect(facts(ran(1, 'unknown'))).toEqual(['最後一次測試的結果看不出來'])
  expect(viewOf([ran(1, 'passed'), change(5, 'a', 'x', '0', '1')]).facts).toEqual(['改了 1 個檔案', '最後一次測試通過', '最後一次測試之後又改了 1 個檔案，沒有重跑'])
  expect(viewOf([change(1, 'a', 'x', '0', '1'), ran(3, 'passed')]).facts).toEqual(['改了 1 個檔案', '最後一次測試通過'])
  expect(facts(read(1))).toEqual(['這個 agent 沒有跑測試'])
  expect(facts(action(1, 'a', [{ kind: 'unknown' }]))).toEqual(['沒有看到可辨識的測試執行（有無法歸類的指令）'])
})

test('after a run, a command that may have been another one leaves no claim that nothing was rerun', () => {
  const edit = change(5, 'a', 'x', '0', '1')
  const facts = (...entries: Entry[]) => viewOf(entries).facts.slice(-2)
  const unknown = action(7, 'a', [{ kind: 'unknown' }])
  const hedged = ['最後一次認得出的測試通過，之後有指令或工具看不出是不是測試', '最後一次認得出的測試之後又改了 1 個檔案']
  expect(facts(ran(1, 'passed'), edit, unknown)).toEqual(hedged)
  expect(facts(ran(1, 'passed'), edit, action(7, 'a', [{ kind: 'did', text: '跑了建置', mayTest: true }]))).toEqual(hedged)
  expect(facts(action(1, 'a', [{ kind: 'test', outcome: 'passed' }, { kind: 'unknown' }]), edit)).toEqual(hedged)
  expect(facts(action(0, 'a', [{ kind: 'unknown' }], { end: 4 }), ran(1, 'passed'), edit)).toEqual(hedged)
  expect(facts(ran(1, 'failed', 2), unknown).at(-1)).toBe('最後一次認得出的測試失敗，2 個沒過，之後有指令或工具看不出是不是測試')
  expect(facts(ran(1, 'unknown'), unknown).at(-1)).toBe('最後一次認得出的測試的結果看不出來，之後有指令或工具看不出是不是測試')
  const plain = ['最後一次測試通過', '最後一次測試之後又改了 1 個檔案，沒有重跑']
  expect(facts(action(0, 'a', [{ kind: 'unknown' }], { end: 1 }), ran(2, 'passed'), edit)).toEqual(plain)
  expect(facts(ran(1, 'passed'), edit, read(7), action(9, 'a', [{ kind: 'did', text: '跑了格式化' }]))).toEqual(plain)
  expect(facts(ran(1, 'passed'), edit, action(7, 'b', [{ kind: 'unknown' }]))).toEqual(plain)
})

test('a pass told by the summary alone is never worded as plainly passed', () => {
  const entries = [action(1, 'a', [{ kind: 'test', outcome: 'passed', isExitHidden: true }])]
  expect(linesOf(entries)).toEqual(['跑了測試：摘要顯示通過，看不到結束碼'])
  expect(viewOf(entries).facts.at(-1)).toBe('最後一次測試的摘要顯示通過，但看不到結束碼')
})

test('a clean exit whose result cannot be read is said as that', () => {
  const entries = [ran(1, 'failed', 2), action(3, 'a', [{ kind: 'test', outcome: 'unknown', isExitClean: true }])]
  expect(linesOf(entries).at(-1)).toBe('跑了測試：指令正常結束，但看不出測試結果')
  expect(viewOf(entries).facts.slice(1)).toEqual(['最後一次測試的指令正常結束，但看不出測試結果', '在那之前，最後一次看得出結果的測試失敗，2 個沒過'])
})

test('behind an unknown last run, the last known result is told where it failed', () => {
  const facts = (...entries: Entry[]) => viewOf(entries).facts.slice(1)
  expect(facts(ran(1, 'failed', 2), ran(3, 'unknown'), ran(5, 'unknown'))).toEqual(['最後一次測試的結果看不出來', '在那之前，最後一次看得出結果的測試失敗，2 個沒過'])
  expect(facts(ran(1, 'failed', 2), ran(3, 'passed'), ran(5, 'unknown'))).toEqual(['最後一次測試的結果看不出來'])
  expect(facts(ran(1, 'failed', 2), ran(3, 'passed'))).toEqual(['最後一次測試通過'])
})

test('no change is flatly denied while the record of an agent has a gap', () => {
  const gap = (at: number, to?: number): Entry => ({ kind: 'gap', id: 'g', at, reason: 'x', ...(to !== undefined && { to }) })
  const first = (...entries: Entry[]) => viewOf(entries).facts[0]
  const running = agent(10, 'a', 'running')
  const ended = agent(20, 'a', 'ended')
  for (const entries of [[running, gap(12)], [running, gap(12, 14)], [running, ended, gap(15, 30)], [running, ended, gap(5, 11)], [gap(12), running, ended]]) expect(first(...entries)).toBe('沒有記錄到改動，但紀錄可能有漏')
  for (const entries of [[running, gap(5, 9)], [running, ended, gap(20)], [running, ended, gap(21, 25)], [running, ended]]) expect(first(...entries)).toBe('沒有檔案改動')
  expect(first(running, gap(12), change(13, 'a', 'x', '0', '1'))).toBe('改了 1 個檔案')
})

test('tests that may have run unseen are never flatly denied', () => {
  const facts = (label: Label) => viewOf([action(1, 'a', [label])]).facts.at(-1)
  expect(facts({ kind: 'did', text: '跑了建置', mayTest: true })).toContain('沒有看到可辨識的測試執行')
  expect(facts({ kind: 'did', text: '刪了檔案' })).toBe('這個 agent 沒有跑測試')
})

test('a change after the last test of its command is told from one before it', () => {
  const rm: Label = { kind: 'did', text: '刪了檔案' }
  const passed: Label = { kind: 'test', outcome: 'passed' }
  const facts = (labels: Label[]) => viewOf([action(1, 'a', labels), change(3, 'a', 'x', '0', null, { action: 'x1' })]).facts
  const add: Label = { kind: 'did', text: '執行了 git add', keepsFiles: true }
  for (const labels of [[passed, rm], [rm, passed, rm], [passed, add, rm]]) {
    expect(facts(labels).at(-1)).toContain('可能有些在測試之後')
    expect(facts(labels).join()).not.toContain('之後又改了')
  }
  for (const labels of [[passed, add], [passed, { kind: 'read' } as const, add], [rm, passed, add]]) expect(facts(labels)).toEqual(['改了 1 個檔案', '最後一次測試通過'])
  expect(facts([rm, passed])).toEqual(['改了 1 個檔案', '最後一次測試通過'])
  expect(facts([passed, rm, passed])).toEqual(['改了 1 個檔案', '最後一次測試通過'])
})

test('a gap written again with its end is one gap', () => {
  const gap = { kind: 'gap', id: 'g', at: 5, reason: 'x' } as const
  expect(fold([gap]).gaps).toEqual([gap])
  expect(fold([gap, { ...gap, to: 9 }]).gaps).toEqual([{ ...gap, to: 9 }])
})

test('the main agent is always running and keeps its own name', () => {
  const [main] = fold([{ kind: 'prompt', at: 1, agent: MAIN, text: 'do it' }]).agents
  expect([main!.name, main!.isRunning]).toEqual(['主 agent', true])
})
