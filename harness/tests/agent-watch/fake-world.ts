import type { On } from 'claude-code'

import type { RunInit, RunResult } from '../../hooks/agent-watch/host'
import { MAX_BYTES, SCRIPTS } from '../../hooks/agent-watch/snapshot'
import type { Left } from './scenarios'
import { processTable } from './scenarios'

export const ROOT = '/project'
export const DATA = '/data'

/**
 * A disk and as much of git as the recorder asks for, in memory: a test has neither.
 * `tests/real-git.mjs` runs the same stories on the real ones.
 */
export const fakeWorld = () => {
  const files = new Map<string, string>()
  const objects = new Map<string, string>()
  const trees = new Map<string, Map<string, string>>()
  const index = new Map<string, string>()
  let isBroken = false
  let isGit = true
  let engine = 1
  const processes = processTable()
  let delay = async (_: readonly string[]) => {}

  const hash = (text: string) => {
    let a = 0x811c9dc5
    let b = 0x1000193
    for (let i = 0; i < text.length; i += 1) {
      a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0
      b = Math.imul(b + text.charCodeAt(i), 0x85ebca6b) >>> 0
    }
    return text === '' ? 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391' : `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`.padEnd(40, '0')
  }
  const keep = (text: string) => {
    objects.set(hash(text), text)
    return hash(text)
  }
  keep('')

  const linesOf = (oid: string) => (objects.get(oid) === '' ? [] : objects.get(oid)!.replace(/\n$/, '').split('\n'))
  const compare = (before: string, after: string) => {
    const [a, b] = [linesOf(before), linesOf(after)]
    let head = 0
    while (head < a.length && head < b.length && a[head] === b[head]) head += 1
    let tail = 0
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
    const [gone, come] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)]
    const body = [...a.slice(0, head).map(line => ` ${line}`), ...gone.map(line => `-${line}`), ...come.map(line => `+${line}`), ...a.slice(a.length - tail).map(line => ` ${line}`)]
    return { counts: `${come.length}\t${gone.length}\t`, text: `@@ -1,${a.length} +1,${b.length} @@\n${body.join('\n')}\n` }
  }

  const project = () => [...files].filter(([path]) => path.startsWith(`${ROOT}/`)).map(([path, text]) => [path.slice(ROOT.length + 1), text] as const)
  const isIgnored = (path: string) => path.startsWith('ignored/')
  const writeTree = () => {
    const tree = new Map([...index].sort())
    const oid = hash(JSON.stringify([...tree]))
    trees.set(oid, tree)
    return oid
  }
  const compareTrees = (base: string, tree: string) => {
    const [a, b] = [trees.get(base)!, trees.get(tree)!]
    return [...new Set([...a.keys(), ...b.keys()])].filter(path => a.get(path) !== b.get(path)).sort().map(path => ({ path, before: a.get(path), after: b.get(path) }))
  }
  const splitNul = (text = '') => text.split('\0').slice(0, -1)
  const updateIndex = (rows: string) => {
    for (const row of splitNul(rows)) {
      const [meta = '', path = ''] = row.split('\t')
      const [mode, oid = ''] = meta.split(' ')
      if (mode === '0') index.delete(path)
      else index.set(path, oid)
    }
  }

  const scripts: Record<keyof typeof SCRIPTS, (args: string[], stdin?: string) => string> = {
    open: () => '',
    owner: () => `${engine}\n`,
    processes: () => processes.text(),
    others: args => processes.others(args, engine),
    around: () => `/home\n/tmp\nworktree ${ROOT}\n\n`,
    repositories: (_, stdin) => stdin!.trim().split('\n').map(path => (path.startsWith(ROOT) ? `${ROOT}\0` : '\0')).join(''),
    filters: () => '',
    forget: () => '',
    // Every file here counts as just written: this disk keeps no such times.
    touched: (_, stdin) => stdin!,
    note: () => '',
    same: () => '',
    scan: () => {
      const now = new Map(project().filter(([path]) => !isIgnored(path)))
      const changed = [...index].filter(([path, oid]) => !now.has(path) || hash(now.get(path)!) !== oid).map(([path]) => path)
      return [...changed, ...[...now.keys()].filter(path => !index.has(path))].map(path => `${path}\0`).join('')
    },
    sort: (_, stdin) =>
      `${splitNul(stdin).flatMap(path => {
        const text = files.get(`${ROOT}/${path.slice(2)}`)
        if (text === undefined) return []
        return [`f${path}\0`, ...(text === '' ? [`e${path}\0`] : []), ...(text.length > MAX_BYTES ? [`l${path}\0`] : text !== '' && !text.includes('\0') ? [`${path}\0`] : [])]
      }).join('')}done\0`,
    hold: (_, stdin) => {
      updateIndex(stdin!)
      return ''
    },
    stage: ([base], stdin) => {
      for (const path of splitNul(stdin)) {
        const text = files.get(`${ROOT}/${path}`)
        if (text === undefined) index.delete(path)
        else index.set(path, keep(text))
      }
      const tree = writeTree()
      const none = '0'.repeat(40)
      const rows = base ? compareTrees(base, tree).map(({ path, before, after }) => `:${before ? '100644' : '000000'} ${after ? '100644' : '000000'} ${before ?? none} ${after ?? none} M\0${path}\0`) : []
      return `${tree}\0${rows.join('')}`
    },
    move: (_, stdin) => {
      updateIndex(stdin!)
      return `${writeTree()}\n`
    },
    entry: ([path = '']) => `${index.has(path) ? `100644 ${index.get(path)} 0\t${path}\0` : ''}ignored=${isIgnored(path) ? 0 : 1}\0`,
  }

  const git = (args: string[], init: RunInit): string => {
    const at = (path: string) => files.get(path.startsWith('/') ? path : `${ROOT}/${path}`)
    if (args[0] === 'rev-parse') return `${ROOT}\n${ROOT}/.git\n${ROOT}/.git/index\n${ROOT}/.git/info/exclude\n${ROOT}/.git/info/attributes\nsha1\n`
    if (args[0] === 'ls-files') return ''
    if (args[0] === 'check-attr') return splitNul(init.stdin).map(path => `${path}\0filter\0unspecified\0`).join('')
    if (args[0] === 'cat-file') return init.stdin!.trim().split('\n').map(oid => (objects.has(oid) ? `${oid} blob ${objects.get(oid)!.length}\n` : `${oid} missing\n`)).join('')
    if (args[0] === 'hash-object') {
      const texts = args.includes('--stdin') ? [init.stdin!] : args.includes('--stdin-paths') ? init.stdin!.trim().split('\n').map(path => at(path)!) : [at(args.at(-1)!)!]
      return texts.map(text => `${args.includes('-w') ? keep(text) : hash(text)}\n`).join('')
    }
    if (args[0] === 'diff-tree') {
      const [base, tree] = args.slice(args.indexOf('--') - 2)
      const wanted = args.slice(args.indexOf('--') + 1)
      return compareTrees(base!, tree!).filter(({ path }) => wanted.includes(path)).map(({ path, before, after }) => `${compare(before ?? hash(''), after ?? hash('')).counts}${path}\0`).join('')
    }
    if (args[0] === 'diff') {
      const { counts, text } = compare(args.at(-2)!, args.at(-1)!)
      return args.includes('--numstat') ? `${counts}x\n` : `diff --git a/x b/x\n${text}`
    }
    throw new Error(`fake git does not know: ${args.join(' ')}`)
  }

  const run = (argv: readonly string[], init: RunInit = {}): RunResult => {
    const result = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
    if (argv[0] === 'tee') {
      files.set(argv.at(-1)!, (argv[1] === '-a' ? (files.get(argv.at(-1)!) ?? '') : '') + init.stdin)
      return result('')
    }
    if (argv[0] === 'mkdir' || argv[0] === 'rm') {
      if (argv[0] === 'rm') for (const path of [...files.keys()]) if (path.startsWith(`${argv.at(-1)}/`)) files.delete(path)
      return result('')
    }
    if (isBroken) throw new Error('git is broken')
    if (!isGit) return { ...result(''), exitCode: 128, stderr: 'fatal: not a git repository' }
    return result(argv[0] === 'sh' ? scripts[argv[3] as keyof typeof SCRIPTS](argv.slice(4), init.stdin) : git(argv.slice(1), init))
  }

  return {
    files,
    processes,
    ages: new Map<string, number>(),
    stored: () => [...objects.values(), ...[...files].filter(([path]) => path.startsWith(`${DATA}/`)).map(([, text]) => text)].join('\n'),
    setBroken: (value: boolean) => void (isBroken = value),
    setDelay: (wait: typeof delay) => void (delay = wait),
    leave: (at: number, what?: Left) => processes.leave(at, engine, what),
    /** Another engine process, as after `--resume`. */
    restartEngine: () => void (engine += 1),
    setGit: (value: boolean) => void (isGit = value),
    run,
    /** Answers the plugin's `$.process` and `$.fs` beneath it. */
    mount(on: On) {
      const exists = (path: string) => files.has(path) || [...files.keys()].some(file => file.startsWith(`${path}/`))
      on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }))
      on('process.run', async (_, e) => {
        await delay(e.argv)
        return { value: run(e.argv, e.init) as never }
      })
      on('fs.exists', (_, e) => ({ value: exists(e.path) }))
      on('fs.stat', (_, e) => {
        const text = files.get(e.path)
        if (!exists(e.path)) throw new Error(`no such file: ${e.path}`)
        return { value: { kind: text === undefined ? ('dir' as const) : ('file' as const), size: text?.length ?? 0, mtimeMs: this.ages.get(e.path) ?? Number.MAX_SAFE_INTEGER, isLink: false, realPath: e.path } }
      })
      on('fs.read', (_, e) => ({ value: { base64: btoa(String.fromCharCode(...new TextEncoder().encode(files.get(e.path)!))) } }))
      on('fs.list', (_, e) => {
        const names = new Set([...files.keys()].filter(path => path.startsWith(`${e.path}/`)).map(path => path.slice(e.path.length + 1).split('/')[0]!))
        return { value: [...names].map(name => ({ name, kind: files.has(`${e.path}/${name}`) ? ('file' as const) : ('dir' as const), size: 0, mtimeMs: 0, isLink: false })) }
      })
    },
  }
}
