// The stories of scenarios.ts against real git: `node --test tests/real-git.mjs`.
// `claude plugin test` cannot reach a process or a disk, so there they run on fake-world.ts.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'

registerHooks({
  resolve: (specifier, context, next) => next(/^\.\.?\/[^.]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
})
const { openLog } = await import('../hooks/log.ts')
const { fold } = await import('../hooks/model.ts')
const { createRecorder } = await import('../hooks/recorder.ts')
const { diffText } = await import('../hooks/snapshot.ts')
const { scenarios } = await import('./scenarios.ts')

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
  if (setUp.commits !== false) {
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'chore: start')
  }

  let isBroken = false
  let now = Date.now()
  const host = {
    run: (argv, init) => (isBroken && argv[0] !== 'tee' ? Promise.reject(new Error('git is broken')) : run(argv, init).then(result => (trace && result.exitCode && console.log(argv.slice(0, 1), argv.slice(3), result.stderr), result))),
    read: async file => fs.readFileSync(file, 'utf8'),
    exists: async file => fs.existsSync(file),
    list: async () => [],
    modifiedAt: async file => fs.statSync(file).mtimeMs,
    realPath: async file => (fs.existsSync(file) ? fs.realpathSync(file) : undefined),
    agents: async () => [],
    now: async () => (now += 1),
    sleep: ms => new Promise(done => setTimeout(done, ms).unref()),
  }
  const log = await openLog(host, folder, () => {})
  const recorder = createRecorder(host, log, folder, root)
  await recorder.start(root)
  await recorder.settled()

  let calls = 0
  const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => path.join(one.parentPath, one.name))
  const write = async (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  return {
    root, folder, host, recorder, log, top,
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
      recorder.setBackground(tasks)
      await recorder.settled()
    },
    finish: (agent, answer) => recorder.endAgent(agent, answer),
    watch: async () => {
      await recorder.settled()
      return fold(fs.readFileSync(path.join(folder, 'log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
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
    setBroken: async value => {
      await recorder.settled()
      isBroken = value
    },
  }
}

const story = (name, setUp, body) =>
  test(name, async () => {
    const rig = await makeRig(setUp)
    try {
      await body(rig)
    } finally {
      await rig.recorder.settled()
      fs.rmSync(rig.top, { recursive: true, force: true })
    }
  })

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
