import type { FileView, Watch } from '../hooks/model'
import { MAIN, changesOf } from '../hooks/model'

export type Ending = { output?: string; isReadOnly?: boolean; backgroundTask?: string; exitCode?: number }

/** One project, and agents using their tools in it. The same stories run on a stand-in for git and on the real one. */
export type Rig = {
  write: (path: string, text: string) => Promise<void>
  remove: (path: string) => Promise<void>
  commit: () => Promise<void>
  /** Runs a command: resolves once the tool's body started, and gives what ends it. */
  bash: (agent: string, command: string) => Promise<{ end: (how?: Ending) => Promise<void> }>
  /** The Write tool, whole; `during` runs after the tool wrote and before its result went back. */
  edit: (agent: string, path: string, text: string, during?: () => Promise<void>) => Promise<void>
  /** A Stop, with the background tasks the session still has. */
  stop: (tasks: string[]) => Promise<void>
  finish: (agent: string, answer: string) => Promise<void>
  watch: () => Promise<Watch>
  /** Everything this plugin wrote to disk, unpacked. */
  stored: () => Promise<string>
  /** Breaks or mends git for the recorder. */
  setBroken: (isBroken: boolean) => Promise<void>
}

export type Scenario = { name: string; run: (rig: Rig) => Promise<void> }

const same = (actual: unknown, expected: unknown, what: string) => {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`)
}

const names = (files: FileView[]) => files.map(file => file.path.split('/').at(-1)).sort()
const filesBy = (watch: Watch, agent: string) => names(watch.agents.find(one => one.id === agent)?.files ?? [])
const doubts = (watch: Watch) => watch.unknown.flatMap(changesOf).map(change => change.doubt)

export const scenarios: Scenario[] = [
  {
    name: 'one agent writing through Bash owns the change',
    run: async rig => {
      const command = await rig.bash('a', 'make files > log')
      await rig.write('new.txt', 'one\ntwo\n')
      await rig.write('main.txt', 'first\nchanged\n')
      await command.end()
      const watch = await rig.watch()
      same(filesBy(watch, 'a'), ['main.txt', 'new.txt'], 'files of a')
      same(watch.unknown.length, 0, 'unknown files')
      const change = changesOf(watch.agents.find(one => one.id === 'a')!.files.find(file => file.path.endsWith('main.txt'))!)[0]!
      same([change.added, change.removed], [1, 1], 'line counts')
    },
  },
  {
    name: 'changes made while two agents write are of unknown source, and the rest is not',
    run: async rig => {
      const first = await rig.bash('a', 'sh a.sh')
      await rig.write('early.txt', 'a alone\n')
      const second = await rig.bash('b', 'sh b.sh')
      await rig.write('middle.txt', 'who\n')
      await first.end()
      await rig.write('late.txt', 'b alone\n')
      await second.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), names(watch.unknown)], [['early.txt'], ['late.txt'], ['middle.txt']], 'groups')
      same(doubts(watch), ['overlap'], 'why unknown')
      same([...changesOf(watch.unknown[0]!)[0]!.running!].filter(id => id !== MAIN).sort(), ['a', 'b'], 'who was running')
    },
  },
  {
    name: 'a change with no command behind it is of unknown source',
    run: async rig => {
      await rig.write('mine.txt', 'typed by the user\n')
      const command = await rig.bash('a', 'sh a.sh')
      await command.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), names(watch.unknown), doubts(watch)], [[], ['mine.txt'], ['no-command']], 'groups')
    },
  },
  {
    name: 'a background command makes later Bash changes unknown until it ended',
    run: async rig => {
      const server = await rig.bash('a', 'sh serve.sh')
      await rig.write('before.txt', 'while it was still a call\n')
      await server.end({ backgroundTask: 'task1' })
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'who\n')
      await other.end()
      await rig.stop(['task1'])
      await rig.write('still.txt', 'who\n')
      await rig.stop([])
      const last = await rig.bash('b', 'sh b.sh')
      await rig.write('after.txt', 'b alone\n')
      await last.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b')], [['before.txt'], ['after.txt']], 'known')
      same([names(watch.unknown), doubts(watch)], [['during.txt', 'still.txt'], ['background', 'background']], 'unknown')
    },
  },
  {
    name: 'a command left running with & is a background command with no known end',
    run: async rig => {
      const server = await rig.bash('a', 'sh serve.sh &')
      await server.end()
      await rig.stop([])
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'who\n')
      await other.end()
      same(doubts(await rig.watch()), ['background'], 'why unknown')
    },
  },
  {
    name: "an edit during another agent's command goes to the editing agent",
    run: async rig => {
      const command = await rig.bash('a', 'sh a.sh')
      await rig.write('bash.txt', 'from a\n')
      await rig.edit('b', 'main.txt', 'first\nedited by b\n')
      await command.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), watch.unknown.length], [['bash.txt'], ['main.txt'], 0], 'groups')
    },
  },
  {
    name: "another agent's whole command inside an edit does not get the edit",
    run: async rig => {
      await rig.edit('b', 'main.txt', 'first\nedited by b\n', async () => {
        const command = await rig.bash('a', 'sh a.sh')
        await rig.write('bash.txt', 'from a\n')
        await command.end()
      })
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), watch.unknown.length], [['bash.txt'], ['main.txt'], 0], 'groups')
    },
  },
  {
    name: 'what stood in the file before an edit is not the editing agent\'s',
    run: async rig => {
      await rig.write('main.txt', 'first\nsecond\ntyped by the user\n')
      await rig.edit('b', 'main.txt', 'first\nsecond\ntyped by the user\nadded by b\n')
      const watch = await rig.watch()
      const change = changesOf(watch.agents.find(one => one.id === 'b')!.files[0]!)[0]!
      same([change.added, change.removed], [1, 0], 'what b changed')
      same(names(watch.unknown), ['main.txt'], 'unknown')
    },
  },
  {
    name: 'an edited file changed again outside any command is of unknown source, even while another agent runs one',
    run: async rig => {
      const command = await rig.bash('a', 'sh a.sh')
      await rig.edit('b', 'main.txt', 'first\nedited by b\n')
      await rig.write('main.txt', 'first\nEDITED BY B\n')
      await command.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), doubts(watch)], [[], ['main.txt'], ['after-edit']], 'groups')
    },
  },
  {
    name: 'a write that lands on top of an edit before its result is read stays out of the edit',
    run: async rig => {
      const command = await rig.bash('a', 'sh a.sh')
      await rig.edit('b', 'main.txt', 'first\nedited by b\n', () => rig.write('main.txt', 'first\nedited by b\nand by a\n'))
      await command.end()
      const watch = await rig.watch()
      const change = changesOf(watch.agents.find(one => one.id === 'b')!.files[0]!)
      same(change.map(one => [one.added, one.removed]), [[1, 1]], 'what b changed')
      same(names(watch.unknown), ['main.txt'], 'unknown')
    },
  },
  {
    name: 'a command wrongly skipped as read-only surfaces as unknown, and voids what another agent was given meanwhile',
    run: async rig => {
      const wrong = await rig.bash('a', 'cat main.txt')
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'who\n')
      await other.end()
      await rig.write('later.txt', 'a, but nobody saw\n')
      await wrong.end({ isReadOnly: false })
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b')], [[], []], 'known')
      same([names(watch.unknown), [...new Set(doubts(watch))]], [['during.txt', 'later.txt'], ['unconfirmed']], 'unknown')
    },
  },
  {
    name: 'a read-only command the engine confirms leaves other agents their changes',
    run: async rig => {
      const reading = await rig.bash('a', 'cat main.txt')
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'b\n')
      await other.end()
      await reading.end({ isReadOnly: true })
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['during.txt'], 0], 'groups')
    },
  },
  {
    name: 'secret, binary and large files are recorded without their content',
    run: async rig => {
      const command = await rig.bash('a', 'sh a.sh')
      await rig.write('.env', 'TOKEN=hunter2-by-bash\n')
      await rig.write('image.bin', 'PNG\0binary-marker')
      await rig.write('big.txt', 'large-marker\n'.repeat(100_000))
      await command.end()
      await rig.edit('a', 'server.pem', 'KEY hunter2-by-edit\n')
      await rig.edit('a', 'server.pem', 'KEY hunter2-edited-again\n')
      const heredoc = await rig.bash('a', "cat > .env <<'EOF'\nTOKEN=hunter2-in-command\nEOF")
      await rig.write('.env', 'TOKEN=hunter2-in-command\n')
      await heredoc.end()
      const watch = await rig.watch()
      const agent = watch.agents.find(one => one.id === 'a')!
      const reasons = agent.files.map(file => [file.path.split('/').at(-1), file.segments[0]!.withheld]).sort()
      same(reasons, [['.env', 'secret'], ['big.txt', 'large'], ['image.bin', 'binary'], ['server.pem', 'secret']], 'reasons')
      const stored = await rig.stored()
      for (const text of ['hunter2', 'binary-marker', 'large-marker']) same(stored.includes(text), false, `${text} on disk`)
    },
  },
  {
    name: 'ordinary content is kept, so the check for secrets can fail',
    run: async rig => {
      await rig.edit('a', 'plain.txt', 'ordinary-marker\n')
      await rig.watch()
      same((await rig.stored()).includes('ordinary-marker'), true, 'content on disk')
    },
  },
  {
    name: 'a commit after a change keeps the change and adds none',
    run: async rig => {
      const command = await rig.bash('a', 'sh a.sh')
      await rig.write('main.txt', 'first\nchanged\n')
      await command.end()
      const git = await rig.bash('a', 'git commit -am "feat: change"')
      await rig.commit()
      await git.end()
      const watch = await rig.watch()
      const file = watch.agents.find(one => one.id === 'a')!.files[0]!
      same([changesOf(file).length, file.segments[0]!.before !== null, watch.unknown.length], [1, true, 0], 'the change')
    },
  },
  {
    name: 'a deleted file is a change',
    run: async rig => {
      const command = await rig.bash('a', 'rm main.txt')
      await rig.remove('main.txt')
      await command.end()
      const file = (await rig.watch()).agents.find(one => one.id === 'a')!.files[0]!
      same([file.segments[0]!.after, file.segments[0]!.before === null], [null, false], 'sides')
    },
  },
  {
    name: 'an edit of an ignored file is listed apart from the project\'s',
    run: async rig => {
      await rig.edit('a', 'ignored/notes.txt', 'draft\n')
      const file = (await rig.watch()).agents.find(one => one.id === 'a')!.files[0]!
      same(file.place, 'ignored', 'place')
    },
  },
  {
    name: 'an edit while a gap is open gives nobody what was written inside the gap',
    run: async rig => {
      await rig.setBroken(true)
      const command = await rig.bash('a', 'sh a.sh')
      await rig.write('main.txt', 'first\nsecond\nnobody saw\n')
      await rig.setBroken(false)
      await rig.edit('b', 'main.txt', 'first\nsecond\nnobody saw\nby b\n')
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), watch.unknown.length], [[], ['main.txt'], 0], 'groups')
      await command.end()
    },
  },
  {
    name: 'a failing recorder opens a gap, attributes nothing across it, and recovers',
    run: async rig => {
      await rig.setBroken(true)
      const broken = await rig.bash('a', 'sh a.sh')
      await rig.write('lost.txt', 'nobody saw\n')
      await broken.end()
      const during = await rig.watch()
      same([during.gaps.length, during.gaps[0]?.to], [1, undefined], 'open gap')
      await rig.setBroken(false)
      const command = await rig.bash('a', 'sh a.sh')
      await rig.write('seen.txt', 'a\n')
      await command.end()
      const watch = await rig.watch()
      same([watch.gaps.length, typeof watch.gaps[0]?.to], [1, 'number'], 'closed gap')
      same([filesBy(watch, 'a'), watch.unknown.length], [['seen.txt'], 0], 'groups')
    },
  },
]
