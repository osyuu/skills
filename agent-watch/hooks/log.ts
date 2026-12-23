import type { Entry } from './model'
import type { Host } from './host'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const SESSION = /^[\w-]+$/

export type Log = {
  entries: readonly Entry[]
  /** Lines the file held that no longer parse. */
  brokenLines: number
  append: (entry: Entry) => void
  /** Resolves once everything appended so far was tried. */
  settled: () => Promise<void>
  /** A later log took over this folder: a reload leaves the old module to finish the calls it had begun. */
  isReplaced: () => Promise<boolean>
}

/** Entries show at once from memory; what the disk refused is tried again with the next entry. */
export const openLog = async (host: Host, folder: string, onChange: (error?: unknown) => void): Promise<Log> => {
  const file = `${folder}/log.jsonl`
  const text = (await host.exists(file)) ? await host.read(file) : ''
  const entries: Entry[] = []
  let brokenLines = 0
  for (const line of text.split('\n')) {
    if (line === '') continue
    try {
      entries.push(JSON.parse(line) as Entry)
    } catch {
      brokenLines += 1
    }
  }

  // Two recorders on one store would each miss what the other staged, so only the last to open goes on.
  const holder = `${folder}/holder`
  const token = crypto.randomUUID()
  const taken = await host.run(['tee', holder], { stdin: token })
  if (taken.exitCode !== 0) throw new Error(taken.stderr)
  const isReplaced = async () => (await host.read(holder).catch(() => token)) !== token

  let waiting = text !== '' && !text.endsWith('\n') ? '\n' : ''
  let writing = Promise.resolve()
  const flush = async () => {
    const batch = waiting
    if (batch === '') return
    waiting = ''
    if (await isReplaced()) return
    try {
      const { exitCode, stderr } = await host.run(['tee', '-a', file], { stdin: batch })
      if (exitCode !== 0) throw new Error(stderr)
      onChange()
    } catch (error) {
      waiting = batch + waiting
      onChange(error)
    }
  }

  return {
    entries,
    brokenLines,
    append: entry => {
      entries.push(entry)
      waiting += `${JSON.stringify(entry)}\n`
      writing = writing.then(flush)
      onChange()
    },
    settled: () => writing,
    isReplaced,
  }
}

/** Deletes only folders named like a session, directly inside `sessions`, whose log is a week old. */
export const expire = async (host: Host, sessions: string, current: string) => {
  if (!(await host.exists(sessions))) return
  const now = await host.now()
  for (const { name, isDir } of await host.list(sessions)) {
    if (!isDir || name === current || !SESSION.test(name)) continue
    const log = `${sessions}/${name}/log.jsonl`
    const age = now - (await host.modifiedAt((await host.exists(log)) ? log : `${sessions}/${name}`))
    if (age > WEEK_MS) await host.run(['rm', '-rf', '--', `${sessions}/${name}`])
  }
}
