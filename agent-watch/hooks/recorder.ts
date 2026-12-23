import type { ActionEntry, ChangeEntry, Doubt, Entry, GapEntry, Label, Reach as LoggedReach, Side, Withheld } from './model'
import type { Host } from './host'
import type { Log } from './log'
import type { Around, Location, Orphans, Store } from './snapshot'
import { MAIN } from './model'
import { classify, isOnlyRemoval, isSecret, mayCarrySecret, parse, testOutcome } from './classify'
import { MAX_BYTES, count, entryOf, hashFile, hashText, isEncrypted, isIgnoreFile, locate, lookAround, mayHoldEncrypted, moveEntry, openStore, orphanGroups, ownerOf, processesApart, repositoriesOf, snapshot } from './snapshot'

/** A tool waits this long for the recorder at most; past it the tool runs and a gap opens. */
const MAX_WAIT_MS = 5_000
/** For the look at the paths a command names. */
const MAX_LOOK_MS = 2_000
const MAX_COMMAND_CHARS = 20_000
/** What one command may name before the look at its paths gives up. */
const MAX_PATHS = 5_000
const MAX_PATH_CHARS = 1_024
/** Words read before a command counts as one that may write anywhere. */
const MAX_WORDS = 50_000
/** What one variable may stand for, and where a command may be at once; past it either is unknown. */
const MAX_VALUES = 50
/** Repositories no call has met that one command has git asked about. */
const MAX_REPOSITORIES = 4
/** Work trees no call has met that are met before one command runs. */
const MAX_MET = 8

/** One work tree. Everything below `queue` changes only inside a queued step, unless said otherwise. */
type Tree = {
  at: Location
  /** Absent until it opened. Git may only run through it: without its environment git would write the project's own index. */
  store?: Store
  isProject: boolean
  isWorktree: boolean
  queue: Promise<void>
  /** undefined before the first snapshot and while a gap is open: nothing can be attributed. */
  baseline?: string
  /** When the baseline was taken. */
  checkedAt: number
  /** Set at once, also from outside the queue, when the recorder fell behind. */
  gap?: { id: string; at: number; reason: string }
  writers: Map<string, string>
  /** Whatever may write with no command of its own to match: any of these makes a change's author unknown. */
  background: Set<string>
  readers: Map<string, string>
  editing: Map<string, string>
  /** Edited paths a settings hook (a formatter) may still rewrite, until it settled and a snapshot followed. */
  touched: Map<string, { path: string; agent: string; isSettled: boolean }>
  hasUnconfirmed: boolean
  present: Set<string>
}

export type Call = { id: string; agent: string; at: number; cwd: string }
export type CommandCall = Call & { command: string; description?: string }
export type CommandEnd = { output: string; hasFailed: boolean; isUnfinished: boolean; isReadOnly: boolean; backgroundTask?: string }
/** `undefined`: the tool did not say; `null`: the file did not exist. */
export type EditContents = { before: string | null | undefined; after: string | undefined }

const LINE_ENDINGS = [(text: string) => text, (text: string) => text.replaceAll('\n', '\r\n')]
/** A tool reports text without the byte order mark and CRLF the file really has. */
const SPELLINGS = [...LINE_ENDINGS, ...LINE_ENDINGS.map(spell => (text: string) => `\uFEFF${spell(text)}`)]

/** `cwd`: the folder its command starts in, from which the paths it names are read. */
type Reach = LoggedReach & { cwd?: string }

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A background task as the engine lists it. */
export type Task = { id: string; type: string; command?: string }
/** Subagents and workflows are listed too, but their tool calls are seen one by one. */
const WRITING_TASKS = new Set(['shell', 'monitor', 'MCP task'])

const baseName = (path: string) => path.split('/').at(-1)!

/** The command as written, and without its quoting. */
const spelledOut = (command: string) => [command, command.replace(/\\([^])|["']/g, '$1')]

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')

/** Whether these lower-case texts name the file; the disk may ignore case. */
const isNamedIn = (texts: string[], path: string) => {
  const name = baseName(path).toLowerCase()
  return texts.some(text => text.includes(name) && new RegExp(`(^|[^\\p{L}\\p{N}_.-])${escaped(name)}($|[^\\p{L}\\p{N}_.-])`, 'u').test(text))
}

/** What a command does before and after its `git worktree add` or `remove`. */
const aroundWorktree = (command: string, step: 'add' | 'remove') => {
  const at = command.search(new RegExp(`\\bworktree\\s+${step}\\b`))
  const start = 1 + Math.max(...[';', '&', '|', '\n'].map(mark => command.lastIndexOf(mark, at)))
  return at < 0 ? undefined : { before: command.slice(0, start), after: command.slice(at).replace(/^[^;&|\n]*[;&|\s]*/, '') }
}

/** Stands for text nobody can tell from the command; at the start of a path, for all of it. */
const UNKNOWN = '\0'
/** The same inside one name: a bare `$f` is taken to be in the folder the command is in. */
const UNKNOWN_NAME = '\u0001'
const UNCERTAIN = /[\0\u0001*?]|\[[^\]/]+\]/

const joinPath = (folder: string, word: string) => {
  const full = word.startsWith('/') || word.startsWith(UNKNOWN) ? word : `${folder}/${word}`
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '..') {
      // What is unknown may hold slashes, so a climb out of it may end anywhere.
      if (parts.pop()?.includes(UNKNOWN)) return UNKNOWN
    } else if (part !== '' && part !== '.') parts.push(part)
  }
  return parts[0]?.startsWith(UNKNOWN) ? UNKNOWN : `/${parts.join('/')}`
}

/** The disk may ignore case, and on macOS `/tmp` and `/var` are links that git follows. */
const canonical = (path: string) => path.toLowerCase().replace(/^\/private(?=\/(?:tmp|var|etc)\/)/, '')
const isIn = (path: string, folder: string) => `${path}/`.startsWith(`${folder}/`)

/** What a path with globs or unknown parts may become. Past a few of them anything will do: each more multiplies the time a match may take. */
const patternOf = (path: string) => {
  const [parts, rest] = [path.split(/([\0\u0001*]+|\?|\[[^\]/]+\])/), 8]
  return parts
    .slice(0, rest)
    .map((part, n) => {
      if (n % 2 === 0) return escaped(part)
      if (part.includes(UNKNOWN) || part.includes('**')) return '.*'
      const isHiddenOut = parts[n - 1]!.endsWith('/') && part !== UNKNOWN_NAME
      return `${isHiddenOut ? '(?!\\.)' : ''}[^/]${/[*\u0001]/.test(part) ? '*' : ''}`
    })
    .concat(parts.length > rest ? '.*' : '')
    .join('')
}

/** Which of `roots` a command that names these paths may write in. The rules: docs/design/agent-watch.md § Attribution by interval. */
const treesNamed = (paths: Iterable<string>, roots: string[]): string[] => {
  const all = [...new Set(roots)].map(root => ({ root, at: canonical(root) }))
  const found = new Set<string>()
  for (const path of new Set([...paths].map(canonical))) {
    if (path === UNKNOWN) return all.map(one => one.root)
    const cut = path.search(UNCERTAIN)
    const folder = cut < 0 ? path : path.slice(0, path.lastIndexOf('/', cut))
    // Code is full of `/`, and nothing real writes in a tree by naming the root of the disk.
    if (folder === '/' || folder === '') continue
    const around = all.filter(one => isIn(folder, one.at)).sort((a, b) => b.at.length - a.at.length)[0]
    if (around) found.add(around.root)
    const isRoot = around?.at === folder
    const name = cut < 0 ? '' : path.slice(0, `${path}/`.indexOf('/', cut))
    if ((isRoot && cut < 0) || name.includes(UNKNOWN_NAME)) continue
    const pattern = isRoot ? new RegExp(`^${patternOf(name)}(/|$)`) : undefined
    for (const one of all) if (one.at !== folder && isIn(one.at, folder) && (pattern?.test(one.at) ?? true)) found.add(one.root)
  }
  return [...found]
}

/** Whether a command that names these paths may write one of these files, by a glob or by a folder that holds it. A work tree as a whole does not count, or `git add .` would. */
const mayTouch = (paths: Iterable<string>, files: Iterable<string>, roots: string[]) => {
  const [secret, trees] = [[...files].map(canonical), roots.map(canonical)]
  if (secret.length === 0) return false
  return [...new Set([...paths].map(canonical))].some(named => {
    // With nothing certain in it, it names no file: `git commit -m "$(cat …)"`, or a `/**` in code.
    if (/^(?:\0|\/\*\*)/.test(named)) return false
    // Of `vault/$f`, the folder is what is named.
    const path = named.replace(/\/[\0\u0001]+$/, '')
    if (UNCERTAIN.test(path)) {
      const pattern = new RegExp(`^${patternOf(path)}$`)
      return secret.some(file => pattern.test(file))
    }
    return secret.some(file => file !== path && isIn(file, path)) && !trees.some(root => isIn(root, path))
  })
}

/** What a shell puts in place of these is known. */
const KNOWN_OUTPUT = [[/\$\(pwd\)|`pwd`/g, '${PWD}'], [/\$\(mktemp(?: -\w+)*\)/g, '${TMPDIR}/x'], [/\$\(git rev-parse --show-toplevel\)/g, '${TOPLEVEL}']] as const
/** The word after these is the name of a script, though a folder may bear it too. */
const LAUNCHERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'run', 'make', 'go', 'cargo', 'flutter', 'dart', 'swift'])
/** After one of these a `cd` may not have run. */
const BRANCH = /\|\||\b(?:if|case)\b/

type Paths = {
  named: Set<string>
  /** Those of `named` that may lie in another repository. `undefined`: too many to look at. */
  asked: Set<string> | undefined
}

/**
 * Every path a command names and every folder it enters, read once in the shell's order: `( )` and `$( )` give the folder back, `-C` holds
 * for its command. Then the text split at quotes and brackets is read the same way from the start, for the code it passes to another program.
 * An agent waits while this runs, so no step may cost more than its words.
 */
const pathsOf = (command: string, cwd: string, around: Partial<Around> = {}, own = UNKNOWN): Paths => {
  const values = new Map([['HOME', [around.home || UNKNOWN]], ['TMPDIR', [around.temporary || UNKNOWN]], ['TOPLEVEL', [own]]])
  const named = new Set<string>()
  const asked = new Set<string>()
  const branch = command.search(BRANCH)
  const isBranching = branch >= 0 && /\b(?:cd|pushd)\b/.test(command.slice(branch))
  let left = MAX_WORDS
  /** The folders the command may be in. */
  type Place = string[]

  const few = (all: string[]) => (new Set(all).size > MAX_VALUES ? [UNKNOWN] : [...new Set(all)])
  const learn = (name: string, all: string[]) => values.set(name, few([...(values.get(name) ?? []), ...all]))
  /** What a word may become. */
  const expand = (word: string, place: Place): string[] => {
    let all = ['']
    const parts = word.replace(/\{(?!\w+\})[^]*$|(?<!\$)\{[^]*$/, word.includes('/') ? UNKNOWN : '*').split(/(\$\{[^}]*\}?|\$\w+|\$[?!#$@*-]?)/)
    for (const [n, part] of parts.entries()) {
      const name = /^\$\{?(\w+)\}?$/.exec(part)?.[1]
      const found = n % 2 === 0 ? [part] : /^\$[?!#$-]$/.test(part) ? ['0'] : part === '$' ? [''] : name === 'PWD' ? place : (values.get(name ?? '') ?? [UNKNOWN])
      all = few(all.flatMap(text => found.map(value => text + value)))
    }
    return all.map(text => (/^~(?=\/|$)/.test(text) ? `${around.home || UNKNOWN}${text.slice(1)}` : text))
  }
  const add = (path: string, isAsked: boolean) => {
    const known = path.length > MAX_PATH_CHARS ? UNKNOWN : path
    named.add(known)
    if (isAsked && known !== UNKNOWN) asked.add(known)
  }
  const move = (from: Place, to: string[]): Place => {
    const next = few([...from.flatMap(folder => to.map(one => joinPath(folder, one))), ...(isBranching ? [...from, ...to.map(one => joinPath(cwd, one))] : [])].map(path => (path.length > MAX_PATH_CHARS ? UNKNOWN : path)))
    next.forEach(folder => add(folder, true))
    return next
  }
  /** Reads the words of one simple command and answers where the next one starts. */
  const take = (all: string[], from: Place): Place => {
    if (all.length === 1 && all[0] === 'cd') return move(from, expand('~', from))
    if (all[0] === 'popd') return move(from, [UNKNOWN])
    let [place, here, before] = [from, from, '']
    const loop = all.indexOf('for')
    const [variable, isLoop] = [all[loop + 1] ?? '', loop >= 0 && all[loop + 2] === 'in']
    for (const [n, raw] of all.entries()) {
      const mover = ['cd', 'pushd', '-C'].includes(before) ? before : ''
      if (mover !== '' && raw.startsWith('-')) {
        if (raw === '-') place = here = move(here, [UNKNOWN])
        continue
      }
      const isScript = LAUNCHERS.has(before)
      before = raw
      if (raw.length > MAX_PATH_CHARS || raw.includes('\n')) continue
      const [, name, more, given = ''] = /^(?:([\w-]+)(\+?)=)?([^]*)$/.exec(raw)!
      const texts = expand(given.replace(/^-+[\w-]*(?=[./~$])/, ''), here)
      if ((left -= texts.length * here.length) < 0) return [UNKNOWN]
      if (name !== undefined) learn(name, more === '' ? texts : [UNKNOWN])
      if (isLoop && n > loop + 2) learn(variable, texts)
      if (all[0] === 'read') learn(raw, [UNKNOWN])
      if (mover !== '') {
        here = move(here, texts)
        if (mover !== '-C') place = here
        continue
      }
      for (const text of texts) {
        if (text === '' || text.startsWith('-') || isScript) continue
        const isBare = !text.includes('/')
        const word = isBare ? text.replaceAll(UNKNOWN, UNKNOWN_NAME) : text
        for (const folder of here) add(joinPath(folder, word), !isBare || folder !== cwd || UNCERTAIN.test(word))
      }
    }
    return place
  }

  const text = KNOWN_OUTPUT.reduce((whole, [output, value]) => whole.replace(output, () => value), command)
  const read = ({ segments }: ReturnType<typeof parse>, from: Place) => {
    const outer: Place[] = []
    let place = from
    for (const { words, outTo = '', errTo = '', inner } of segments) {
      inner.forEach(one => read(one, place))
      if (words[0] === '(') outer.push(place)
      if (words[0] === ')') place = outer.pop() ?? place
      const at = words.findIndex(word => !['(', ')', '{', 'do', 'then', 'else', 'if', 'while', '!'].includes(word))
      place = take([...(at < 0 ? [] : words.slice(at)), outTo, errTo].filter(word => word !== ''), place)
    }
  }
  // `parse` leaves a substitution out of its word.
  read(parse(text.replace(/(?<!\\)\$\(|`(?:\\[^]|[^`\\])*`/g, found => `${UNKNOWN}${found}`)), [cwd])

  const outer: Place[] = []
  let place: Place = [cwd]
  for (const [part] of text.matchAll(/[()]|[^()\n;|&]+/g)) {
    if (part === '(') outer.push(place)
    else if (part === ')') place = outer.pop() ?? place
    else place = take(part.split(/[\s'"`:<>,]+/).filter(word => word !== ''), place)
  }
  if (left < 0) named.add(UNKNOWN)
  return { named, asked: left < 0 || asked.size > MAX_PATHS ? undefined : asked }
}

/** What outlives `/clear`: possible writers still at work, and files known to be secret though their name does not say so. */
export type Legacy = { lasting: ReadonlyMap<string, Reach>; secrets: ReadonlySet<string> }

/** `inherited`: from the recorder before `/clear`; otherwise the log says. */
export const createRecorder = (host: Host, log: Log, folder: string, projectDir: string, inherited?: Legacy) => {
  const trees = new Map<string, Tree>()
  const located = new Map<string, Tree>()
  const lost = new Map<string, GapEntry>()
  /** Working folders that no longer exist, each told once. */
  const gone = new Set<string>()
  /** Absolute. */
  const secrets = new Set(inherited?.secrets)
  const named = new Set<string>()
  const live = new Set<string>()
  /** null: the session did not start in a git project. */
  let main: Location | null | undefined
  let loose: Promise<Store> | undefined
  let looseQueue = Promise.resolve()
  let resumedFrom = log.entries.at(-1)?.at
  let gapCount = 0

  const record = (entry: Entry) => log.append(entry)

  /**
   * Every possible writer that a work tree met later, or the next recorder, has to learn of: the calls under way too.
   * In a tree a command this recorder saw begin is a writer; everything else here is background.
   */
  const lasting = new Map<string, Reach>()
  /** The engine process each was started by, as far as the log says. */
  const owners = new Map<string, string | undefined>()
  let owner: string | undefined
  for (const entry of log.entries) {
    if (entry.kind === 'change' && entry.withheld === 'secret') secrets.add(entry.path)
    if (entry.kind !== 'background') continue
    owners.set(entry.id, entry.process)
    const { kind: _, at: __, id, hasEnded, process: ___, ...reach } = entry
    if (hasEnded) lasting.delete(id)
    else lasting.set(id, reach)
  }
  for (const [id, reach] of inherited?.lasting ?? []) lasting.set(id, reach)
  /** Tasks that ended or cannot write: a list the engine made earlier may still name them. */
  const harmless = new Set<string>()

  const keep = async (id: string, reach: Reach) => {
    lasting.set(id, reach)
    record({ kind: 'background', at: await host.now(), id, ...(owner !== undefined && { process: owner }), ...reach })
  }

  /** Ends what commands left behind and the system lists no more, and answers what it does list, if anything was left at all. What was left while it is being asked is in no answer yet. */
  const endGone = async () => {
    const left = [...lasting].filter(([, reach]) => reach.groups)
    const groups = left.length === 0 ? undefined : await orphanGroups(host).catch(() => undefined)
    if (groups) await endLasting(left.filter(([, reach]) => !reach.groups!.some(group => groups.has(group))).map(([key]) => key))
    return groups
  }

  const openGap = async (tree: Tree, reason: string, at?: number) => {
    if (tree.gap) return
    const gap = { id: '', at: at ?? 0, reason }
    tree.gap = gap
    delete tree.baseline
    gap.at = at ?? (await host.now())
    gap.id = `${gap.at}-${(gapCount += 1)}`
    record({ kind: 'gap', ...gap })
  }

  /** For a failure no work tree can recover from: the moment itself is what is missing. */
  const markLost = async (reason: string) => {
    const at = await host.now()
    record({ kind: 'gap', id: `${at}-${(gapCount += 1)}`, at, to: at, reason })
  }

  const enqueue = (tree: Tree, step: () => Promise<void>) => {
    tree.queue = tree.queue.then(async () => {
      if (trees.get(tree.at.root) !== tree) return
      try {
        // Seen where the same session runs twice: the earlier one has to say that it stopped.
        if (await log.isReplaced()) return await openGap(tree, '這個 session 的紀錄由另一個程序接手了')
        await step()
      } catch (error) {
        await openGap(tree, messageOf(error))
      }
    })
    return tree.queue
  }

  const inTime = async (all: Tree[], work: Promise<unknown>) => {
    const isLate = await Promise.race([work.then(() => false), host.sleep(MAX_WAIT_MS).then(() => true)])
    if (isLate) await Promise.all(all.map(tree => openGap(tree, `快照超過 ${MAX_WAIT_MS / 1000} 秒`)))
  }

  const unknownIn = (tree: Tree, doubt: Doubt) => ({ agent: null, doubt, running: [...new Set([...tree.present, ...live])] })

  const authorOf = (tree: Tree, path: string): Pick<ChangeEntry, 'agent' | 'action' | 'doubt' | 'running' | 'readers'> => {
    const unknown = (doubt: Doubt) => unknownIn(tree, doubt)
    const touches = [...tree.touched.values()].filter(touch => touch.path === path)
    const [agent, ...others] = new Set(tree.writers.values())
    if (tree.hasUnconfirmed) return unknown('unconfirmed')
    if (tree.background.size > 0) return unknown('background')
    if (agent === undefined) return unknown(touches.length > 0 ? 'after-edit' : 'no-command')
    if (others.length > 0) return unknown('overlap')
    if (touches.some(touch => touch.agent !== agent)) return unknown('after-edit')

    const readers = [...tree.readers].filter(([, reader]) => reader !== agent).map(([id]) => id)
    return { agent, ...(tree.writers.size === 1 && { action: [...tree.writers.keys()][0]! }), ...(readers.length > 0 && { readers }) }
  }

  const absolute = (tree: Tree, path: string) => `${tree.at.root}/${path}`

  const storeOf = async (tree: Tree) => {
    if (tree.store) return tree.store
    const store = await openStore(host, folder, tree.at)
    for (const path of secrets) if (path.startsWith(`${tree.at.root}/`)) store.secrets.add(path.slice(tree.at.root.length + 1))
    return (tree.store = store)
  }

  /** Attributes what changed since the last checkpoint and starts the next interval. Runs inside the queue. */
  const checkpoint = async (tree: Tree) => {
    const gap = tree.gap
    const at = await host.now()
    const settled = [...tree.touched].filter(([, touch]) => touch.isSettled).map(([id]) => id)
    const isBusy = (path: string) => [...tree.editing.values()].includes(path)
    let taken
    let store: Store
    try {
      store = await storeOf(tree)
      const take = () => snapshot(host, store, tree.baseline, isBusy)
      taken = await take().catch(take)
    } catch (error) {
      if (await host.exists(tree.at.root)) throw error
      trees.delete(tree.at.root)
      for (const [cwd, one] of located) if (one === tree) located.delete(cwd)
      if (tree.gap) record({ kind: 'gap', ...tree.gap, to: at })
      else if (tree.writers.size === 0 ? tree.background.size > 0 : [...tree.writers.keys()].some(id => !removals.has(id))) {
        record({ kind: 'gap', id: `${at}-${(gapCount += 1)}`, at: tree.checkedAt, to: at, reason: `${tree.at.root} 在比對前就被移除，裡面最後的改動沒有記到` })
      }
      return
    }

    if (tree.gap !== gap) return
    if (tree.gap) {
      record({ kind: 'gap', ...tree.gap, to: at })
      delete tree.gap
    } else {
      for (const { isUnsure, ...change } of taken.changes) {
        const place = tree.isProject ? 'project' : 'outside'
        record({ kind: 'change', at, ...(isUnsure ? unknownIn(tree, 'no-command') : authorOf(tree, change.path)), store: store.dir, place, ...change, path: absolute(tree, change.path) })
      }
    }
    tree.baseline = taken.tree
    tree.checkedAt = at
    tree.hasUnconfirmed = false
    tree.present = new Set(live)
    for (const id of settled) tree.touched.delete(id)
  }

  /** What a command's end still has to settle: the trees it may write in, those met while it runs included. */
  const running = new Map<string, Beginning & { agent: string; command: string }>()
  /** Commands under way that can only delete. */
  const removals = new Set<string>()

  const reaches = ({ command, cwd = projectDir, roots }: Reach, root: string) =>
    command === undefined || roots?.includes(root) === true || treesNamed(pathsOf(command, cwd, around, treeAt(cwd)).named, [...trees.keys(), root]).includes(root)
  const treeAt = (cwd: string) => located.get(cwd)?.at.root

  const callKey = (id: string) => `call:${id}`
  const isCall = (key: string) => key.startsWith('call:')
  const isDetachedKey = (key: string) => key.startsWith('detached:')
  const isTask = (key: string) => !isCall(key) && !isDetachedKey(key)

  const treeOf = async (cwd: string): Promise<Tree | null> => {
    const known = located.get(cwd)
    if (known) return known
    let at
    try {
      at = await locate(host, cwd)
    } catch (error) {
      const reason = `讀不到 ${cwd} 的 git：${messageOf(error)}`
      const isGone = !(await host.exists(cwd))
      const since = await host.now()
      if (isGone && !gone.has(cwd)) {
        gone.add(cwd)
        await markLost(reason)
      } else if (isGone) return null
      else if (!lost.has(cwd)) {
        const gap: GapEntry = { kind: 'gap', id: `${since}-${(gapCount += 1)}`, at: since, reason }
        lost.set(cwd, gap)
        record(gap)
      }
      return null
    }
    gone.delete(cwd)
    const gap = lost.get(cwd)
    if (gap) {
      lost.delete(cwd)
      record({ ...gap, to: await host.now() })
    }
    if (main === undefined) main = at
    if (at === null) return null

    let tree = trees.get(at.root)
    if (!tree) {
      const own = new Set([...running.keys()].map(callKey))
      const isProject = main ? at.common === main.common : `${at.root}/`.startsWith(`${projectDir}/`)
      tree = {
        at,
        isProject,
        isWorktree: main ? isProject && at.root !== main.root : false,
        queue: Promise.resolve(),
        checkedAt: 0,
        writers: new Map(),
        background: new Set([...lasting].filter(([key, reach]) => !own.has(key) && reaches(reach, at.root)).map(([key]) => key)),
        readers: new Map(),
        editing: new Map(),
        touched: new Map(),
        hasUnconfirmed: false,
        present: new Set(live),
      }
      trees.set(at.root, tree)
      const opened = tree
      for (const [id, call] of running) {
        if (!treesNamed(call.named, [...trees.keys(), at.root]).includes(at.root)) continue
        call.trees.push(opened)
        ;(call.isSkipped ? opened.readers : opened.writers).set(id, call.agent)
      }
      void enqueue(opened, async () => {
        if (resumedFrom !== undefined) await openGap(opened, '這段時間沒有在記錄', resumedFrom)
        resumedFrom = undefined
        await checkpoint(opened)
      })
    }
    located.set(cwd, tree)
    return tree
  }

  const meet = async (agent: string, cwd?: string) => {
    if (!live.has(agent)) {
      live.add(agent)
      for (const tree of trees.values()) tree.present.add(agent)
    }
    if (agent !== MAIN && !named.has(agent)) {
      named.add(agent)
      const found = (await host.agents()).find(one => one.id === agent)
      record({ kind: 'agent', at: await host.now(), id: agent, status: 'running', ...(found && { name: found.name }) })
    }
    if (cwd === undefined) return
    const tree = await treeOf(cwd)
    if (tree?.isWorktree && !named.has(`${agent} ${tree.at.root}`)) {
      named.add(`${agent} ${tree.at.root}`)
      record({ kind: 'agent', at: await host.now(), id: agent, isWorktree: true })
    }
  }

  type Unseen = ActionEntry['isCommandWithheld']
  type Beginning = {
    trees: Tree[]
    isSkipped: boolean
    named: Set<string>
    /** The command's text may hold what another repository encrypts, or not everything it names was looked at. */
    withheld?: Unseen
    /** Work trees it may write in that nobody has met. */
    missed: string[]
    /** What git listed before it ran. `undefined`: git gave no list. */
    listed?: string[]
    /** Process groups others had left by then. */
    orphans: Set<number>
  }
  /** As last heard. */
  let around: Around | undefined
  /** By background task: the process groups others had left when it began. */
  const orphansAt = new Map<string, Set<number>>()

  /** Whether the command may write a file another repository encrypts: it names something there, and which file it writes is not asked. */
  const mayHoldForeign = async (asked: Set<string> | undefined, listed: string[]): Promise<Unseen> => {
    if (!asked) return 'unchecked'
    const looked = [...asked].map(path => path.replace(/[\0\u0001][^]*$/, '*'))
    if (looked.length === 0) return undefined
    const roots = [...new Set(await repositoriesOf(host, [...new Set(looked)].sort()))].filter(root => root !== '' && !trees.has(root) && !listed.includes(root))
    const found = await Promise.all(roots.slice(0, MAX_REPOSITORIES).map(root => mayHoldEncrypted(host, root)))
    return found.includes(true) || (roots.length > MAX_REPOSITORIES ? 'unchecked' : undefined)
  }

  /** Whether a part of a command does more than read, and names the tree. */
  const isAtWorkIn = (part: string, cwd: string, root: string) =>
    treesNamed(pathsOf(part, cwd, around, treeAt(cwd)).named, [...trees.keys(), root]).includes(root) && classify(part).labels.some(label => label.kind !== 'read')

  /** What a command may write in, and whether its text may hold a secret of another repository. Work trees of the project are met now. */
  const beginningOf = async (call: CommandCall, isSkipped: boolean, orphans = new Set<number>()): Promise<Beginning> => {
    const own = await treeOf(call.cwd)
    const heard = isSkipped ? undefined : await lookAround(host, main?.root ?? projectDir).catch(() => undefined)
    around = heard ?? around
    const listed = main && heard?.roots.length === 0 ? undefined : heard?.roots
    const { named, asked } = pathsOf(call.command, call.cwd, around, own?.at.root)
    const claimed = treesNamed(named, [...trees.keys(), ...(listed ?? [])])
    const removal = aroundWorktree(call.command, 'remove')
    const unmet = claimed.filter(root => !trees.has(root) && (!removal || isAtWorkIn(removal.before, call.cwd, root) || isAtWorkIn(removal.after, call.cwd, root)))
    const meetAndLook = async () => {
      const [found] = await Promise.all([mayHoldForeign(asked, listed ?? []).catch((): Unseen => 'unchecked'), ...unmet.slice(0, MAX_MET).map(treeOf)])
      return found
    }
    const withheld = isSkipped ? undefined : await Promise.race([meetAndLook(), host.sleep(MAX_LOOK_MS).then((): Unseen => 'unchecked')])
    return {
      trees: [...trees.values()].filter(tree => tree === own || claimed.includes(tree.at.root)),
      isSkipped,
      named,
      withheld,
      missed: unmet.filter(root => !trees.has(root)),
      listed,
      orphans,
    }
  }

  /** It may write a file whose content must not be kept, so the command may hold that content. */
  const carriesSecret = (command: string, reached: Tree[], named: Set<string>) => {
    const texts = spelledOut(command.toLowerCase())
    const files = [...secrets, ...reached.flatMap(tree => [...(tree.store?.secrets ?? [])].map(path => absolute(tree, path)))]
    return mayCarrySecret(command) || files.some(path => isNamedIn(texts, path)) || mayTouch(named, files, [...trees.keys()])
  }

  const shorten = (command: string) => (command.length > MAX_COMMAND_CHARS ? `${command.slice(0, MAX_COMMAND_CHARS)}\n（後面 ${command.length - MAX_COMMAND_CHARS} 個字沒有保存）` : command)

  /** Goes into the log, so a command that may hold a secret is left out; without it the reach is unknown. */
  const reachOf = ({ command, cwd }: CommandCall, { trees: reached, named, withheld, missed }: Beginning): Reach =>
    // Which files are secret is known only once the store opened.
    withheld !== undefined || reached.some(tree => !tree.store) || carriesSecret(command, reached, named) ? {} : { command: shorten(command), cwd, roots: [...reached.map(tree => tree.at.root), ...missed] }

  const beginCommand = async (call: CommandCall) => {
    await meet(call.agent, call.cwd)
    const isSkipped = classify(call.command).isReadOnly
    const beginning = await beginningOf(call, isSkipped, new Set((await endGone())?.keys()))
    const { trees: reached } = beginning
    running.set(call.id, { agent: call.agent, command: call.command, ...beginning })
    if (isSkipped) {
      for (const tree of reached) tree.readers.set(call.id, call.agent)
      return
    }
    await keep(callKey(call.id), { agent: call.agent, ...reachOf(call, beginning) })
    if (isOnlyRemoval(call.command)) removals.add(call.id)
    contest(edit => edit.agent !== call.agent && edit.tree !== null && reached.includes(edit.tree))
    await inTime(reached, Promise.all(reached.map(tree =>
      enqueue(tree, async () => {
        try {
          await checkpoint(tree)
        } finally {
          tree.writers.set(call.id, call.agent)
        }
      }),
    )))
  }

  /** The process groups left running by what began at `since`, beside `orphans`, and is over: two commands at once may both claim one. `undefined`: the system does not say, and the text says one may be. */
  const leftBy = async (since: number, mayDetach: boolean, orphans = new Set<number>(), engine?: string): Promise<number[] | undefined> => {
    const groups = await orphanGroups(host).catch(() => undefined)
    if (!groups) return mayDetach ? undefined : []
    // `ps` tells whole seconds, on Linux by a clock that may be one behind.
    const left = [...groups].filter(([group, { start }]) => start >= Math.floor(since / 1000) - 1 && !orphans.has(group))
    if (left.length === 0) return []
    const { others, helpers } = await processesApart(host, engine, left.flatMap(([, { pids }]) => pids)).catch(() => ({ others: new Set(), helpers: new Set() }))
    return left.filter(([, { pids }]) => !pids.some(pid => others.has(pid)) && !pids.every(pid => helpers.has(pid))).map(([group]) => group)
  }

  /** Until its own shell is over, what a background task leaves behind cannot be told from the task: it counts from before the task stops to. */
  const endTasks = async (tasks: string[]) => {
    // Asked for all before any is kept: what two that ended together may both have left counts in the work trees of both.
    const ended = await Promise.all(tasks.map(async task => {
      const { since, mayDetach = false, ...reach } = lasting.get(task) ?? {}
      return { task, reach, left: since === undefined ? [] : await leftBy(since, mayDetach, orphansAt.get(task), owners.get(task)) }
    }))
    for (const { task, reach, left } of ended) {
      if (left?.length === 0) continue
      const key = `detached:${task}`
      await keep(key, { ...reach, ...(left && { groups: left }) })
      for (const tree of trees.values()) if (reaches(reach, tree.at.root)) void enqueue(tree, async () => void tree.background.add(key))
    }
    await endLasting(tasks)
  }

  /** For a time that is over: something in it was not compared. */
  const tellMissed = async (at: number, reason: string) => {
    const to = await host.now()
    record({ kind: 'gap', id: `${to}-${(gapCount += 1)}`, at, to, reason })
  }

  /** A work tree the command made itself has nothing to compare with. */
  const tellMade = async (call: CommandCall, { named, listed }: Beginning) => {
    const made = aroundWorktree(call.command, 'add')
    if (!made) return
    const roots = (await lookAround(host, main?.root ?? projectDir).catch(() => undefined))?.roots ?? []
    for (const root of treesNamed(named, roots)) {
      if (trees.has(root) || listed?.includes(root)) continue
      const isAtWork = isAtWorkIn(made.after, call.cwd, root)
      await treeOf(root)
      if (isAtWork) await tellMissed(call.at, `${root} 是指令自己建立的工作樹，這個指令在裡面的改動沒有記到`)
    }
  }

  const endCommand = async (call: CommandCall, result: CommandEnd) => {
    const { labels, test, isReadOnly, mayDetach } = classify(call.command)
    // Without one in `running` it began under the recorder before.
    const beginning = running.get(call.id) ?? (await beginningOf(call, isReadOnly))
    const { trees: reached, isSkipped, named, withheld, missed, listed, orphans } = beginning
    running.delete(call.id)
    const isUnconfirmed = isSkipped && !result.isReadOnly
    const outcome = test && testOutcome(test, result)
    const isCommandWithheld = isSkipped ? undefined : carriesSecret(call.command, reached, named) || withheld
    record({
      kind: 'action',
      id: call.id,
      agent: call.agent,
      at: call.at,
      end: await host.now(),
      labels: labels.map((label): Label => (label.kind === 'test' && outcome ? { kind: 'test', ...outcome } : label)),
      ...(isCommandWithheld ? { isCommandWithheld } : { command: shorten(call.command) }),
      ...(call.description !== undefined && { description: call.description }),
      ...(result.hasFailed && { hasFailed: true as const }),
      ...(isUnconfirmed && { isUnconfirmed: true as const }),
    })

    const task = result.backgroundTask
    const reach = reachOf(call, beginning)
    const background: string[] = []
    if (task !== undefined && result.isReadOnly) harmless.add(task)
    else if (task !== undefined) {
      background.push(task)
      orphansAt.set(task, orphans)
      await keep(task, { ...reach, since: call.at, ...(mayDetach && { mayDetach }) })
    }
    const left = result.isReadOnly || task !== undefined ? [] : await leftBy(call.at, mayDetach, orphans)
    if (left?.length !== 0) {
      background.push(`detached:${call.id}`)
      await keep(`detached:${call.id}`, { ...reach, ...(left && { groups: left }) })
    }
    for (const tree of reached) {
      if (isSkipped && !isUnconfirmed) {
        tree.readers.delete(call.id)
        continue
      }
      void enqueue(tree, async () => {
        try {
          if (isUnconfirmed) tree.hasUnconfirmed = true
          await checkpoint(tree)
        } finally {
          tree.writers.delete(call.id)
          tree.readers.delete(call.id)
          tree.background.delete(callKey(call.id))
          removals.delete(call.id)
          for (const key of background) tree.background.add(key)
        }
      })
    }
    await endLasting([callKey(call.id)])
    await endGone()
    if (missed.length > 0) await tellMissed(call.at, `指令可能寫到還沒記錄過的工作樹，裡面的改動可能沒有記到：${missed.join('、')}`)
    const isOutside = [...named].some(path => !isIn(canonical(path), canonical(treeAt(call.cwd) ?? call.cwd)))
    if (!isSkipped && main && !listed && isOutside) await tellMissed(call.at, '讀不到這個專案有哪些工作樹，指令在其他工作樹裡的改動可能沒有記到')
    if (!isSkipped) await tellMade(call, beginning)
  }

  /** A tool whose writes nobody reports (an MCP server's): while it runs, no change has a certain author. */
  const beginOpaque = async (id: string, agent: string) => {
    await keep(callKey(id), { agent })
    contest(() => true)
    const all = [...trees.values()]
    await inTime(all, Promise.all(all.map(tree =>
      enqueue(tree, async () => {
        try {
          await checkpoint(tree)
        } finally {
          tree.background.add(callKey(id))
        }
      }),
    )))
  }

  const release = (tree: Tree, keys: string[]) => {
    if (keys.length === 0) return
    void enqueue(tree, async () => {
      if (!keys.some(key => tree.writers.has(key) || tree.background.has(key))) return
      try {
        await checkpoint(tree)
      } finally {
        for (const key of keys) {
          tree.writers.delete(key)
          tree.background.delete(key)
        }
      }
    })
  }

  const endLasting = async (keys: string[]) => {
    for (const key of keys) {
      if (lasting.delete(key)) record({ kind: 'background', at: await host.now(), id: key, hasEnded: true })
    }
    for (const tree of trees.values()) release(tree, keys)
  }

  const endOpaque = (id: string) => endLasting([callKey(id)])

  /** `since`: when it began, or was first heard of. */
  const startBackground = async (task: string, since: number, command = '') => {
    const all = [...trees.values()]
    await keep(task, { since, ...(classify(command).mayDetach && { mayDetach: true }) })
    for (const tree of all) void enqueue(tree, async () => void tree.background.add(task))
  }

  const endBackground = (task: string) => {
    harmless.add(task)
    return endTasks([task])
  }

  /** `tasks` is every background task the session still has, whichever agent started it. */
  const setBackground = async (tasks: Task[]) => {
    await endTasks([...lasting.keys()].filter(key => isTask(key) && !tasks.some(task => task.id === key)))
    await endGone()
    for (const { id, type, command } of tasks) {
      if (lasting.has(id) || harmless.has(id) || !WRITING_TASKS.has(type)) continue
      if (command === undefined || !classify(command).isReadOnly) await startBackground(id, await host.now(), command)
    }
  }

  /** `isContested`: somebody else could write the file meanwhile, so what the disk holds after it is no proof. */
  type Edit = { agent: string; tree: Tree | null; path: string; isSecret: boolean; isContested: boolean }
  const edits = new Map<string, Edit>()
  type Finished = { call: Call; edit: Edit; contents: EditContents; disk: Promise<string | undefined> | undefined; isAlone: boolean }
  /** By file: edits that ended while another of the same file had not. */
  const finished = new Map<string, Finished[]>()

  /** Each edit after the one that wrote what it found. */
  const inWrittenOrder = (all: Finished[]): Finished[] => {
    const left = [...all]
    const ordered: Finished[] = []
    while (left.length > 0) {
      const first = left.findIndex(one => !left.some(other => other !== one && other.contents.after === one.contents.before))
      ordered.push(...left.splice(Math.max(0, first), 1))
    }
    return ordered
  }

  const contest = (isRival: (edit: Edit) => boolean) => {
    for (const edit of edits.values()) if (isRival(edit)) edit.isContested = true
  }

  /** The path with links resolved, also where the file or the folders above it are still to be made. */
  const placeOf = async (path: string): Promise<string> => {
    const real = await host.realPath(path)
    const cut = path.lastIndexOf('/')
    if (real !== undefined || cut < 0) return real ?? path
    const parent = cut === 0 ? '/' : await placeOf(path.slice(0, cut))
    return `${parent === '/' ? '' : parent}${path.slice(cut)}`
  }

  /** The file belongs to a repository with no store here, which alone can say whether it encrypts the file. */
  const isEncryptedElsewhere = async (tree: Tree | null, path: string) => {
    const above = path.split('/').slice(0, -1).map((_, n, parts) => parts.slice(0, n + 1).join('/') || '/').reverse()
    const inner = tree ? above.filter(folder => folder.startsWith(`${tree.at.root}/`)) : above
    const existing: string[] = []
    for (const folder of inner) if (await host.exists(folder)) existing.push(folder)
    let isElsewhere = tree === null
    for (const folder of isElsewhere ? [] : existing) isElsewhere ||= await host.exists(`${folder}/.git`)
    if (!isElsewhere) return false
    return isEncrypted(host, existing[0]!, [path]).catch(() => true)
  }

  /** `file` as the tool names it, `path` where that leads. Remembered at once: a command that names it may begin before the edit is recorded. */
  const isSecretEdit = async (tree: Tree | null, file: string, path: string) => {
    const isHidden = isSecret(file) || isSecret(path) || (await isEncryptedElsewhere(tree, path))
    if (isHidden) secrets.add(path)
    return isHidden
  }

  const hasOtherWriter = (tree: Tree, agent: string) => tree.background.size > 0 || [...tree.writers.values()].some(writer => writer !== agent)

  const beginEdit = async (call: Call, file: string) => {
    await meet(call.agent, call.cwd)
    const path = await placeOf(file)
    const tree = [...trees.values()].filter(one => path.startsWith(`${one.at.root}/`)).sort((a, b) => b.at.root.length - a.at.root.length)[0] ?? null
    const relative = tree ? path.slice(tree.at.root.length + 1) : path
    const isHidden = await isSecretEdit(tree, file, path)
    // No waiting from here to `edits.set`: two edits of one file would not see each other.
    const isRival = (edit: Edit) => edit.tree === tree && edit.path === relative
    const isContested = [...edits.values()].some(isRival) || (tree !== null && hasOtherWriter(tree, call.agent))
    contest(isRival)
    edits.set(call.id, { agent: call.agent, tree, path: relative, isSecret: isHidden, isContested })
    if (!tree) return
    // Waiting for the queue keeps this write out of a snapshot already being taken.
    await inTime([tree], enqueue(tree, async () => {
      tree.editing.set(call.id, relative)
      tree.touched.set(call.id, { path: relative, agent: call.agent, isSettled: false })
    }))
  }

  const reasonToWithhold = (isHidden: boolean, contents: EditContents): Withheld | undefined => {
    if (isHidden) return 'secret'
    if (contents.before === undefined || contents.after === undefined) return 'large'
    const texts = [contents.before ?? '', contents.after]
    if (texts.some(text => new TextEncoder().encode(text).length > MAX_BYTES)) return 'large'
    return texts.some(text => text.includes('\0')) ? 'binary' : undefined
  }

  /** Which spelling of `text` has this hash, if any. */
  const spellingOf = async (store: Store, path: string, text: string, oid: string) => {
    for (const spell of SPELLINGS) if ((await hashText(host, store, path, spell(text), false)) === oid) return spell
    return undefined
  }

  const looseStore = () => (loose ??= openStore(host, folder, null).catch(error => {
    loose = undefined
    throw error
  }))

  /** `isDiskSure`: `disk` was read right after the tool, with nobody else able to write. */
  const recordEdit = async (call: Call, { tree, path, isSecret: isNamedSecret }: Edit, contents: EditContents, disk: string | undefined, isDiskSure: boolean) => {
    const treeStore = tree && (await storeOf(tree))
    const entry = treeStore && (await entryOf(host, treeStore, path))
    const isInTree = tree !== null && !entry!.isNested
    const isTracked = isInTree && !entry!.isIgnored
    const store = isInTree ? treeStore! : await looseStore()
    const name = isInTree || !tree ? path : absolute(tree, path)
    if (isInTree && isNamedSecret) store.secrets.add(path)
    const withheld = reasonToWithhold(isNamedSecret || store.secrets.has(path), contents)
    const isKept = withheld === undefined
    const base = isTracked ? entry!.side : null
    const mode = base?.mode ?? '100644'

    const baseSpelling = base && typeof contents.before === 'string' ? await spellingOf(store, name, contents.before, base.oid) : undefined
    const found = (isInTree ? disk : undefined) ?? (await hashFile(host, store, name, isKept))
    const written = contents.after === undefined ? undefined : await spellingOf(store, name, contents.after, found)
    const spell = written ?? baseSpelling ?? SPELLINGS[0]!
    const isOverwritten = contents.after !== undefined && !written && !isDiskSure
    const after: NonNullable<Side> = { mode, oid: isOverwritten ? await hashText(host, store, name, spell(contents.after!), isKept) : found }

    let before: Side = null
    if (contents.before === undefined) before = base
    else if (contents.before !== null) before = baseSpelling ? base : { mode, oid: await hashText(host, store, name, spell(contents.before), isKept) }

    const at = await host.now()
    const isInFolder = main === null && name.startsWith(`${projectDir}/`)
    const place = isTracked ? (tree!.isProject ? 'project' : 'outside') : isInTree ? 'ignored' : isInFolder ? 'project' : 'outside'
    const add = async (from: Side, to: Side, author: Pick<ChangeEntry, 'agent' | 'action' | 'doubt' | 'running' | 'readers'>) => {
      if (from?.oid === to?.oid) return
      const counted = await count(host, store, name, from, to)
      const reason = withheld ?? counted.withheld
      record({ kind: 'change', at, ...author, store: store.dir, path: isInTree ? absolute(tree!, path) : name, place, before: from, after: to, added: counted.added, removed: counted.removed, ...(reason && { withheld: reason }) })
    }
    if (isTracked && tree!.baseline !== undefined) await add(base, before, authorOf(tree!, path))
    await add(before, after, { agent: call.agent, action: call.id })
    if (isTracked) {
      if (withheld) store.held.set(path, withheld)
      if (isIgnoreFile(path)) store.hasNewIgnore = true
      const moved = await moveEntry(host, store, path, after)
      if (tree!.baseline !== undefined) tree!.baseline = moved
    }
  }

  const endEdit = async (call: Call, file: string, contents: EditContents | undefined) => {
    const edit = edits.get(call.id) ?? { agent: call.agent, tree: null, path: file, isSecret: await isSecretEdit(null, file, await placeOf(file)), isContested: true }
    const { tree, path } = edit
    edits.delete(call.id)
    record({ kind: 'action', id: call.id, agent: call.agent, at: call.at, end: await host.now(), labels: [{ kind: 'edit', path: file }], ...(!contents && { hasFailed: true as const }) })
    if (!tree) {
      if (contents) looseQueue = looseQueue.then(() => recordEdit(call, edit, contents, undefined, false)).catch(error => markLost(`${path}：${messageOf(error)}`))
      return
    }

    // Read before the tool's result goes back: a formatter hook may rewrite the file right after.
    const isAlone = !edit.isContested && !hasOtherWriter(tree, call.agent)
    const isHidden = edit.isSecret || tree.store?.secrets.has(path) === true
    const disk = contents && tree.store && Promise.race([
      hashFile(host, tree.store, path, reasonToWithhold(isHidden, contents) === undefined).catch(() => undefined),
      host.sleep(MAX_WAIT_MS).then(() => undefined),
    ])
    const key = absolute(tree, path)
    if (contents) finished.set(key, [...(finished.get(key) ?? []), { call, edit, contents, disk, isAlone }])
    else void enqueue(tree, async () => void [tree.editing.delete(call.id), tree.touched.delete(call.id)])

    // Edits of one file at once may end in another order than they wrote: they are recorded together, once all are over.
    if (![...edits.values()].some(one => one.tree === tree && one.path === path)) {
      const over = inWrittenOrder(finished.get(key) ?? [])
      finished.delete(key)
      if (over.length > 0) {
        void enqueue(tree, async () => {
          try {
            for (const one of over) {
              const found = await one.disk
              await recordEdit(one.call, one.edit, one.contents, found, one.isAlone && found !== undefined)
            }
          } finally {
            for (const one of over) tree.editing.delete(one.call.id)
          }
        })
        // What the old rules hid joins the baseline now, before anyone edits it.
        if (isIgnoreFile(path)) void enqueue(tree, () => checkpoint(tree))
      }
    }
    await disk
  }

  const settleEdit = (id: string) => {
    for (const tree of trees.values()) {
      void enqueue(tree, async () => {
        const touch = tree.touched.get(id)
        if (touch) touch.isSettled = true
      })
    }
  }

  const endAgent = async (agent: string, answer: string) => {
    const at = await host.now()
    if (answer !== '') record({ kind: 'answer', at, agent, text: answer })
    if (agent !== MAIN) record({ kind: 'agent', at, id: agent, status: 'ended' })
    named.delete(agent)
    live.delete(agent)
    // A refused or cut-off call reports no end. It ended with its agent, and with nobody running none can still be under way.
    await endLasting([...lasting].filter(([key, reach]) => isCall(key) && (live.size === 0 || reach.agent === agent)).map(([key]) => key))
    for (const tree of trees.values()) {
      const left = [...tree.writers].filter(([, owner]) => owner === agent).map(([id]) => id)
      for (const [id, owner] of [...tree.readers]) if (owner === agent) tree.readers.delete(id)
      for (const touch of tree.touched.values()) if (touch.agent === agent) touch.isSettled = true
      release(tree, left)
    }
  }

  return {
    start: async (cwd: string) => {
      owner = await ownerOf(host).catch(() => undefined)
      // A call or a task of an engine that is gone went with it, and what the recorder before no longer had is over. For a process left behind the system is asked.
      const isOver = (key: string) => (inherited ? !inherited.lasting.has(key) : owner !== undefined && owners.get(key) !== owner)
      await endLasting([...lasting.keys()].filter(key => isCall(key) && isOver(key)))
      await endTasks([...lasting.keys()].filter(key => isTask(key) && isOver(key)))
      await endGone()
      for (const [id, reach] of inherited?.lasting ?? []) if (lasting.has(id)) await keep(id, reach)
      if (inherited || log.entries.length > 0) {
        const alive = new Set((await host.agents()).filter(one => one.isRunning).map(one => one.id))
        const status = new Map(log.entries.flatMap(entry => (entry.kind === 'agent' && entry.status ? [[entry.id, entry.status] as const] : [])))
        for (const [id, last] of status) if (last === 'running' && !alive.has(id)) record({ kind: 'agent', at: await host.now(), id, status: 'ended' })
        // While one of these runs, its call may still be under way, whoever else ends. The engine lists no main agent.
        for (const id of alive) await meet(id)
        if ([...lasting].some(([key, reach]) => isCall(key) && (reach.agent ?? MAIN) === MAIN)) live.add(MAIN)
      }
      // The session that opened these is gone, and only it knew their ids: nothing else would ever close them.
      const left = new Map<string, GapEntry>()
      for (const entry of log.entries) if (entry.kind === 'gap') left.set(entry.id, entry)
      for (const gap of left.values()) if (gap.to === undefined) record({ ...gap, to: await host.now() })
      const tree = await treeOf(cwd)
      if (!tree && resumedFrom !== undefined) {
        record({ kind: 'gap', id: `${resumedFrom}-resumed`, at: resumedFrom, to: await host.now(), reason: '這段時間沒有在記錄' })
        resumedFrom = undefined
      }
    },
    beginAgent: async (id: string, name: string) => {
      named.add(id)
      live.add(id)
      for (const tree of trees.values()) tree.present.add(id)
      record({ kind: 'agent', at: await host.now(), id, name, status: 'running' })
    },
    meet,
    lose: markLost,
    prompt: async (agent: string, text: string) => record({ kind: 'prompt', at: await host.now(), agent, text }),
    endAgent,
    beginCommand,
    endCommand,
    beginEdit,
    endEdit,
    settleEdit,
    beginOpaque,
    endOpaque,
    startBackground,
    setBackground,
    endBackground,
    /** Another tool's call, seen once it is over. */
    note: async (call: Omit<Call, 'cwd'>, note: Pick<ActionEntry, 'labels' | 'read' | 'hasFailed'>) => {
      await meet(call.agent)
      record({ kind: 'action', id: call.id, agent: call.agent, at: call.at, end: await host.now(), ...note })
    },
    /** A command that may write is under way: what it changed is compared only once it ends. */
    hasPending: () => [...running.values()].some(one => !one.isSkipped),
    /** False only once git said so: a git that cannot be read is a gap. */
    isGit: () => main !== null,
    /** A command that began under the recorder before, whose end was not seen yet. */
    isInherited: (id: string) => lasting.has(callKey(id)) && !running.has(id),
    legacy: (): Legacy => ({ lasting, secrets }),
    hasBackground: () => [...trees.values()].some(tree => tree.background.size > 0),
    settled: async () => {
      await Promise.all([looseQueue, ...[...trees.values()].map(tree => tree.queue)])
      await log.settled()
    },
  }
}

export type Recorder = ReturnType<typeof createRecorder>
