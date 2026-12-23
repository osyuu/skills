// The stories of scenarios.ts against real git: `node --test tests/real-git.mjs`.
// `claude plugin test` cannot reach a process or a disk, so there they run on fake-world.ts.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { describe, test } from 'node:test'
import zlib from 'node:zlib'

registerHooks({
  resolve: (specifier, context, next) => next(/^(?:\.\.?\/)+[^.]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
})
const { classify, mayCarrySecret, testOutcome } = await import('../../hooks/agent-watch/classify.ts')
const { openLog } = await import('../../hooks/agent-watch/log.ts')
const { fold } = await import('../../hooks/agent-watch/model.ts')
const { createRecorder } = await import('../../hooks/agent-watch/recorder.ts')
const { diffText } = await import('../../hooks/agent-watch/snapshot.ts')
const { processTable, scenarios } = await import('./scenarios.ts')

const run = (argv, { cwd, env, stdin = '', timeoutMs = 30_000 } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(error)
      else resolve({ exitCode: error?.code ?? 0, stdout, stderr, isStdoutTruncated: false })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString()

const trace = process.env.TRACE
const makeRig = async (setUp = {}) => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-watch-')))
  const [root, folder] = [path.join(top, 'project'), path.join(top, 'data')]
  fs.mkdirSync(root)
  fs.mkdirSync(folder)
  git(root, 'init', '-q', ...(setUp.init ?? []))
  fs.writeFileSync(path.join(root, 'main.txt'), 'first\nsecond\n')
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored/\n')
  setUp.prepare?.(root)
  if (setUp.commits !== false) {
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'chore: start')
  }
  setUp.committed?.(root)

  let isBroken = false
  let engine = 1
  let subagents = []
  let now = Date.now()
  const processes = processTable()
  const answer = async text => ({ exitCode: 0, stdout: text(), stderr: '', isStdoutTruncated: false })
  const host = {
    run: (argv, init) => (argv[3] === 'owner' ? answer(() => `${engine}\n`) : argv[3] === 'processes' && !setUp.hasRealProcesses ? answer(processes.text) : argv[3] === 'others' && !setUp.hasRealProcesses ? answer(() => processes.others(argv.slice(4), engine)) : isBroken && argv[0] !== 'tee' ? Promise.reject(new Error('git is broken')) : run(argv, init).then(result => (argv[3] === 'processes' ? withoutOthers(result) : result)).then(result => (trace && result.exitCode && console.log(argv.slice(0, 1), argv.slice(3), result.stderr), result))),
    read: async file => fs.readFileSync(file, 'utf8'),
    exists: async file => fs.existsSync(file),
    list: async () => [],
    modifiedAt: async file => fs.statSync(file).mtimeMs,
    realPath: async file => (fs.existsSync(file) ? fs.realpathSync(file) : undefined),
    agents: async () => subagents.map(id => ({ id, name: id, isRunning: true })),
    now: async () => (now = Math.max(now + 1, setUp.hasRealProcesses ? Date.now() : 0)),
    sleep: ms => new Promise(done => setTimeout(done, ms).unref()),
  }
  const log = await openLog(host, folder, () => {})
  let recorder = createRecorder(host, log, folder, root)
  await recorder.start(root)
  await recorder.settled()

  let calls = 0
  const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => path.join(one.parentPath, one.name))
  const write = async (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  let current = folder
  return {
    root, folder, host, log, top,
    get recorder() {
      return recorder
    },
    restart: async (how, running = []) => {
      subagents = running
      await recorder.settled()
      if (how === 'resume') engine += 1
      if (how === 'clear') {
        current = path.join(top, 'data-2')
        fs.mkdirSync(current)
      }
      recorder = createRecorder(host, await openLog(host, current, () => {}), current, root, how === 'clear' ? recorder.legacy() : undefined)
      await recorder.start(root)
      await recorder.settled()
    },
    editTogether: async (name, [first, text], [second, onTop], endsFirst) => {
      const file = path.join(root, name)
      const before = fs.readFileSync(file, 'utf8')
      const [a, b] = [first, second].map(agent => ({ id: `call${(calls += 1)}`, agent, at: now, cwd: root }))
      await recorder.beginEdit(a, file)
      await recorder.beginEdit(b, file)
      await write(name, text)
      await write(name, onTop)
      const ends = [() => recorder.endEdit(a, file, { before, after: text }), () => recorder.endEdit(b, file, { before: text, after: onTop })]
      for (const end of endsFirst ? ends.reverse() : ends) await end()
      for (const { id } of [a, b]) recorder.settleEdit(id)
    },
    write,
    remove: async name => fs.rmSync(path.join(root, name)),
    commit: async () => {
      git(root, 'add', '-A')
      git(root, 'commit', '-qm', 'feat: change')
    },
    bash: async (agent, command) => {
      const call = { id: `call${(calls += 1)}`, agent, at: await host.now(), cwd: root, command }
      await recorder.beginCommand(call)
      return {
        end: async ({ output = '', isReadOnly = false, backgroundTask, exitCode = 0 } = {}) => {
          await recorder.endCommand(call, { output, hasFailed: exitCode !== 0, isUnfinished: backgroundTask !== undefined, isReadOnly, backgroundTask })
          await recorder.settled()
        },
      }
    },
    edit: async (agent, name, text, during = async () => {}) => {
      const call = { id: `call${(calls += 1)}`, agent, at: await host.now(), cwd: root }
      const file = path.join(root, name)
      await recorder.beginEdit(call, file)
      const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
      await write(name, text)
      await during()
      await recorder.endEdit(call, file, { before, after: text })
      recorder.settleEdit(call.id)
    },
    stop: async tasks => {
      await recorder.settled()
      await recorder.setBackground(tasks.map(id => ({ id, type: 'shell' })))
      await recorder.settled()
    },
    notice: async task => {
      await recorder.settled()
      await recorder.endBackground(task)
      await recorder.settled()
    },
    finish: (agent, answer) => recorder.endAgent(agent, answer),
    watch: async () => {
      await recorder.settled()
      return fold(fs.readFileSync(path.join(current, 'log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
    },
    stored: async () =>
      files(folder).map(file => {
        const bytes = fs.readFileSync(file)
        try {
          return zlib.inflateSync(bytes).toString('latin1')
        } catch {
          return bytes.toString('latin1')
        }
      }).join('\n'),
    leave: async (age = 0, what) => processes.leave(now - age * 1_000, engine, what),
    hideProcesses: async () => processes.hide(),
    setBroken: async value => {
      await recorder.settled()
      isBroken = value
    },
  }
}

const stories = []
const story = (name, setUp, body, list = stories) =>
  list.push(() => test(name, async () => {
    const rig = await makeRig(setUp)
    try {
      await body(rig)
    } finally {
      await rig.recorder.settled()
      fs.rmSync(rig.top, { recursive: true, force: true })
    }
  }))

for (const scenario of scenarios) story(scenario.name, {}, scenario.run)

const byBash = async (rig, name, text) => {
  const command = await rig.bash('a', 'sh a.sh')
  await rig.write(name, text)
  await command.end()
}
const fileOf = (watch, name) => watch.agents.find(one => one.id === 'a')?.files.find(file => file.path.endsWith(`/${name}`))

for (const [name, setUp] of [
  ['a repository with no commits', { commits: false }],
  ['a sha256 repository', { init: ['--object-format=sha256'] }],
]) {
  story(`${name} is recorded`, setUp, async rig => {
    await byBash(rig, 'main.txt', 'first\nchanged\n')
    const [segment] = fileOf(await rig.watch(), 'main.txt').segments
    assert.equal(await diffText(rig.host, segment.store, segment.before, segment.after), '@@ -1,2 +1,2 @@\n first\n-second\n+changed\n')
  })
}

story('the project keeps its own index, refs and objects', {}, async rig => {
  const state = () => [git(rig.root, 'count-objects', '-v'), git(rig.root, 'for-each-ref'), fs.readFileSync(path.join(rig.root, '.git/index')).toString('base64')]
  const before = state()
  await byBash(rig, 'new.txt', 'new\n')
  await rig.edit('a', 'main.txt', 'edited\n')
  await rig.watch()
  assert.deepEqual(state(), before)
})

story('a diff is still readable after the change was committed and the work tree is gone', {}, async rig => {
  await byBash(rig, 'main.txt', 'first\nchanged\n')
  await rig.commit()
  const [segment] = fileOf(await rig.watch(), 'main.txt').segments
  fs.renameSync(rig.root, `${rig.root}-gone`)
  fs.mkdirSync(rig.root)
  fs.cpSync(`${rig.root}-gone/.git`, path.join(rig.root, '.git'), { recursive: true })
  assert.match(await diffText(rig.host, segment.store, segment.before, segment.after), /^@@ .*\n first\n-second\n\+changed\n$/)
})

story('a CRLF file edited by a tool that reports LF shows only the edited line', {}, async rig => {
  await byBash(rig, 'crlf.txt', 'one\r\ntwo\r\n')
  const call = { id: 'crlf', agent: 'a', at: await rig.host.now(), cwd: rig.root }
  const file = path.join(rig.root, 'crlf.txt')
  await rig.recorder.beginEdit(call, file)
  await rig.write('crlf.txt', 'one\r\nTWO\r\n')
  await rig.recorder.endEdit(call, file, { before: 'one\ntwo\n', after: 'one\nTWO\n' })
  const watch = await rig.watch()
  if (trace) console.log(JSON.stringify(watch.agents, null, 1))
  assert.equal(watch.unknown.length, 0)
  assert.deepEqual(fileOf(watch, 'crlf.txt').segments[0].changes.map(({ added, removed }) => [added, removed]), [[2, 0], [1, 1]])
})

for (const endsFirst of [undefined, 'second']) {
  story(`two agents editing one CRLF file at once each own only their line, the ${endsFirst ?? 'first'} ending first`, {}, async rig => {
    await byBash(rig, 'crlf.txt', 'one\r\ntwo\r\n')
    const file = path.join(rig.root, 'crlf.txt')
    const [a, b] = ['b', 'c'].map(agent => ({ id: agent, agent, at: 1, cwd: rig.root }))
    await rig.recorder.beginEdit(a, file)
    await rig.recorder.beginEdit(b, file)
    await rig.write('crlf.txt', 'one\r\ntwo\r\nby b\r\nby c\r\n')
    const ends = [
      () => rig.recorder.endEdit(a, file, { before: 'one\ntwo\n', after: 'one\ntwo\nby b\n' }),
      () => rig.recorder.endEdit(b, file, { before: 'one\ntwo\nby b\n', after: 'one\ntwo\nby b\nby c\n' }),
    ]
    for (const end of endsFirst ? ends.reverse() : ends) await end()
    const watch = await rig.watch()
    const counts = agent => watch.agents.find(one => one.id === agent).files.flatMap(one => one.segments).flatMap(one => one.changes).map(({ added, removed }) => [added, removed])
    assert.deepEqual([counts('b'), counts('c'), watch.unknown.length], [[[1, 0]], [[1, 0]], 0])
  })
}

story("an agent's own worktree is its own tree, and a command elsewhere that names it shares the doubt", {}, async rig => {
  const tree = path.join(rig.top, 'agent-b-tree')
  git(rig.root, 'worktree', 'add', '-q', tree)
  const at = async (agent, cwd, command) => {
    const call = { id: `${agent}-${command}`, agent, at: await rig.host.now(), cwd, command }
    await rig.recorder.beginCommand(call)
    return () => rig.recorder.endCommand(call, { output: '', hasFailed: false, isUnfinished: false, isReadOnly: false })
  }
  const endA = await at('a', rig.root, 'sh a.sh')
  const endB = await at('b', tree, 'sh b.sh')
  fs.writeFileSync(path.join(rig.root, 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(tree, 'b.txt'), 'b\n')
  await endA()
  await endB()
  const reach = await at('a', rig.root, 'cp a.txt ../agent-b-tree/')
  const again = await at('b', tree, 'sh b2.sh')
  fs.writeFileSync(path.join(tree, 'who.txt'), '?\n')
  await reach()
  await again()
  const watch = await rig.watch()
  const names = files => files.map(file => path.basename(file.path))
  const b = watch.agents.find(one => one.id === 'b')
  assert.deepEqual([names(watch.agents.find(one => one.id === 'a').files), names(b.files), b.isWorktree, names(watch.unknown)], [['a.txt'], ['b.txt'], true, ['who.txt']])
})

story('odd names, links and nested repositories do not stop the recording', {}, async rig => {
  const command = await rig.bash('a', 'sh a.sh')
  await rig.write('-n', 'dash\n')
  await rig.write('a "quoted"\nname.key', 'KEY hunter2\n')
  await rig.write('空白 檔.txt', 'text\n')
  fs.symlinkSync('main.txt', path.join(rig.root, 'link.env'))
  fs.symlinkSync('nowhere', path.join(rig.root, '.env.link'))
  fs.mkdirSync(path.join(rig.root, 'inner'))
  git(path.join(rig.root, 'inner'), 'init', '-q')
  await rig.write('inner/file.txt', 'inner\n')
  await command.end()
  const watch = await rig.watch()
  assert.deepEqual(watch.gaps, [])
  assert.equal(watch.agents.find(one => one.id === 'a').files.length, 5)
  assert.equal((await rig.stored()).includes('hunter2'), false)
})

story('a file turned into a folder and an executable bit are changes', {}, async rig => {
  const command = await rig.bash('a', 'sh a.sh')
  await rig.remove('main.txt')
  await rig.write('main.txt/inside.txt', 'inside\n')
  fs.chmodSync(path.join(rig.root, '.gitignore'), 0o755)
  await command.end()
  const watch = await rig.watch()
  assert.deepEqual(watch.gaps, [])
  assert.deepEqual(fileOf(watch, '.gitignore').segments[0].after.mode, '100755')
  assert.ok(fileOf(watch, 'main.txt') && fileOf(watch, 'main.txt/inside.txt'))
})

story('outside a git project edits are kept and the diff is readable', {}, async rig => {
  const file = path.join(rig.top, 'outside.txt')
  fs.writeFileSync(file, 'old\n')
  const call = { id: 'out', agent: 'a', at: await rig.host.now(), cwd: rig.root }
  await rig.recorder.beginEdit(call, file)
  fs.writeFileSync(file, 'new\n')
  await rig.recorder.endEdit(call, file, { before: 'old\n', after: 'new\n' })
  const found = fileOf(await rig.watch(), 'outside.txt')
  assert.equal(found.place, 'outside')
  const [segment] = found.segments
  assert.equal(await diffText(rig.host, segment.store, segment.before, segment.after), '@@ -1 +1 @@\n-old\n+new\n')
})

const START = { output: '', hasFailed: false, isUnfinished: false, isReadOnly: false }
let ids = 0
const command = async (rig, agent, cwd, text) => {
  const call = { id: `c${(ids += 1)}`, agent, at: await rig.host.now(), cwd, command: text }
  await rig.recorder.beginCommand(call)
  return () => rig.recorder.endCommand(call, START)
}
/** The process groups of the commands run here. */
const shells = new Set()
/** Other programs on this machine may leave processes behind at any moment too: without those, the answer is the same each time. */
const withoutOthers = result => {
  const [head, ...rows] = result.stdout.split('\n')
  return { ...result, stdout: [head, ...rows.filter(row => {
    const [pid, group] = row.trim().split(/\s+/)
    return pid === group || head.split(' ').includes(pid) || shells.has(Number(group))
  })].join('\n') }
}
/** As the engine runs a command: in a shell that leads its own process group. */
const shell = (text, cwd, engine = process.pid) => new Promise(done => {
  const child = spawn('bash', ['-c', text], { cwd, env: { ...process.env, CLAUDE_PID: engine }, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  shells.add(child.pid)
  let stdout = ''
  child.stdout.on('data', piece => (stdout += piece))
  child.on('exit', code => done({ stdout, code }))
})
const really = async (rig, agent, text) => {
  const end = await command(rig, agent, rig.root, text)
  const ran = await shell(text, rig.root)
  await end()
  return ran
}
const workTree = (rig, name) => {
  const tree = path.join(rig.top, name)
  git(rig.root, 'worktree', 'add', '-q', '-b', name.replace(' ', '-'), tree)
  return tree
}
const by = (watch, agent) => (watch.agents.find(one => one.id === agent)?.files ?? []).map(file => path.basename(file.path)).sort()
const unknownOf = watch => watch.unknown.map(file => [path.basename(file.path), file.segments[0].changes[0].doubt])

for (const [name, start, doubt] of [
  ['a command that names it', rig => command(rig, 'a', rig.root, 'sh gen.sh ../late-tree'), 'overlap'],
  ['a Monitor task', async rig => (await rig.recorder.startBackground('mon1', await rig.host.now()), () => rig.recorder.endBackground('mon1')), 'background'],
  ['an MCP call', async rig => (await rig.recorder.beginOpaque('m1', 'a'), () => rig.recorder.endOpaque('m1')), 'background'],
]) {
  story(`a work tree first met during ${name} knows that writer, and forgets it once it ended`, {}, async rig => {
    const tree = workTree(rig, 'late-tree')
    const end = await start(rig)
    const endB = await command(rig, 'b', tree, 'sh b.sh')
    fs.writeFileSync(path.join(tree, 'who.txt'), '?\n')
    await endB()
    await end()
    await rig.recorder.settled()
    const again = await command(rig, 'b', tree, 'sh b.sh')
    fs.writeFileSync(path.join(tree, 'mine.txt'), 'b\n')
    await again()
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'b'), unknownOf(watch)], [['mine.txt'], [['who.txt', doubt]]])
  })
}

story('what one of two background commands in different work trees left counts in both, when they ended together', {}, async rig => {
  const tree = workTree(rig, 'other-tree')
  for (const [task, cwd] of [['task1', rig.root], ['task2', tree]]) {
    const call = { id: task, agent: 'a', at: await rig.host.now(), cwd, command: 'sh dev.sh' }
    await rig.recorder.beginCommand(call)
    await rig.recorder.endCommand(call, { ...START, isUnfinished: true, backgroundTask: task })
  }
  await rig.leave()
  await rig.stop([])
  for (const cwd of [rig.root, tree]) {
    const end = await command(rig, 'b', cwd, 'sh b.sh')
    fs.writeFileSync(path.join(cwd, 'who.txt'), '?\n')
    await end()
  }
  assert.deepEqual(unknownOf(await rig.watch()), [['who.txt', 'background'], ['who.txt', 'background']])
})

for (const spelled of ['tree\\ b', '"tree b"', 'tree" "b']) {
  story(`a work tree named as ${spelled} is named`, {}, async rig => {
    const tree = workTree(rig, 'tree b')
    await (await command(rig, 'b', tree, 'sh 0.sh'))()
    const endA = await command(rig, 'a', rig.root, `cp main.txt ${rig.top}/${spelled}/from-a.txt`)
    const endB = await command(rig, 'b', tree, 'sh b.sh')
    fs.writeFileSync(path.join(tree, 'from-a.txt'), 'a\n')
    await endA()
    await endB()
    assert.deepEqual(unknownOf(await rig.watch()), [['from-a.txt', 'overlap']])
  })
}

for (const [text, gaps] of [['sh gen.sh && git commit -am x && git worktree remove .', 1], ['git worktree remove .', 0]]) {
  story(`a work tree gone after \`${text}\` leaves ${gaps} gaps`, {}, async rig => {
    const tree = workTree(rig, 'short-lived')
    const end = await command(rig, 'b', tree, text)
    git(rig.root, 'worktree', 'remove', '--force', tree)
    await end()
    const watch = await rig.watch()
    assert.equal(watch.gaps.length, gaps)
    if (gaps > 0) assert.ok(watch.gaps[0].to > watch.gaps[0].at)
  })
}

story('a Write into new folders behind a link is the project\'s, and only the writer\'s', {}, async rig => {
  const link = path.join(rig.top, 'link')
  fs.symlinkSync(rig.root, link)
  const end = await command(rig, 'a', rig.root, 'npm run build')
  const file = path.join(link, 'new/deeper/f.txt')
  const call = { id: 'w', agent: 'b', at: await rig.host.now(), cwd: rig.root }
  await rig.recorder.beginEdit(call, file)
  await rig.write('new/deeper/f.txt', 'by b\n')
  await rig.recorder.endEdit(call, file, { before: null, after: 'by b\n' })
  await end()
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'a'), by(watch, 'b'), watch.unknown.length], [[], ['f.txt'], 0])
  assert.equal(watch.agents.find(one => one.id === 'b').files[0].place, 'project')
})

story('a secret file edited through a link keeps its content out, also when Bash writes it later', {}, async rig => {
  await rig.write('shared/dev-settings', 'x\n')
  fs.symlinkSync('shared/dev-settings', path.join(rig.root, '.env'))
  await rig.edit('a', '.env', 'TOKEN=hunter2\n')
  await byBash(rig, 'shared/dev-settings', 'TOKEN=hunter2-again\n')
  assert.equal(fileOf(await rig.watch(), 'dev-settings').segments.at(-1).withheld, 'secret')
  assert.equal((await rig.stored()).includes('hunter2'), false)
})

const sealed = root => {
  git(root, 'config', 'filter.git-crypt.clean', 'tr a-z A-Z')
  git(root, 'config', 'filter.git-crypt.smudge', 'tr A-Z a-z')
  git(root, 'config', 'filter.nbstripout.clean', 'cat')
  fs.writeFileSync(path.join(root, '.gitattributes'), '*.yml filter=git-crypt\n*.nb filter=nbstripout\n*.big filter=lfs\n')
}
const sealedProject = {
  prepare: root => {
    sealed(root)
    fs.writeFileSync(path.join(root, 'prod.yml'), 'password: old\n')
    fs.writeFileSync(path.join(root, 'dev settings'), 'x\n')
    fs.symlinkSync('dev settings', path.join(root, '.env'))
  },
}
for (const text of ["echo 'password: hunter2' > prod.yml", `cat > "$PWD/PROD.yml" <<'EOF'\nhunter2\nEOF`, "echo hunter2 > dev\\ settings", "echo hunter2 | tee 'dev settings'"]) {
  story(`the text of \`${text.split('\n')[0]}\` is not kept: the file is a secret`, sealedProject, async rig => {
    await rig.edit('a', '.env', 'TOKEN=1\n')
    await (await rig.bash('a', text)).end()
    await (await rig.bash('a', `${text} &`)).end({ backgroundTask: 'task1' })
    await rig.bash('b', text)
    const watch = await rig.watch()
    assert.equal((await rig.stored()).includes('hunter2'), false)
    assert.ok(watch.agents.find(one => one.id === 'a').lines.flatMap(line => line.actions).slice(1).every(action => action.isCommandWithheld))
  })
}
story('a command that names no secret file keeps its text', sealedProject, async rig => {
  await rig.edit('a', '.env', 'TOKEN=1\n')
  const texts = ['echo x > my-prod.yml.txt', 'sh prod.sh', 'echo settings > notes.txt', 'cat prod.yml']
  for (const text of texts) await (await rig.bash('b', text)).end({ isReadOnly: text.startsWith('cat') })
  assert.deepEqual((await rig.watch()).agents.find(one => one.id === 'b').lines.flatMap(line => line.actions).map(action => action.command), texts)
})

const elsewhere = {
  'a linked worktree': rig => workTree(rig, 'not-met'),
  'a nested repository': rig => {
    const inner = path.join(rig.root, 'inner')
    fs.mkdirSync(inner)
    git(inner, 'init', '-q')
    sealed(inner)
    return inner
  },
}
for (const [where, make] of Object.entries(elsewhere)) {
  story(`an edit in ${where} nobody ran a command in keeps the content only of files without an encrypting filter`, sealedProject, async rig => {
    const tree = make(rig)
    const files = { 'prod.yml': 'hunter2', 'new/deeper/other.yml': 'hunter2', 'plain.txt': 'kept-plain', 'book.nb': 'kept-book', 'film.big': 'kept-film' }
    for (const [name, text] of Object.entries(files)) await rig.edit('a', path.relative(rig.root, path.join(tree, name)), `${text}\n`)
    const watch = await rig.watch()
    const stored = await rig.stored()
    assert.deepEqual([...new Set(Object.values(files))].filter(text => stored.includes(text)), ['kept-plain', 'kept-book', 'kept-film'])
    assert.deepEqual(['prod.yml', 'other.yml', 'plain.txt'].map(name => fileOf(watch, name).segments[0].withheld), ['secret', 'secret', undefined])
  })
}
story('an edit in a repository git cannot read keeps no content', {}, async rig => {
  const tree = path.join(rig.top, 'broken')
  fs.mkdirSync(tree)
  git(tree, 'init', '-q')
  fs.writeFileSync(path.join(tree, '.git/config'), '[bad\n')
  await rig.edit('a', '../broken/prod.yml', 'hunter2\n')
  assert.equal(fileOf(await rig.watch(), 'prod.yml').segments[0].withheld, 'secret')
  assert.equal((await rig.stored()).includes('hunter2'), false)
})

for (const how of ['clear', 'reload']) {
  story(`an MCP call under way at a ${how} may have written anything until it ended`, {}, async rig => {
    await rig.recorder.beginOpaque('m0', 'main')
    await rig.recorder.beginOpaque('m1', 'main')
    await rig.recorder.endOpaque('m0')
    await rig.restart(how)
    for (const name of ['who.txt', 'mine.txt']) {
      const end = await command(rig, 'b', rig.root, 'npm run build')
      await rig.write(name, 'x\n')
      await end()
      if (name === 'who.txt') await rig.recorder.endOpaque('m1')
    }
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'b'), unknownOf(watch)], [['mine.txt'], [['who.txt', 'background']]])
  })
}

story('the recorder a reload left behind finishes its call without a trace', {}, async rig => {
  const call = { id: 'under', agent: 'a', at: await rig.host.now(), cwd: rig.root, command: 'sh gen.sh' }
  const left = rig.recorder
  await left.beginCommand(call)
  await rig.restart('reload')
  const end = await command(rig, 'b', rig.root, 'npm run build')
  await rig.write('who.txt', 'x\n')
  // As a real reload goes: the old module's hook ends first, then the new one hears PostToolUse.
  await left.endCommand(call, START)
  await left.settled()
  assert.deepEqual(fold(rig.log.entries).gaps.map(gap => gap.to), [undefined])
  await rig.recorder.endCommand(call, START)
  await end()
  await rig.restart('reload')
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'a'), by(watch, 'b'), unknownOf(watch)], [[], [], [['who.txt', 'background']]])
  assert.equal(watch.agents.find(one => one.id === 'a').lines.length, 1)
})

for (const how of ['reload', 'clear']) {
  story(`a file known to be secret through its link stays so after a ${how}`, {}, async rig => {
    await rig.write('dev-settings', 'x\n')
    fs.symlinkSync('dev-settings', path.join(rig.root, '.env'))
    await rig.edit('a', '.env', 'TOKEN=1\n')
    await rig.restart(how)
    await byBash(rig, 'dev-settings', 'TOKEN=hunter2\n')
    await rig.watch()
    const kept = fs.readdirSync(rig.top).filter(name => name.startsWith('data')).flatMap(name => fs.readdirSync(path.join(rig.top, name), { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => fs.readFileSync(path.join(one.parentPath, one.name))))
    const texts = kept.map(bytes => { try { return zlib.inflateSync(bytes).toString() } catch { return bytes.toString() } })
    assert.equal(texts.some(text => text.includes('hunter2')), false)
  })
}

story('calls from a folder that is gone tell so once', {}, async rig => {
  const tree = workTree(rig, 'short-lived')
  await (await command(rig, 'b', tree, 'git worktree remove .'))()
  git(rig.root, 'worktree', 'remove', '--force', tree)
  await (await command(rig, 'c', rig.root, 'git worktree prune # short-lived'))()
  for (let n = 0; n < 3; n += 1) await (await command(rig, 'b', tree, 'ls'))()
  assert.equal((await rig.watch()).gaps.length, 1)
})

story('a clean work tree removed while a Monitor runs leaves no gap', {}, async rig => {
  const tree = workTree(rig, 'short-lived')
  await (await command(rig, 'b', tree, 'sh b.sh'))()
  await rig.recorder.startBackground('m1', await rig.host.now())
  const end = await command(rig, 'a', rig.root, 'git worktree remove ../short-lived')
  git(rig.root, 'worktree', 'remove', '--force', tree)
  await end()
  assert.deepEqual((await rig.watch()).gaps, [])
})

story('a rule removed from a folder of the project leaves its old files alone, and an edit of one is only that edit', {
  prepare: root => {
    for (const [file, text] of [['packages/app/.gitignore', 'dist/\n'], ['packages/app/dist/old.js', 'old\n'], ['packages/app/dist/conf.json', '{}\n']]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
  },
}, async rig => {
  await byBash(rig, 'first.txt', 'x\n')
  const end = await command(rig, 'a', rig.root, 'sed -i')
  fs.writeFileSync(path.join(rig.root, 'packages/app/.tmp'), '# none\n')
  fs.renameSync(path.join(rig.root, 'packages/app/.tmp'), path.join(rig.root, 'packages/app/.gitignore'))
  await end()
  assert.deepEqual(by(await rig.watch(), 'a'), ['.gitignore', 'first.txt'])
  await rig.write('ignored/conf.json', '{}\n')
  await byBash(rig, 'second.txt', 'x\n')
  await rig.edit('a', '.gitignore', '# none\n')
  await rig.edit('b', 'ignored/conf.json', '{"b":1}\n')
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'b'), unknownOf(watch)], [['conf.json'], []])
})

for (const [how, command_] of [
  ['one command that adds a file there', "printf '# none\\n' > .gitignore; echo new > dist/new.js"],
  ['one command that replaces its content', "printf '# none\\n' > .gitignore; rm -r dist; mkdir -p dist/sub; echo new > dist/new.js"],
  ['a branch switch', 'git checkout -q release'],
]) {
  story(`an ignored folder whose rule goes in ${how} shows only what was written`, {
    prepare: root => {
      if (how !== 'a branch switch') return
      fs.mkdirSync(path.join(root, 'dist'))
      fs.writeFileSync(path.join(root, 'dist/new.js'), 'v1\n')
      git(root, 'add', '-A')
      git(root, 'commit', '-qm', 'x')
      git(root, 'branch', 'release')
      git(root, 'rm', '-rq', 'dist')
      fs.writeFileSync(path.join(root, '.gitignore'), 'ignored/\ndist/\n')
    },
    committed: root => fs.writeFileSync(path.join(root, '.git/info/exclude'), ''),
  }, async rig => {
    if (how !== 'a branch switch') await byBash(rig, '.gitignore', 'dist/\n')
    // Made by a command that changed nothing git lists.
    await really(rig, 'c', 'mkdir -p dist/sub && echo old > dist/old.js && echo old > dist/sub/deep.js')
    await really(rig, 'b', command_)
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'b'), by(watch, 'c'), unknownOf(watch)], [['.gitignore', 'new.js'], [], []])
  })
}

story('old files beside a new one deep in an ignored folder are not the agent\'s when the rule goes', { prepare: root => {
  fs.mkdirSync(path.join(root, 'ignored/sub'), { recursive: true })
  fs.writeFileSync(path.join(root, 'ignored/old.js'), 'old\n')
  fs.writeFileSync(path.join(root, 'ignored/sub/deep.js'), 'old\n')
} }, async rig => {
  await really(rig, 'b', "printf '# none\\n' > .gitignore; echo new > ignored/sub/new.js")
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'b'), unknownOf(watch)], [['.gitignore', 'new.js'], [['deep.js', 'no-command']]])
})

const linked = (rig, name = 'linked') => workTree(rig, name)
for (const text of [
  'cd ../linked && echo x > f.txt',
  'echo x > ../linked/f.txt',
  'W=$PWD/../linked; cd "$W" && echo x > f.txt',
  'cd "$(pwd)/../linked" && touch f.txt',
  'cp main.txt ../linked/sub/../f.txt',
  'git -C ../linked mv main.txt f.txt',
  "bash <<'EOF'\ncd ../linked\necho x > f.txt\nEOF",
  'for d in ../link*; do (cd $d && echo x > f.txt); done',
  'echo x > f.txt; mv f.txt ../lin[k]ed/',
  `${['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => `git -C packages/${name} add .`).join(' && ')} && echo x > ../linked/f.txt`,
  `${['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => `cd packages/${name} && cd ../..`).join('; ')}; cd ../linked && echo x > f.txt`,
  'cd packages/a && cd .. && cd .. && cd ../linked && echo x > f.txt',
  '(cd packages/a && cd ..); echo $(cd packages && ls); cp main.txt ../linked/f.txt',
  "cat > notes.md <<'EOF'\ncd packages/a\ncd b\nEOF\ncp main.txt ../linked/f.txt",
  'if [ -d none ]; then cd packages/a; else cd packages/b; fi; echo x > ../../../linked/f.txt',
]) {
  story(`a work tree of the project no call has met is met by \`${text.split('\n')[0]}\``, {}, async rig => {
    fs.mkdirSync(path.join(linked(rig), 'sub'))
    for (const name of 'abcdefg') fs.mkdirSync(path.join(rig.root, 'packages', name), { recursive: true })
    await really(rig, 'a', text)
    const file = fileOf(await rig.watch(), 'f.txt')
    assert.deepEqual([file?.path, file?.place], [path.join(rig.top, 'linked/f.txt'), 'project'])
  })
}

story('each of two equal `cd ..` climbs one folder', {}, async rig => {
  const tree = linked(rig)
  const deep = path.join(rig.root, 'x/y')
  fs.mkdirSync(deep, { recursive: true })
  const end = await command(rig, 'a', deep, 'cd .. && cd .. && cd ../linked && echo x > f.txt')
  fs.writeFileSync(path.join(tree, 'f.txt'), 'x\n')
  await end()
  assert.deepEqual(by(await rig.watch(), 'a'), ['f.txt'])
})

story('a glob a command names runs nothing', {}, async rig => {
  const text = "ls '../*$(touch ran)`touch ran`/x' > out.txt"
  await (await command(rig, 'a', rig.root, text))()
  assert.deepEqual([fs.existsSync(path.join(rig.root, 'ran')), fs.readdirSync(rig.top).includes('ran')], [false, false])
})

const many = Array.from({ length: 5_100 }, (_, n) => `d${n}/f`).join(' ')
for (const [why, text, make] of [
  ['names too many paths', `touch ${many}`, () => {}],
  ['cannot be looked at', 'touch d/f', rig => {
    const run = rig.host.run
    rig.host.run = (argv, init) => (argv[3] === 'repositories' ? Promise.reject(new Error('timed out')) : run(argv, init))
  }],
  ['is looked at for too long', 'touch d/f', rig => {
    const run = rig.host.run
    rig.host.run = (argv, init) => (argv[3] === 'repositories' ? new Promise(() => {}) : run(argv, init))
  }],
]) {
  story(`a command that ${why} is withheld as unchecked, and its work trees are known all the same`, {}, async rig => {
    linked(rig)
    make(rig)
    await (await command(rig, 'a', rig.root, text))()
    const watch = await rig.watch()
    const [action] = watch.agents.find(one => one.id === 'a').lines.flatMap(line => line.actions)
    assert.deepEqual([action.isCommandWithheld, action.command, watch.gaps.length], ['unchecked', undefined, 0])
  })
}

const nested = '.claude/worktrees/agent-b'
for (const [what, name, text, owner] of [
  ['its own absolute path', nested, tree => `cd ${tree} && npm test`, 'main'],
  ['its own path in quotes', nested, tree => `cd "${tree}/src" && npm test`, 'main'],
  ['nothing', nested, () => 'npm test', 'main'],
  ['its own path, longer than the main one', '../project-fix', tree => `cd ${tree} && npm test`, 'main'],
  ['a climb out of it', nested, () => 'cp a.txt ../../..', null],
  ['a climb from its own path', nested, tree => `cp a.txt ${tree}/../../../`, null],
  ['the main tree', nested, tree => `cp a.txt ${tree.replace(`/${nested}`, '/')}`, null],
  ['both', nested, tree => `cp ${tree}/a.txt ${tree.replace(`/${nested}`, '/gen')}`, null],
]) {
  story(`an agent in a work tree of its own that names ${what} is ${owner ? 'no' : 'a'} writer of the main one`, { prepare: root => fs.writeFileSync(path.join(root, '.gitignore'), '.claude/\n') }, async rig => {
    const tree = path.join(rig.root, name)
    git(rig.root, 'worktree', 'add', '-q', '-b', 'b', tree)
    const endB = await command(rig, 'b', tree, text(tree))
    const endMain = await command(rig, 'main', rig.root, 'npm run build')
    await rig.write('gen.txt', 'x\n')
    await endMain()
    await endB()
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'main'), unknownOf(watch), by(watch, 'b')], owner ? [['gen.txt'], [], []] : [[], [['gen.txt', 'overlap']], []])
  })
}

// Which work trees a command may write in, told from the certain part of each path. b works in the tree meanwhile.
const atWork = (name, tree) => [name, { prepare: root => fs.writeFileSync(path.join(root, '.gitignore'), '.claude/\n') }, async (rig, agent, cwd, text) => {
  const at = path.join(rig.root, tree)
  git(rig.root, 'worktree', 'add', '-q', '-b', 'b', at)
  const end = await command(rig, agent, cwd(rig, at), text(rig, at))
  const other = await command(rig, agent === 'b' ? 'main' : 'b', agent === 'b' ? rig.root : at, 'npm run build')
  fs.writeFileSync(path.join(agent === 'b' ? rig.root : at, 'gen.txt'), 'x\n')
  await other()
  await end()
  const watch = await rig.watch()
  assert.deepEqual(watch.gaps, [])
  return unknownOf(watch).length > 0
}]
const inRoot = rig => rig.root
for (const [tree, isWriter, text] of [
  [nested, true, 'for d in .claude/worktrees/*/; do cp main.txt "$d/gen.txt"; done'],
  [nested, true, 'cp main.txt .claude/worktrees/agent-{a,b}/gen.txt'],
  [nested, true, 'cd .claude/worktrees && for d in *; do (cd "$d" && cp ../x gen.txt); done'],
  [nested, true, 'N=b; cd .claude/worktrees/agent-$N && touch gen.txt'],
  [nested, true, 'cd "$TREE" && touch gen.txt'],
  [nested, true, "python3 -c \"import os; open(os.path.join('.claude', 'worktrees', 'agent-b', 'gen.txt'), 'w')\""],
  ['../linked', true, 'cd .. && cp project/main.txt linked'],
  ['../linked', true, 'cd .. && for d in link*; do cp project/main.txt $d; done'],
  ['../linked', true, 'cp main.txt ../LINKED/gen.txt'],
  [nested, false, 'npm test'],
  [nested, false, 'git add . && git commit -m "fix: agent-b * {x}"'],
  [nested, false, 'for f in src/*; do sed -i "" s/a/b/ "$f"; done'],
  [nested, false, 'rm -rf dist/* && rm *.log'],
  [nested, false, 'cp a.txt "$TMPDIR/x" && T=$(mktemp -d) && cp a.txt "$T/x"'],
  [nested, false, 'cd "$(git rev-parse --show-toplevel)" && npm run build'],
  [nested, false, "awk '{print $1}' a.txt > b.txt; if [ -f x ]; then echo \"done: $?\"; fi"],
  [nested, false, "cat > a.js <<'EOF'\n// a comment\n/* another */ export const x = <Foo />\nEOF"],
  ['../linked', false, 'cat ../notes.txt > a.txt'],
  ['../project.login', false, 'cd packages/a && npm i && cd ../.. && npm test'],
]) {
  const [name, setUp, run] = atWork(`\`${text.split('\n')[0]}\` in the main tree is ${isWriter ? 'a' : 'no'} writer of ${tree}`, tree)
  story(name, setUp, async rig => assert.equal(await run(rig, 'main', inRoot, () => text), isWriter))
}
for (const [tree, text] of [
  [nested, (_, at) => `cd ${at} && for f in ${at}/src/*; do sed -i "" s/a/b/ "$f"; done`],
  [nested, () => 'cd packages/a && cp ../../x . && cd ../.. && npm test'],
  ['../project.login', (_, at) => `cd ${at} && npm run build`],
  ['../project.worktrees/login', (_, at) => `cd ${at} && npm run build`],
]) {
  const [name, setUp, run] = atWork(`\`${text({}, 'TREE')}\` in ${tree} is no writer of the main tree`, tree)
  story(name, setUp, async rig => assert.equal(await run(rig, 'b', (_, at) => at, text), false))
}

story('of ten work trees nobody met, eight are met before the command and one gap names the rest', { prepare: root => fs.writeFileSync(path.join(root, '.gitignore'), '.claude/\n') }, async rig => {
  for (let n = 0; n < 10; n += 1) git(rig.root, 'worktree', 'add', '-q', '-b', `t${n}`, path.join(rig.root, `.claude/worktrees/t${n}`))
  await really(rig, 'a', 'for d in .claude/worktrees/*; do echo x > $d/f.txt; done')
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'a').length, watch.unknown.length, watch.gaps.length], [8, 0, 1])
  assert.match(watch.gaps[0].reason, /t8、.*t9$/)
})

story('looking at the paths a command names costs a few calls once, and a read-only command none', {}, async rig => {
  linked(rig)
  const other = path.join(rig.top, 'other')
  fs.mkdirSync(other)
  git(other, 'init', '-q')
  const run = rig.host.run
  let calls = []
  rig.host.run = (argv, init) => (calls.push(argv[0] === 'sh' ? argv[3] : argv[1]), run(argv, init))
  const costOf = async text => {
    calls = []
    await really(rig, 'a', text)
    return ['rev-parse', 'around', 'filters', 'repositories', 'processes'].map(name => calls.filter(one => one === name).length)
  }
  assert.deepEqual((await costOf('ls ../linked ../other')).slice(0, 4), [0, 0, 0, 0])
  assert.deepEqual(await costOf('npm --version > /dev/null'), [0, 1, 0, 1, 1])
  assert.deepEqual(await costOf('cd ../linked && touch x; touch ../other/y'), [1, 1, 1, 1, 1])
  assert.deepEqual(await costOf('cd ../linked && touch z; touch ../other/y'), [0, 1, 1, 1, 1])
  const watch = await rig.watch()
  assert.deepEqual([by(watch, 'a'), watch.unknown.length, watch.gaps.length], [['x', 'z'], 0, 0])
})

for (const [text, gaps] of [
  ['git worktree add -q ../made && cd ../made && echo x > f.txt', 1],
  ['git worktree add -q ../made', 0],
  ['git worktree add -q ../made && cd ../made && git status && ls', 0],
  ['git worktree add -q ../made && echo x > here.txt', 0],
  ['git worktree remove ../linked && echo x > here.txt', 0],
]) {
  story(`\`${text}\` leaves ${gaps} gaps`, {}, async rig => {
    linked(rig)
    await really(rig, 'a', text)
    const watch = await rig.watch()
    assert.equal(watch.gaps.length, gaps)
    if (gaps > 0) assert.match(watch.gaps[0].reason, /made/)
    if (!text.includes('add')) return
    await really(rig, 'a', 'cd ../made && echo x > later.txt')
    assert.ok(by(await rig.watch(), 'a').includes('later.txt'))
  })
}

const vaults = {
  prepare: root => {
    for (const vault of [path.join(root, '../vault'), path.join(root, 'inner')]) {
      fs.mkdirSync(path.join(vault, 'conf'), { recursive: true })
      git(vault, 'init', '-q')
      sealed(vault)
    }
    git(path.join(root, 'inner'), 'add', '-A')
    git(path.join(root, 'inner'), 'commit', '-qm', 'x')
  },
}
for (const text of [
  'cd ../vault && echo hunter2 > prod.yml',
  'echo hunter2 > ../vault/new/prod.yml',
  'echo hunter2 > inner/prod.yml',
  'cd inner; cd conf; echo hunter2 | tee prod.yml',
  'V=../vault; cd $V && echo hunter2 > prod.yml',
  '(cd ../linked && ls); echo hunter2 > inner/prod.yml',
  `python3 - <<'EOF'\nopen("../vault/prod.yml", "w").write("hunter2")\nEOF`,
  `cd ../vault && ${Array.from({ length: 70 }, (_, n) => `cd d${n}`).join('; ')}; echo hunter2 > prod.yml`,
]) {
  story(`the text of \`${text.split('\n')[0].slice(0, 60)}\`, which writes a file another repository encrypts, is not kept`, vaults, async rig => {
    const end = await command(rig, 'a', rig.root, text)
    await end()
    const [action] = (await rig.watch()).agents.find(one => one.id === 'a').lines.flatMap(line => line.actions)
    // On a busy machine the look may run out of time, which withholds the text too.
    assert.ok(action.isCommandWithheld)
    assert.equal((await rig.stored()).includes('hunter2'), false)
  })
}
for (const name of ['repositories', 'filters']) {
  story(`the text is not kept where \`${name}\` breaks off and says nothing of it`, vaults, async rig => {
    const run = rig.host.run
    rig.host.run = async (argv, init) => (argv[3] === name ? { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false } : run(argv, init))
    await (await command(rig, 'a', rig.root, 'echo hunter2 > ../vault/prod.yml'))()
    assert.equal((await rig.stored()).includes('hunter2'), false)
  })
}
story('a command that names only a repository without encrypted files keeps its text', {
  prepare: root => {
    fs.mkdirSync(path.join(root, '../vault'))
    git(path.join(root, '../vault'), 'init', '-q')
    fs.writeFileSync(path.join(root, '../vault/.gitattributes'), '# x filter=git-crypt\n*.big filter=lfs\n')
  },
}, async rig => {
  const texts = ['cd ../vault && echo x > plain.txt', 'for f in ../vault/*.yml; do echo x > $f; done', `cat > notes.md <<'EOF'\n${'see a/b.txt, and/or c/d.yml\n'.repeat(500)}EOF`]
  for (const text of texts) await (await command(rig, 'a', rig.root, text))()
  assert.deepEqual((await rig.watch()).agents.find(one => one.id === 'a').lines.flatMap(line => line.actions).map(one => one.command), texts)
})

const oneSecret = {
  prepare: root => {
    sealed(root)
    fs.writeFileSync(path.join(root, '.gitattributes'), 'conf/db.yml filter=git-crypt\n')
    for (const file of ['.env.example', 'conf/db.yml', 'config/secrets.yml', 'src/a.ts']) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), 'old\n')
    }
  },
}
for (const text of [
  "sed -i '' s/old/hunter2/ conf/*.yml",
  "find conf -name '*.yml' -exec sed -i '' s/old/hunter2/ {} +",
  'for f in config/*; do echo hunter2 >> "$f"; done',
  'cd conf && for f in *; do echo hunter2 > $f; done',
  'for f in $(ls conf); do echo hunter2 > conf/$f; done',
]) {
  story(`the text of \`${text}\`, which may write a secret file by a glob or a folder, is not kept`, oneSecret, async rig => {
    await really(rig, 'a', text)
    await rig.watch()
    assert.equal((await rig.stored()).includes('hunter2'), false)
  })
}
story('ordinary commands beside a secret file keep their text', oneSecret, async rig => {
  const texts = ["sed -i '' s/a/b/ src/*.ts", 'git add .', 'git commit -qm "fix: x"', 'npm test', 'npm run config', 'for f in src/*; do echo x >> "$f"; done', 'rm -rf dist/*', "awk '{print $1}' a > b", 'echo "exit $?" > log.txt',
    `git commit -m "$(cat <<'EOF'\nfix: x\n\nWhy.\nEOF\n)"`, 'kill $(lsof -ti:3000); npm run dev', 'for f in $(git diff --name-only); do npx prettier --write "$f"; done',
    "cat > src/b.ts <<'EOF'\n/** doc */\nfetch(`${base}/items/${id}`)\nEOF"]
  for (const text of texts) await (await command(rig, 'a', rig.root, text))()
  assert.deepEqual((await rig.watch()).agents.find(one => one.id === 'a').lines.flatMap(line => line.actions).map(one => one.command), texts)
})

story('while git cannot be read the gap stays open, and closes once it can', {}, async rig => {
  const config = path.join(rig.root, '.git/config')
  const good = fs.readFileSync(config)
  const folder = path.join(rig.top, 'other')
  fs.mkdirSync(folder)
  const log = await openLog(rig.host, folder, () => {})
  const recorder = createRecorder(rig.host, log, folder, rig.root)
  const other = { ...rig, recorder }
  fs.writeFileSync(config, `${good}\n[bad\n`)
  await recorder.start(rig.root)
  await (await command(other, 'a', rig.root, 'sh a.sh'))()
  assert.deepEqual([fold(log.entries).gaps.map(gap => gap.to), recorder.isGit()], [[undefined], true])
  fs.writeFileSync(config, good)
  await (await command(other, 'a', rig.root, 'sh a.sh'))()
  await recorder.settled()
  const [gap] = fold(log.entries).gaps
  assert.ok(gap.to > gap.at)
})

for (const flag of ['--skip-worktree', '--assume-unchanged']) {
  story(`a file marked ${flag} is seen to change, and keeps its mark`, { committed: root => git(root, 'update-index', flag, 'main.txt') }, async rig => {
    const marks = git(rig.root, 'ls-files', '-v')
    await byBash(rig, 'main.txt', 'rewritten\n')
    assert.deepEqual(by(await rig.watch(), 'a'), ['main.txt'])
    assert.equal(git(rig.root, 'ls-files', '-v'), marks)
  })
}

story('a nested repository\'s file edited before it is known never joins the outer project', {}, async rig => {
  const inner = path.join(rig.root, 'inner')
  await rig.write('inner/inner.txt', '1\n')
  git(inner, 'init', '-q')
  await rig.edit('a', 'inner/inner.txt', '2\n')
  await (await command(rig, 'b', inner, 'sh 0.sh'))()
  const endA = await command(rig, 'a', rig.root, 'sh a.sh')
  const endB = await command(rig, 'b', inner, 'sh b.sh')
  await rig.write('inner/inner.txt', 'by b\n')
  await endB()
  await endA()
  const watch = await rig.watch()
  const count = agent => watch.agents.find(one => one.id === agent).files.flatMap(file => file.segments.flatMap(one => one.changes)).length
  assert.deepEqual([count('a'), count('b'), watch.unknown.length], [1, 1, 0])
})

const removeRule = {
  Bash: rig => byBash(rig, '.gitignore', '# nothing\n'),
  Edit: async rig => {
    const end = await command(rig, 'b', rig.root, 'npm run build')
    await rig.edit('a', '.gitignore', '# nothing\n')
    await end()
  },
}
for (const [tool, remove] of Object.entries(removeRule)) {
  story(`files an ignore rule had hidden are nobody's change when ${tool} removes it, but new ones are`, {}, async rig => {
    await rig.write('ignored/deep/old.txt', 'there before\n')
    await byBash(rig, 'first.txt', 'x\n')
    await remove(rig)
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'a'), by(watch, 'b'), unknownOf(watch)], [['.gitignore', 'first.txt'], [], []])
    await byBash(rig, 'ignored/deep/old.txt', 'changed now\n')
    assert.ok(by(await rig.watch(), 'a').includes('old.txt'))
  })
}

story('a folder moved out of an ignored one while the rule goes is still a change', {}, async rig => {
  await rig.write('ignored/build/out.txt', 'x\n')
  await byBash(rig, 'first.txt', 'x\n')
  const end = await command(rig, 'a', rig.root, 'sh a.sh')
  fs.renameSync(path.join(rig.root, 'ignored/build'), path.join(rig.root, 'src'))
  await rig.write('.gitignore', '# nothing\n')
  await end()
  assert.ok(by(await rig.watch(), 'a').includes('out.txt'))
})

for (const [what, src] of [['a folder', 'src'], ['a folder with a space in its name', 'my src']]) {
  story(`${what} replaced by another while a rule goes shows every file it brought`, {
    prepare: root => {
      fs.mkdirSync(path.join(root, src))
      fs.writeFileSync(path.join(root, src, 'index.js'), 'old\n')
    },
  }, async rig => {
    await rig.write(`ignored/tpl/index.js`, 'new\n')
    await rig.write(`ignored/tpl/app.js`, 'app\n')
    await byBash(rig, 'first.txt', 'x\n')
    const end = await command(rig, 'a', rig.root, 'sh a.sh')
    fs.rmSync(path.join(rig.root, src), { recursive: true })
    fs.renameSync(path.join(rig.root, 'ignored/tpl'), path.join(rig.root, src))
    await rig.write('.gitignore', '# nothing\n')
    await end()
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'a'), watch.unknown.length, watch.gaps.length], [['.gitignore', 'app.js', 'first.txt', 'index.js'], 0, 0])
  })
  story(`${what} written into while a rule goes keeps its old files out`, {
    prepare: root => {
      fs.mkdirSync(path.join(root, src))
      fs.writeFileSync(path.join(root, src, 'index.js'), 'old\n')
      fs.writeFileSync(path.join(root, src, 'debug.log'), 'there before\n')
      fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n')
    },
  }, async rig => {
    await byBash(rig, 'first.txt', 'x\n')
    const end = await command(rig, 'a', rig.root, 'sh a.sh')
    await rig.write(`${src}/new.js`, 'new\n')
    await rig.write('.gitignore', '# nothing\n')
    await end()
    assert.deepEqual(by(await rig.watch(), 'a'), ['.gitignore', 'first.txt', 'new.js'])
  })
}

for (const [step, times] of [['--numstat', 1], ['stage', 1], ['--numstat', 9]]) {
  for (const rule of ['ignored/\n', '# nothing\n']) {
    story(`a snapshot whose ${step} fails ${times} times loses no change in silence, ignore rule ${rule.startsWith('#') ? 'gone' : 'kept'}`, {}, async rig => {
      const run = rig.host.run
      let left = 0
      rig.host.run = async (argv, init) => {
        const result = await run(argv, init)
        if (left === 0 || !argv.includes(step)) return result
        left -= 1
        throw new Error('spawn EAGAIN')
      }
      const end = await command(rig, 'a', rig.root, 'sh gen.sh')
      await rig.write('by-a.txt', 'a\n')
      await rig.write('.gitignore', rule)
      left = times
      await end()
      await rig.recorder.settled()
      left = 0
      await (await command(rig, 'b', rig.root, 'sh b.sh'))()
      const watch = await rig.watch()
      const changed = rule === 'ignored/\n' ? ['by-a.txt'] : ['.gitignore', 'by-a.txt']
      assert.deepEqual([by(watch, 'a'), by(watch, 'b'), watch.unknown.length, watch.gaps.length], times === 1 ? [changed, [], 0, 0] : [[], [], 0, 1])
    })
  }
}

const filtered = name => ({
  prepare: root => {
    git(root, 'config', `filter.${name}.clean`, 'tr a-z A-Z')
    git(root, 'config', `filter.${name}.smudge`, 'tr A-Z a-z')
    fs.writeFileSync(path.join(root, '.gitattributes'), `*.nb filter=${name}\n`)
    for (const file of ['x.nb', 'y.nb']) fs.writeFileSync(path.join(root, file), 'one\ntwo\nthree\n')
  },
})
story('a file the project stores through a filter shows only what was changed', filtered('nbstripout'), async rig => {
  await rig.edit('a', 'x.nb', 'one\nTWO!\nthree\n')
  await byBash(rig, 'y.nb', 'one\ntwo\nthree\nfour\n')
  const watch = await rig.watch()
  const counts = name => fileOf(watch, name).segments.flatMap(one => one.changes).map(({ added, removed }) => [added, removed])
  assert.deepEqual([counts('x.nb'), counts('y.nb'), watch.unknown.length], [[[1, 1]], [[1, 0]], 0])
})
for (const filter of ['git-crypt', 'strongbox']) story(`a file the project stores through ${filter} is a secret`, filtered(filter), async rig => {
  await byBash(rig, 'y.nb', 'hunter2\n')
  assert.equal(fileOf(await rig.watch(), 'y.nb').segments[0].withheld, 'secret')
  const stored = await rig.stored()
  assert.deepEqual([stored.includes('hunter2'), stored.includes('three')], [false, false])
})

const LATE = 'sleep 1.2; echo late > late.txt'
const real = []
const processStory = (name, body) => story(name, { hasRealProcesses: true, prepare: root => fs.writeFileSync(path.join(root, 'late.sh'), LATE) }, body, real)
const linesOf = line => count => Array.from({ length: count }, (_, n) => line(n)).join('\n')
for (const [shape, make] of Object.entries({
  'relative folders in groups': linesOf(n => `(cd packages/p${n} && npm run build)`),
  'absolute folders': linesOf(n => `cd /srv/p${n} && git pull`),
  'folders entered and left': linesOf(n => `cd packages/p${n}\nnpm install\ncd ../..`),
  'folders entered only': linesOf(n => `cd p${n}`),
  'git -C': linesOf(n => `git -C repos/p${n} pull`),
  'a variable that doubles': linesOf(() => 'A=${A:-x}$A$A; echo $A/x'),
  'one line as long': count => `echo ${'a'.repeat(50 * count)}; npm test`,
})) {
  story(`a script of up to 2000 lines never blocks the engine for long: ${shape}`, {}, async rig => {
    linked(rig)
    for (const count of [20, 200, 2000]) {
      const lines = make(count)
      for (const text of [`cat > run.sh <<'EOF'\n${lines}\nEOF\ngit worktree add -q ../made`, `${lines}\ngit worktree add -q ../made`]) {
        const loop = monitorEventLoopDelay({ resolution: 5 })
        loop.enable()
        await (await command(rig, 'a', rig.root, text))()
        await new Promise(done => setTimeout(done, 20))
        loop.disable()
        if (trace) console.log(shape, count, loop.max / 1e6)
        assert.ok(loop.max < 1e9, `${count} lines: ${Math.round(loop.max / 1e6)} ms`)
      }
    }
    const actions = (await rig.watch()).agents.find(one => one.id === 'a').lines.flatMap(one => one.actions)
    assert.deepEqual(actions.slice(0, 4).map(one => one.isCommandWithheld), [undefined, undefined, undefined, undefined])
  }, real)
}

const isWritten = async file => {
  for (let n = 0; n < 100 && !fs.existsSync(file); n += 1) await new Promise(done => setTimeout(done, 50))
  assert.ok(fs.existsSync(file))
}
const serve = 'sh late.sh > /dev/null 2>&1 & PID=$!'
for (const text of [
  `set -e; ${serve}; sleep 0.1; false; kill $PID`,
  `${serve}; cleanup() { kill $PID; }; echo started`,
  "bash <<'EOF'\nsh late.sh > /dev/null 2>&1 &\nEOF",
  "sh -c 'sh late.sh; true' > /dev/null 2>&1 & PID=$!; sleep 0.2; kill $PID",
  '(sh late.sh > /dev/null 2>&1 &)',
  // The first process hands over to another of its group and ends.
  "sh -c 'sleep 0.4; sh late.sh & exit' > /dev/null 2>&1 &",
]) {
  processStory(`what \`${text.split('\n')[0]}\` leaves running may write, until it is over`, async rig => {
    await really(rig, 'a', text)
    await new Promise(done => setTimeout(done, 600))
    await really(rig, 'b', 'echo x > soon.txt')
    const end = await command(rig, 'b', rig.root, 'npm run build')
    await isWritten(path.join(rig.root, 'late.txt'))
    await end()
    await new Promise(done => setTimeout(done, 50))
    await really(rig, 'b', 'echo x > mine.txt')
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'a'), by(watch, 'b'), unknownOf(watch).sort()], [[], ['mine.txt'], [['late.txt', 'background'], ['soon.txt', 'background']]])
  })
}
for (const text of [
  'sleep 30 > /dev/null 2>&1 & kill $!',
  'sleep 30 > /dev/null 2>&1 & PID=$!; trap "kill $PID" EXIT; echo hi',
  'sleep 30 > /dev/null 2>&1 & PID=$!; if kill -0 $PID 2>/dev/null; then kill $PID; fi',
  'sleep 0.3 & PID=$!; while kill -0 $PID 2>/dev/null; do sleep 0.1; done; echo finished',
  'for n in 1 2 3; do if (( n & 1 )); then echo "$n odd"; fi; done',
]) {
  processStory(`\`${text}\` leaves no doubt`, async rig => {
    await really(rig, 'a', text)
    await really(rig, 'b', 'echo x > mine.txt')
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'b'), watch.unknown.length, rig.recorder.hasBackground()], [['mine.txt'], 0, false])
  })
}
const inBackground = async (rig, text) => {
  const call = { id: 'task', agent: 'a', at: await rig.host.now(), cwd: rig.root, command: text }
  await rig.recorder.beginCommand(call)
  await rig.recorder.endCommand(call, { ...START, isUnfinished: true, backgroundTask: 'task1' })
  await shell(text, rig.root)
  await rig.notice('task1')
}
for (const [text, isLeft] of [
  ['bash -c "sh late.sh > /dev/null 2>&1 &"; echo started', true],
  ['sleep 30 > /dev/null 2>&1 & PID=$!; sleep 0.2; kill $PID', false],
  ['sleep 0.1 & sleep 0.2 & wait; echo done', false],
]) {
  processStory(`\`${text}\` run in the background leaves ${isLeft ? 'a possible writer' : 'no doubt'} once it is over`, async rig => {
    await inBackground(rig, text)
    const end = await command(rig, 'b', rig.root, 'npm run build')
    await (isLeft ? isWritten(path.join(rig.root, 'late.txt')) : rig.write('late.txt', 'b\n'))
    await end()
    const watch = await rig.watch()
    assert.deepEqual([by(watch, 'b'), unknownOf(watch)], isLeft ? [[], [['late.txt', 'background']]] : [['late.txt'], []])
  })
}
const idle = 'setTimeout(() => {}, 1500)'
for (const [what, file, start, isLeft] of [
  ['a program', 'idle.js', './watchman idle.js', false],
  ['what dotnet runs', 'VBCSCompiler.dll', 'exec -a dotnet node VBCSCompiler.dll -pipename:x', false],
  ['what java runs', 'org.gradle.launcher.daemon.bootstrap.GradleDaemon', 'exec -a "/a jdk/bin/java" node --no-warnings org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.10', false],
  ['an argument only', 'idle.js', 'node idle.js watchman VBCSCompiler.dll -pipename:x', true],
]) {
  processStory(`a helper server told by ${what} ${isLeft ? 'is none, and may write' : 'leaves no doubt'}`, async rig => {
    fs.symlinkSync(process.execPath, path.join(rig.root, 'watchman'))
    fs.writeFileSync(path.join(rig.root, file), idle)
    await really(rig, 'a', `(${start}) > /dev/null 2>&1 & sleep 0.3`)
    await rig.recorder.settled()
    assert.equal(rig.recorder.hasBackground(), isLeft)
  })
}
processStory('what a background command left counts in its own work tree, though a command in another claimed it first', async rig => {
  const tree = workTree(rig, 'other-tree')
  const call = { id: 'task', agent: 'a', at: await rig.host.now(), cwd: rig.root, command: 'npm run dev & echo started' }
  await rig.recorder.beginCommand(call)
  await rig.recorder.endCommand(call, { ...START, isUnfinished: true, backgroundTask: 'task1' })
  const endB = await command(rig, 'b', tree, 'npm run build')
  await shell('sh late.sh > /dev/null 2>&1 & echo started', rig.root)
  await endB()
  await rig.notice('task1')
  const end = await command(rig, 'c', rig.root, 'npm run lint')
  await isWritten(path.join(rig.root, 'late.txt'))
  await end()
  assert.deepEqual(unknownOf(await rig.watch()), [['late.txt', 'background']])
})
processStory('what the command of another session leaves running at the same time is not taken for one\'s own', async rig => {
  const end = await command(rig, 'a', rig.root, 'npm test')
  await shell("node -e 'setTimeout(() => {}, 1500)' > /dev/null 2>&1 &", rig.root, 1)
  await end()
  assert.equal(rig.recorder.hasBackground(), false)
  const again = await command(rig, 'a', rig.root, 'npm test')
  await shell("node -e 'setTimeout(() => {}, 1500)' > /dev/null 2>&1 &", rig.root)
  await again()
  await rig.recorder.settled()
  assert.equal(rig.recorder.hasBackground(), true)
})

// Here and not in the plugin suite, whose runtime is slower and stops a test after 5 s.
test('reading long commands and long outputs does not hold the engine up', () => {
  const lines = text => Array.from({ length: 2_000 }, (_, n) => text(n)).join('\n')
  const commands = {
    'a heredoc of code': `cat > a.ts <<'EOF'\n${lines(n => `  if (e.key === 'x${n}') go(row${n}.key, e.env)`)}\nEOF`,
    'many heredocs': lines(n => `cat > f${n} <<'E${n}'\nx\nE${n}`),
    'many test runs': lines(n => `(cd a${n} && npx jest) | tail -5; rm b`),
    'a list of test runs': `${lines(n => `npx jest a${n} &&`)} ls`,
    'arithmetic that never closes': lines(n => `(( n${n}`),
  }
  const outputs = ['\n', '✔ adds (0.3ms)\n', 'ok 1 - adds\n', '✔ Test two() passed after 0.001 seconds.\n', 'ok  \tx/a\t0.1s\n', 'Tests:       1 passed, 1 total\n', '1 failed, 2 passed, ']
  const run = classify('npm test; npm test').test
  const took = work => {
    const start = performance.now()
    work()
    return performance.now() - start
  }
  const slow = [
    ...Object.entries(commands).map(([name, command]) => [name, took(() => [classify(command), mayCarrySecret(command)])]),
    ...outputs.map(text => [text, took(() => testOutcome(run, { output: text.repeat(1_000_000 / text.length), hasFailed: false, isUnfinished: false }))]),
  ].filter(([, ms]) => ms > 1_500)
  assert.deepEqual(slow, [])
})

describe('real git', { concurrency: 4 }, () => stories.forEach(add => add()))
// One at a time: each asks the system for every process that began meanwhile.
describe('real processes', () => real.forEach(add => add()))
