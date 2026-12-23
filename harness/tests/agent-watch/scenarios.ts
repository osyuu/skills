import type { FileView, Watch } from '../../hooks/agent-watch/model'
import { MAIN, changesOf } from '../../hooks/agent-watch/model'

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
  /** Two agents' Write tools on one file at once: the second wrote on top before the first one's result was read, and ends last or first. */
  editTogether: (path: string, first: [agent: string, text: string], second: [agent: string, text: string], endsFirst?: 'second') => Promise<void>
  /** A new recorder takes over: in the next session (`/clear`), in the same one, or in the same one under a new engine. `running`: the subagents the engine still has. */
  restart: (how: 'clear' | 'reload' | 'resume', running?: string[]) => Promise<void>
  /** A Stop, with the background tasks the session still has. */
  stop: (tasks: string[]) => Promise<void>
  /** The engine's notice that a background task has ended. */
  notice: (task: string) => Promise<void>
  finish: (agent: string, answer: string) => Promise<void>
  watch: () => Promise<Watch>
  /** Everything this plugin wrote to disk, unpacked. */
  stored: () => Promise<string>
  /** A process whose shell is gone, as `x &` leaves one, started so many seconds ago; answers what ends it. */
  leave: (age?: number, what?: Left) => Promise<() => Promise<void>>
  /** From now on the system does not say which processes run. */
  hideProcesses: () => Promise<void>
  /** Breaks or mends git for the recorder. */
  setBroken: (isBroken: boolean) => Promise<void>
}

/** What `ps` shows of a process left behind: whose it is, its program, and its command line. */
export type Left = { by?: 'another session'; program?: string; line?: string; inGroupOf?: 'the last one' }

export type Scenario = { name: string; run: (rig: Rig) => Promise<void> }

const node = '/usr/local/bin/node'
const jdk = '/Library/Java/JavaVirtualMachines/jdk 21/Contents/Home/bin/java'
const roslyn = '/Users/x/Library/Application Support/dotnet/sdk/10.0.404/Roslyn/bincore/VBCSCompiler'
/** As `ps` shows them. */
const helpers: Left[] = [
  { program: roslyn, line: `${roslyn} -pipename:coX2nwa0P7nS4OEfrbrhWIOkGVJrz7eBmdAZcMt23wc` },
  { program: 'dotnet', line: 'dotnet exec /Applications/Unity Hub/DotNetSdkRoslyn/VBCSCompiler.dll -pipename:Lp+w2qGaR5MGK96W' },
  { program: '/usr/share/dotnet/dotnet', line: '/usr/share/dotnet/dotnet /usr/share/dotnet/sdk/10.0.404/MSBuild.dll /noautoresponse /nologo /nodemode:1 /nodeReuse:true /low:false' },
  { program: jdk, line: `${jdk} --add-opens java.base/java.util=ALL-UNNAMED -Xmx512m -cp /home/x/.gradle/wrapper/dists/gradle-8.10/lib/gradle-daemon-main-8.10.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.10` },
  { program: 'java', line: '/usr/bin/java -cp /home/x/kotlin-compiler-embeddable.jar -Djava.awt.headless=true org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath /tmp/k' },
  { program: 'adb', line: 'adb -L tcp:5037 fork-server server --reply-fd 4' },
  { program: '/opt/homebrew/bin/sccache', line: '/opt/homebrew/bin/sccache' },
  { program: 'watchman', line: '/usr/bin/watchman --foreground --logfile=/tmp/x/log' },
  { program: 'git-credential-', line: 'git-credential-cache--daemon /home/x/.cache/git/credential/socket' },
  { program: 'git', line: '/usr/bin/git fsmonitor--daemon run --detach --ipc-threads=8' },
]
/** Programs that name a helper, or are one's client, and write for themselves. */
const workers: Left[] = [
  { program: node, line: `${node} watch.js VBCSCompiler -pipename:x org.gradle.launcher.daemon.bootstrap.GradleDaemon` },
  { program: 'dotnet', line: 'dotnet /usr/share/dotnet/sdk/10.0.404/MSBuild.dll app.csproj /t:Build' },
  { program: 'dotnet', line: 'dotnet watch.dll --log /tmp/VBCSCompiler.dll -pipename:x' },
  { program: 'java', line: 'java -cp app.jar com.example.Watch org.gradle.launcher.daemon.bootstrap.GradleDaemon' },
  { program: 'adb', line: 'adb logcat' },
  { program: 'sccache', line: 'sccache rustc --crate-name app src/main.rs' },
  { program: 'git', line: 'git fetch origin' },
  // Over by the time its command line was asked for, with another of its group still there.
  { program: '', line: '' },
]

/** What `ps` tells: the shell that asks, the engine, and the processes left behind. */
export const processTable = () => {
  let count = 0
  const left = new Map<number, Left & { at: number; group: number; engine: string }>()
  let isHidden = false
  const row = (pid: number, group: number, at: number) => `${pid} ${group} 501 S ${new Date(at).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (\S+) GMT$/, '$1 $3 $2 $5 $4')}\n`
  return {
    leave: (at: number, engine: number, what: Left = {}) => {
      const pid = 100 + (count += 2)
      left.set(pid, { ...what, at, group: what.inGroupOf ? [...left.values()].at(-1)!.group : pid - 1, engine: what.by ?? String(engine) })
      return async () => void left.delete(pid)
    },
    hide: () => void (isHidden = true),
    others: ([asked, ...pids]: string[], engine: number) =>
      pids.map(Number).map(pid => {
        const one = left.get(pid)!
        return one.engine === (asked || String(engine)) ? `${pid}\t${one.program ?? 'node'}\t${one.line ?? 'node server.js'}\n` : `${pid}\n`
      }).join(''),
    text: () => {
      if (isHidden) throw new Error('ps: Operation not permitted')
      return `3 2\n${row(2, 2, 0)}${row(3, 2, 0)}${[...left].map(([pid, { at, group }]) => row(pid, group, at)).join('')}`
    },
  }
}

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
    name: 'a process a command left behind may write until the system no longer lists it',
    run: async rig => {
      const server = await rig.bash('a', 'sh serve.sh')
      const stop = await rig.leave()
      await server.end()
      await rig.stop([])
      for (const name of ['during.txt', 'still.txt', 'after.txt']) {
        if (name === 'after.txt') await stop()
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(name, 'who\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'a'), filesBy(watch, 'b'), names(watch.unknown), doubts(watch)], [[], ['after.txt'], ['during.txt', 'still.txt'], ['background', 'background']], 'groups')
    },
  },
  {
    name: 'what a process left behind wrote before it was seen gone stays unknown',
    run: async rig => {
      const server = await rig.bash('a', 'sh serve.sh')
      const stop = await rig.leave()
      await server.end()
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'who\n')
      await stop()
      await other.end()
      await rig.write('between.txt', 'who\n')
      await (await rig.bash('b', 'sh b.sh')).end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown)], [[], ['between.txt', 'during.txt']], 'groups')
    },
  },
  ...([
    ['its notice', async rig => rig.notice('task1')],
    ['a Stop that no longer lists it', async rig => rig.stop([])],
    ['a Stop after a reload', async rig => (await rig.restart('reload'), rig.stop([]))],
    ['a Stop after a clear', async rig => (await rig.restart('clear'), rig.stop([]))],
    ['a resume', async rig => rig.restart('resume')],
  ] as [string, (rig: Rig) => Promise<void>][]).map(([what, tell]): Scenario => ({
    name: `what a background command leaves behind may write on after ${what} told that the command ended, until it is gone`,
    run: async rig => {
      await (await rig.bash('a', 'sh dev.sh')).end({ backgroundTask: 'task1' })
      const stop = await rig.leave()
      await tell(rig)
      for (const name of ['who.txt', 'mine.txt']) {
        if (name === 'mine.txt') await stop()
        const other = await rig.bash('b', 'npm run build')
        await rig.write(name, 'x\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown), doubts(watch)], [['mine.txt'], ['who.txt'], ['background']], 'groups')
    },
  })),
  ...(['its notice', 'a Stop', 'a resume'] as const).map((what): Scenario => ({
    name: `a background command with & that left nothing leaves no doubt after ${what}`,
    run: async rig => {
      await rig.leave(3600)
      await (await rig.bash('a', 'node a.js & node b.js & wait')).end({ backgroundTask: 'task1' })
      await rig.leave(0, { by: 'another session' })
      await (what === 'its notice' ? rig.notice('task1') : what === 'a Stop' ? rig.stop([]) : rig.restart('resume'))
      const other = await rig.bash('b', 'npm run build')
      await rig.write('mine.txt', 'b\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
    },
  })),
  {
    name: 'where the system does not say which processes run, a background command with & may write on after its end, and no other',
    run: async rig => {
      await rig.hideProcesses()
      for (const [name, before] of [['mine.txt', 'sh serve.sh'], ['who.txt', 'sh serve.sh &']] as const) {
        await (await rig.bash('a', before)).end({ backgroundTask: name })
        await rig.notice(name)
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(name, 'who\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown)], [['mine.txt'], ['who.txt']], 'groups')
    },
  },
  {
    name: 'a build or helper server left behind leaves no doubt, unless its group holds another process',
    run: async rig => {
      for (const [n, helper] of helpers.entries()) {
        const build = await rig.bash('a', 'make app')
        await rig.leave(0, helper)
        await build.end()
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(`${n}.txt`, 'b\n')
        await other.end()
      }
      const build = await rig.bash('a', 'make app')
      await rig.leave(0, helpers[0])
      await rig.leave(0, { inGroupOf: 'the last one' })
      await build.end()
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('who.txt', 'who\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown)], [helpers.map((_, n) => `${n}.txt`).sort(), ['who.txt']], 'groups')
    },
  },
  {
    name: 'a program that only names such a server, or is its client, may write',
    run: async rig => {
      for (const [n, worker] of workers.entries()) {
        const build = await rig.bash('a', 'make app')
        const stop = await rig.leave(0, worker)
        await build.end()
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(`${n}.txt`, 'who\n')
        await other.end()
        await stop()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown)], [[], workers.map((_, n) => `${n}.txt`).sort()], 'groups')
    },
  },
  {
    name: 'a server killed at the end of its command, still dying then, leaves no doubt over the next command',
    run: async rig => {
      const server = await rig.bash('a', 'sh serve.sh & sleep 1; kill $!')
      const stop = await rig.leave()
      await server.end()
      await stop()
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('mine.txt', 'b\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
    },
  },
  {
    name: 'a command with & that left nothing, a process older than the command, and one of another session leave no doubt',
    run: async rig => {
      await rig.leave(3600)
      const serve = await rig.bash('a', 'sh serve.sh &')
      await rig.leave(0, { by: 'another session' })
      await serve.end()
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('mine.txt', 'b\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
    },
  },
  {
    name: 'where the system does not say which processes run, a command with & may write for the rest of the session, and no other',
    run: async rig => {
      await rig.hideProcesses()
      await (await rig.bash('a', 'sh a.sh')).end()
      for (const [name, before] of [['mine.txt', 'sh a.sh'], ['who.txt', 'sh serve.sh &'], ['later.txt', 'sh a.sh']] as const) {
        await (await rig.bash('a', before)).end()
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(name, 'who\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown)], [['mine.txt'], ['later.txt', 'who.txt']], 'groups')
    },
  },
  ...(['clear', 'reload', 'resume'] as const).map((how): Scenario => ({
    name: `after a ${how} the system is asked again about a process left behind`,
    run: async rig => {
      const stops = []
      for (const command of ['sh serve.sh', 'sh watch.sh']) {
        const server = await rig.bash('a', command)
        stops.push(await rig.leave())
        await server.end()
      }
      await stops[0]!()
      await rig.restart(how)
      for (const name of ['who.txt', 'mine.txt']) {
        if (name === 'mine.txt') await stops[1]!()
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(name, 'x\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown), doubts(watch)], [['mine.txt'], ['who.txt'], ['background']], 'groups')
    },
  })),
  ...(['clear', 'reload'] as const).map((how): Scenario => ({
    name: `a background command outlives a ${how}, until a Stop no longer lists it`,
    run: async rig => {
      await (await rig.bash('a', 'sh serve.sh')).end({ backgroundTask: 'task1' })
      await rig.restart(how)
      for (const [name, tasks] of [['soon.txt', ['task1']], ['during.txt', ['task1']], ['after.txt', []]] as const) {
        if (name !== 'soon.txt') await rig.stop([...tasks])
        const other = await rig.bash('b', 'sh b.sh')
        await rig.write(name, 'who\n')
        await other.end()
      }
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), names(watch.unknown), doubts(watch)], [['after.txt'], ['during.txt', 'soon.txt'], ['background', 'background']], 'groups')
    },
  })),
  ...(['clear', 'reload'] as const).flatMap((how): Scenario[] => [
    {
      name: `a command under way at a ${how} may have written anything until it ended`,
      run: async rig => {
        const under = await rig.bash('a', 'sh gen.sh')
        await rig.restart(how)
        for (const name of ['who.txt', 'mine.txt']) {
          const other = await rig.bash('b', 'npm run build')
          await rig.write(name, 'x\n')
          await other.end()
          if (name === 'who.txt') await under.end()
        }
        const watch = await rig.watch()
        same([filesBy(watch, 'a'), filesBy(watch, 'b'), names(watch.unknown), doubts(watch)], [[], ['mine.txt'], ['who.txt'], ['background']], 'groups')
        same(watch.agents.find(one => one.id === 'a')!.lines.length, 1, 'the command is listed')
      },
    },
    {
      name: `a command that ended before a ${how} leaves no doubt after it`,
      run: async rig => {
        await (await rig.bash('a', 'sh gen.sh')).end()
        await (await rig.bash(MAIN, 'npm test')).end({ exitCode: 1 })
        await rig.restart(how)
        const other = await rig.bash('b', 'npm run build')
        await rig.write('mine.txt', 'x\n')
        await other.end()
        const watch = await rig.watch()
        same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
      },
    },
    {
      name: `a subagent's command under way at a ${how} outlives the main agent's turn, and ends with the subagent`,
      run: async rig => {
        const under = await rig.bash('a', 'sh gen.sh')
        await rig.restart(how, ['a', 'c'])
        for (const [name, ending] of [['who.txt', MAIN], ['mine.txt', 'a']] as const) {
          await rig.finish(ending, 'done')
          const other = await rig.bash('b', 'npm run build')
          await rig.write(name, 'x\n')
          await other.end()
        }
        const watch = await rig.watch()
        same([filesBy(watch, 'b'), names(watch.unknown)], [['mine.txt'], ['who.txt']], 'groups')
        await under.end()
      },
    },
    {
      name: `the main agent's command cut off by a ${how} is over with its next turn, though a subagent runs on`,
      run: async rig => {
        const under = await rig.bash(MAIN, 'sh gen.sh')
        await rig.restart(how, ['c'])
        await rig.finish(MAIN, 'done')
        const other = await rig.bash('b', 'npm run build')
        await rig.write('mine.txt', 'x\n')
        await other.end()
        const watch = await rig.watch()
        same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
        await under.end()
      },
    },
  ]),
  {
    name: 'a command under way does not outlive the engine that ran it',
    run: async rig => {
      const under = await rig.bash('a', 'sh gen.sh')
      await rig.restart('resume')
      const other = await rig.bash('b', 'npm run build')
      await rig.write('mine.txt', 'x\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
      await under.end()
    },
  },
  {
    name: 'a background task only the engine knows of is a possible writer; one it said has ended is not',
    run: async rig => {
      await rig.stop(['task9'])
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('during.txt', 'who\n')
      await other.end()
      same(doubts(await rig.watch()), ['background'], 'why unknown')
    },
  },
  {
    name: 'a background command does not outlive the engine that ran it',
    run: async rig => {
      await (await rig.bash('a', 'npm run dev')).end({ backgroundTask: 'task1' })
      await rig.restart('resume')
      const other = await rig.bash('b', 'sh b.sh')
      await rig.write('mine.txt', 'b\n')
      await other.end()
      const watch = await rig.watch()
      same([filesBy(watch, 'b'), watch.unknown.length], [['mine.txt'], 0], 'groups')
    },
  },
  ...([undefined, 'second'] as const).map((endsFirst): Scenario => ({
    name: `two agents writing one file at once each own only their line, the ${endsFirst ?? 'first'} ending first`,
    run: async rig => {
      await rig.editTogether('main.txt', ['a', 'first\nsecond\nby a\n'], ['b', 'first\nsecond\nby a\nby b\n'], endsFirst)
      const watch = await rig.watch()
      const counts = (agent: string) => watch.agents.find(one => one.id === agent)!.files.flatMap(changesOf).map(one => [one.added, one.removed])
      same([counts('a'), counts('b'), names(watch.unknown)], [[[1, 0]], [[1, 0]], []], 'groups')
    },
  })),
  {
    name: 'changes after a test run are told even when the same step came before it',
    run: async rig => {
      const command = await rig.bash('a', 'rm old.txt; npm test; rm main.txt')
      await rig.remove('main.txt')
      await command.end({ output: 'Tests:       5 passed, 5 total' })
      const facts = (await rig.watch()).agents.find(one => one.id === 'a')!.facts
      same(facts.at(-1)!.includes('可能有些在測試之後'), true, JSON.stringify(facts))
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
      await rig.write('id_ecdsa', 'KEY hunter2-by-bash\n')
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
      same(reasons, [['.env', 'secret'], ['big.txt', 'large'], ['id_ecdsa', 'secret'], ['image.bin', 'binary'], ['server.pem', 'secret']], 'reasons')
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
