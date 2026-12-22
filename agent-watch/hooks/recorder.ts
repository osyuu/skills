import type { ActionEntry, ChangeEntry, Doubt, Entry, GapEntry, Label, Side, Withheld } from './model'
import type { Host } from './host'
import type { Log } from './log'
import type { Location, Store } from './snapshot'
import { MAIN } from './model'
import { classify, isSecret, mayCarrySecret, testOutcome } from './classify'
import { MAX_BYTES, count, entryOf, hashFile, hashText, locate, moveEntry, openStore, snapshot } from './snapshot'

/** A tool waits this long for the recorder at most; past it the tool runs and a gap opens. */
const MAX_WAIT_MS = 5_000
const MAX_COMMAND_CHARS = 20_000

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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A command run elsewhere can only write into this tree if it names it or climbs out of its own. */
const mayReach = (command: string, root: string) => command.includes(root.split('/').at(-1)!) || /(^|[\s/"'=])\.\.($|[\s/"';&|)])/.test(command)

export const createRecorder = (host: Host, log: Log, folder: string, projectDir: string) => {
  const trees = new Map<string, Tree>()
  const located = new Map<string, Tree>()
  const lost = new Set<string>()
  const named = new Set<string>()
  const live = new Set<string>()
  /** null: the session did not start in a git project. */
  let main: Location | null | undefined
  let loose: Promise<Store> | undefined
  let looseQueue = Promise.resolve()
  let resumedFrom = log.entries.at(-1)?.at
  let gapCount = 0

  const record = (entry: Entry) => log.append(entry)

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

  const authorOf = (tree: Tree, path: string): Pick<ChangeEntry, 'agent' | 'action' | 'doubt' | 'running' | 'readers'> => {
    const unknown = (doubt: Doubt) => ({ agent: null, doubt, running: [...new Set([...tree.present, ...live])] })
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

  const storeOf = async (tree: Tree) => (tree.store ??= await openStore(host, folder, tree.at))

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
      return
    }

    if (tree.gap !== gap) return
    if (tree.gap) {
      record({ kind: 'gap', ...tree.gap, to: at })
      delete tree.gap
    } else {
      for (const change of taken.changes) {
        const place = tree.isProject ? 'project' : 'outside'
        record({ kind: 'change', at, ...authorOf(tree, change.path), store: store.dir, place, ...change, path: absolute(tree, change.path) })
      }
    }
    tree.baseline = taken.tree
    tree.hasUnconfirmed = false
    tree.present = new Set(live)
    for (const id of settled) tree.touched.delete(id)
  }

  const treeOf = async (cwd: string): Promise<Tree | null> => {
    const known = located.get(cwd)
    if (known) return known
    let at
    try {
      at = await locate(host, cwd)
      lost.delete(cwd)
    } catch (error) {
      if (!lost.has(cwd)) await markLost(`讀不到 ${cwd} 的 git：${messageOf(error)}`)
      lost.add(cwd)
      return null
    }
    if (main === undefined) main = at
    if (at === null) return null

    let tree = trees.get(at.root)
    if (!tree) {
      const isProject = main ? at.common === main.common : `${at.root}/`.startsWith(`${projectDir}/`)
      tree = {
        at,
        isProject,
        isWorktree: main ? isProject && at.root !== main.root : false,
        queue: Promise.resolve(),
        writers: new Map(),
        background: new Set(),
        readers: new Map(),
        editing: new Map(),
        touched: new Map(),
        hasUnconfirmed: false,
        present: new Set(live),
      }
      trees.set(at.root, tree)
      const opened = tree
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

  const treesFor = async ({ cwd, command }: CommandCall) => {
    const own = await treeOf(cwd)
    return [...trees.values()].filter(tree => tree === own || mayReach(command, tree.at.root))
  }

  /** What a command's end still has to settle, kept from its start: the trees known then. */
  const running = new Map<string, { trees: Tree[]; isSkipped: boolean }>()

  const beginCommand = async (call: CommandCall) => {
    await meet(call.agent, call.cwd)
    const isSkipped = classify(call.command).isReadOnly
    const reached = await treesFor(call)
    running.set(call.id, { trees: reached, isSkipped })
    if (isSkipped) {
      for (const tree of reached) tree.readers.set(call.id, call.agent)
      return
    }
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

  const endCommand = async (call: CommandCall, result: CommandEnd) => {
    const { labels, test, isDetached } = classify(call.command)
    const { trees: reached, isSkipped } = running.get(call.id) ?? { trees: [], isSkipped: false }
    running.delete(call.id)
    const isUnconfirmed = isSkipped && !result.isReadOnly
    const outcome = test && testOutcome(test, result)
    const isWithheld = !isSkipped && mayCarrySecret(call.command)
    const kept = call.command.length > MAX_COMMAND_CHARS ? `${call.command.slice(0, MAX_COMMAND_CHARS)}\n（後面 ${call.command.length - MAX_COMMAND_CHARS} 個字沒有保存）` : call.command
    record({
      kind: 'action',
      id: call.id,
      agent: call.agent,
      at: call.at,
      end: await host.now(),
      labels: labels.map((label): Label => (label.kind === 'test' && outcome ? { kind: 'test', ...outcome } : label)),
      ...(isWithheld ? { isCommandWithheld: true as const } : { command: kept }),
      ...(call.description !== undefined && { description: call.description }),
      ...(result.hasFailed && { hasFailed: true as const }),
      ...(isUnconfirmed && { isUnconfirmed: true as const }),
    })

    const background: string[] = []
    if (!result.isReadOnly && result.backgroundTask !== undefined) background.push(result.backgroundTask)
    if (!result.isReadOnly && isDetached) background.push(`detached:${call.id}`)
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
          for (const key of background) tree.background.add(key)
        }
      })
    }
  }

  /** A tool whose writes nobody reports (an MCP server's): while it runs, no change has a certain author. */
  const beginOpaque = async (id: string) => {
    const all = [...trees.values()]
    await inTime(all, Promise.all(all.map(tree =>
      enqueue(tree, async () => {
        try {
          await checkpoint(tree)
        } finally {
          tree.background.add(`call:${id}`)
        }
      }),
    )))
  }

  const release = (tree: Tree, keys: string[]) => {
    if (keys.length === 0) return
    void enqueue(tree, async () => {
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

  const endOpaque = (id: string) => {
    for (const tree of trees.values()) release(tree, [`call:${id}`])
  }

  const isTask = (key: string) => !key.startsWith('call:') && !key.startsWith('detached:')

  /** `runningTasks` is every background task the session still has, whichever agent started it. */
  const setBackground = (runningTasks: string[]) => {
    for (const tree of trees.values()) release(tree, [...tree.background].filter(key => isTask(key) && !runningTasks.includes(key)))
  }

  const endBackground = (task: string) => {
    for (const tree of trees.values()) if (tree.background.has(task)) release(tree, [task])
  }

  const startBackground = (task: string) => {
    for (const tree of trees.values()) void enqueue(tree, async () => void tree.background.add(task))
  }

  const edits = new Map<string, { tree: Tree | null; path: string }>()

  const placeOf = async (path: string) => {
    const real = await host.realPath(path)
    if (real !== undefined) return real
    const cut = path.lastIndexOf('/')
    const parent = await host.realPath(path.slice(0, cut) || '/')
    return parent === undefined ? path : `${parent === '/' ? '' : parent}${path.slice(cut)}`
  }

  const beginEdit = async (call: Call, file: string) => {
    await meet(call.agent, call.cwd)
    const path = await placeOf(file)
    const tree = [...trees.values()].filter(one => path.startsWith(`${one.at.root}/`)).sort((a, b) => b.at.root.length - a.at.root.length)[0] ?? null
    const relative = tree ? path.slice(tree.at.root.length + 1) : path
    edits.set(call.id, { tree, path: relative })
    if (!tree) return
    // Waiting for the queue keeps this write out of a snapshot already being taken.
    await inTime([tree], enqueue(tree, async () => {
      tree.editing.set(call.id, relative)
      tree.touched.set(call.id, { path: relative, agent: call.agent, isSettled: false })
    }))
  }

  const reasonToWithhold = (path: string, contents: EditContents): Withheld | undefined => {
    if (isSecret(path)) return 'secret'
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
  const recordEdit = async (call: Call, tree: Tree | null, path: string, contents: EditContents, disk: string | undefined, isDiskSure: boolean) => {
    const treeStore = tree && (await storeOf(tree))
    const entry = treeStore && (await entryOf(host, treeStore, path))
    const isInTree = tree !== null && !entry!.isNested
    const isTracked = isInTree && !entry!.isIgnored
    const store = isInTree ? treeStore! : await looseStore()
    const name = isInTree || !tree ? path : absolute(tree, path)
    const withheld = reasonToWithhold(path, contents)
    const isKept = withheld === undefined
    const base = isTracked ? entry!.side : null
    const mode = base?.mode ?? '100644'

    const found = (isInTree ? disk : undefined) ?? (await hashFile(host, store, name, isKept))
    const written = contents.after === undefined ? undefined : await spellingOf(store, name, contents.after, found)
    const isOverwritten = contents.after !== undefined && !written && !isDiskSure
    const after: NonNullable<Side> = { mode, oid: isOverwritten ? await hashText(host, store, name, contents.after!, isKept) : found }

    let before: Side = null
    if (contents.before === undefined) before = base
    else if (contents.before !== null) {
      const isBase = base !== null && (await spellingOf(store, name, contents.before, base.oid)) !== undefined
      before = isBase ? base : { mode, oid: await hashText(host, store, name, (written ?? SPELLINGS[0]!)(contents.before), isKept) }
    }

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
      const moved = await moveEntry(host, store, path, after)
      if (tree!.baseline !== undefined) tree!.baseline = moved
    }
  }

  const endEdit = async (call: Call, file: string, contents: EditContents | undefined) => {
    const { tree, path } = edits.get(call.id) ?? { tree: null, path: file }
    edits.delete(call.id)
    record({ kind: 'action', id: call.id, agent: call.agent, at: call.at, end: await host.now(), labels: [{ kind: 'edit', path: file }], ...(!contents && { hasFailed: true as const }) })
    if (!contents) {
      if (tree) void enqueue(tree, async () => void [tree.editing.delete(call.id), tree.touched.delete(call.id)])
      return
    }

    // Read before the tool's result goes back: a formatter hook may rewrite the file right after.
    let disk: string | undefined
    const isAlone = tree !== null && tree.background.size === 0 && [...tree.writers.values()].every(agent => agent === call.agent)
    if (tree?.store) {
      const read = hashFile(host, tree.store, path, reasonToWithhold(path, contents) === undefined).then(oid => void (disk = oid)).catch(() => undefined)
      await Promise.race([read, host.sleep(MAX_WAIT_MS)])
    }
    if (tree) {
      void enqueue(tree, async () => {
        try {
          await recordEdit(call, tree, path, contents, disk, isAlone && disk !== undefined)
        } finally {
          tree.editing.delete(call.id)
        }
      })
    } else {
      looseQueue = looseQueue.then(() => recordEdit(call, null, path, contents, undefined, false)).catch(error => markLost(`${path}：${messageOf(error)}`))
    }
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
    for (const tree of trees.values()) {
      const left = [...tree.writers].filter(([, owner]) => owner === agent).map(([id]) => id)
      // A refused call reports no end. With nobody running, none can still be under way.
      if (live.size === 0) left.push(...[...tree.background].filter(key => key.startsWith('call:')))
      for (const [id, owner] of [...tree.readers]) if (owner === agent) tree.readers.delete(id)
      for (const touch of tree.touched.values()) if (touch.agent === agent) touch.isSettled = true
      release(tree, left)
    }
  }

  return {
    start: async (cwd: string) => {
      if (log.entries.length > 0) {
        const alive = new Set((await host.agents()).filter(one => one.isRunning).map(one => one.id))
        const status = new Map(log.entries.flatMap(entry => (entry.kind === 'agent' && entry.status ? [[entry.id, entry.status] as const] : [])))
        for (const [id, last] of status) if (last === 'running' && !alive.has(id)) record({ kind: 'agent', at: await host.now(), id, status: 'ended' })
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
      return { isGit: tree !== null }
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
    hasBackground: () => [...trees.values()].some(tree => tree.background.size > 0),
    settled: async () => {
      await Promise.all([looseQueue, ...[...trees.values()].map(tree => tree.queue)])
      await log.settled()
    },
  }
}

export type Recorder = ReturnType<typeof createRecorder>
