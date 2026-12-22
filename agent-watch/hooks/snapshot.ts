import type { Host, RunInit } from './host'
import type { ChangeEntry, Side, Withheld } from './model'
import { isSecret } from './classify'

export const MAX_BYTES = 1_048_576
const PROCESS_TIMEOUT_MS = 120_000
/** The one git call an agent's tool waits for with no other limit. */
const LOCATE_TIMEOUT_MS = 5_000
const PATHS_PER_CALL = 500
/** Each pass stages what one 4 MiB list of paths names. */
const MAX_PASSES = 20

/** A bare git repository of this plugin's own. The project's index, refs and objects are only read. */
export type Store = {
  dir: string
  /** '/' for the store that keeps edits made outside any work tree. */
  root: string
  /** The project's shared git folder: equal for all worktrees of one repository. */
  common: string | null
  zeroOid: string
  env: Record<string, string>
  /** Why a path's present content was not kept; it outlives a snapshot that failed halfway. */
  held: Map<string, Withheld>
}

export type FoundChange = Pick<ChangeEntry, 'path' | 'before' | 'after' | 'added' | 'removed' | 'withheld'>

const UNSET = 'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX'

/** The named steps below are what a test's stand-in for git has to answer. */
export const SCRIPTS = {
  /** `* -filter`: a clean filter (LFS) would write contents into this store, secret and large ones included. */
  open: `${UNSET}
set -e
umask 077
store=$1 root=$2 common=$3 index=$4 exclude=$5 attributes=$6 format=$7
[ -d "$store/objects" ] || git init -q --bare --template= --object-format="$format" "$store"
mkdir -p "$store/info" "$store/objects/info"
printf '' | git --git-dir="$store" hash-object -w --stdin >/dev/null
git --git-dir="$store" config core.hooksPath /dev/null
git --git-dir="$store" config core.fsmonitor false
git --git-dir="$store" config core.untrackedCache false
[ -n "$common" ] || exit 0
printf '%s\\n' "$common/objects" > "$store/objects/info/alternates"
{ [ ! -f "$exclude" ] || cat "$exclude"; } > "$store/info/exclude"
{ [ ! -f "$attributes" ] || cat "$attributes"; printf '\\n* -filter\\n'; } > "$store/info/attributes"
for key in core.autocrlf core.eol core.excludesFile core.fileMode core.ignoreCase core.precomposeUnicode core.symlinks; do
  if value=$(git -C "$root" config --get "$key"); then git --git-dir="$store" config "$key" "$value"; fi
done
[ -f "$store/index" ] || [ ! -f "$index" ] || cp "$index" "$store/index"`,

  /** Changed, deleted and new paths, NUL-separated; a nested repository ends in `/`. */
  scan: `set -e
git diff-files --name-only --ignore-submodules=dirty -z
git ls-files -o --exclude-standard -z`,

  /** For paths on stdin: f regular file, h symbolic link, x executable, e empty, l over the size limit, unmarked (./) text. */
  sort: `xargs -0 sh -c '
find "$@" -prune -type f -exec printf "f%s\\0" {} +
find "$@" -prune -type l -exec printf "h%s\\0" {} +
find "$@" -prune -type f -perm -100 -exec printf "x%s\\0" {} +
find "$@" -prune -type f -size +${MAX_BYTES}c -exec printf "l%s\\0" {} +
find "$@" -prune -type f -size 0c -exec printf "e%s\\0" {} +
find "$@" -prune -type f ! -size +${MAX_BYTES}c -exec grep -Il --null -e "" {} +
' sh 2>/dev/null
printf 'done\\0'`,

  /** Entries by hash alone; the refresh stores their file times so an unchanged one is not hashed again. */
  hold: `set -e
git update-index -z --index-info
git update-index -q --refresh >/dev/null || :`,

  stage: `set -e
git update-index --add --remove --replace -z --stdin
tree=$(git write-tree --missing-ok)
printf '%s\\0' "$tree"
[ -z "$1" ] || git diff-tree -r -z --no-renames "$1" "$tree"`,

  move: `set -e
git update-index -z --index-info
git write-tree --missing-ok`,

  entry: `set -e
git ls-files -s -z -- "$1"
code=0
printf '%s\\0' "$1" | GIT_LITERAL_PATHSPECS=0 git check-ignore -z --stdin >/dev/null || code=$?
printf 'ignored=%s\\0' "$code"`,
} as const

const run = async (host: Host, argv: string[], init: RunInit) => {
  const result = await host.run(argv, { timeoutMs: PROCESS_TIMEOUT_MS, ...init })
  if (result.exitCode !== 0) throw new Error(`${argv[0] === 'sh' ? argv[3] : argv.slice(0, 2).join(' ')}: ${result.stderr.trim().slice(0, 300)}`)
  return result
}

const script = (host: Host, name: keyof typeof SCRIPTS, args: string[], init: RunInit) =>
  run(host, ['sh', '-c', SCRIPTS[name], name, ...args], init)

const inStore = (store: Store, stdin?: string): RunInit => ({ cwd: store.root, env: store.env, ...(stdin !== undefined && { stdin }) })

const splitNul = (text: string) => text.split('\0').slice(0, -1)

const envOf = (dir: string, root: string): Record<string, string> => ({
  GIT_DIR: dir,
  GIT_WORK_TREE: root,
  GIT_INDEX_FILE: `${dir}/index`,
  GIT_OBJECT_DIRECTORY: `${dir}/objects`,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: '',
  GIT_LITERAL_PATHSPECS: '1',
  LC_ALL: 'C',
})

const storeName = async (root: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(root))
  return [...new Uint8Array(digest).slice(0, 8)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export type Location = { root: string; common: string; index: string; exclude: string; attributes: string; format: string }

/** The work tree that holds `cwd`; null where there is none. */
export const locate = async (host: Host, cwd: string): Promise<Location | null> => {
  const paths = ['--show-toplevel', '--git-common-dir', '--git-path', 'index', '--git-path', 'info/exclude', '--git-path', 'info/attributes']
  const found = await host.run(['git', 'rev-parse', '--path-format=absolute', ...paths, '--show-object-format'], { cwd, env: { LC_ALL: 'C' }, timeoutMs: LOCATE_TIMEOUT_MS })
  if (found.exitCode !== 0) {
    if (/not a git repository|must be run in a work tree/.test(found.stderr)) return null
    throw new Error(`git rev-parse: ${found.stderr.trim().slice(0, 300)}`)
  }
  const [root = '', common = '', index = '', exclude = '', attributes = '', format = ''] = found.stdout.split('\n')
  return { root, common, index, exclude, attributes, format }
}

export const openStore = async (host: Host, folder: string, at: Location | null): Promise<Store> => {
  const root = at?.root ?? '/'
  const dir = `${folder}/stores/${await storeName(root)}`
  await script(host, 'open', [dir, root, at?.common ?? '', at?.index ?? '', at?.exclude ?? '', at?.attributes ?? '', at?.format ?? 'sha1'], { cwd: root })
  return { dir, root, common: at?.common ?? null, zeroOid: '0'.repeat(at?.format === 'sha256' ? 64 : 40), env: envOf(dir, root), held: new Map() }
}

const emptyBlob = (like: string) =>
  like.length === 64 ? '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813' : 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'

const blobPair = (before: Side, after: Side): [string, string] => {
  const like = (before ?? after)!.oid
  return [before?.oid ?? emptyBlob(like), after?.oid ?? emptyBlob(like)]
}

const PLAIN_DIFF = ['git', 'diff', '--no-ext-diff', '--no-textconv', '--no-color']

/** Which contents git can no longer read, or that exceed the limit though the project itself stores them. */
const unreadable = async (host: Host, init: RunInit, oids: string[]) => {
  const found = new Map<string, Withheld>()
  if (oids.length === 0) return found
  const { stdout } = await run(host, ['git', 'cat-file', '--batch-check'], { ...init, stdin: `${oids.join('\n')}\n` })
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const [oid = '', type = '', size = '0'] = line.split(' ')
    if (type !== 'blob') found.set(oid, 'missing')
    else if (Number(size) > MAX_BYTES) found.set(oid, 'large')
  }
  return found
}

/** Line counts, or why there are none. */
export const count = async (host: Host, store: Pick<Store, 'dir'>, path: string, before: Side, after: Side): Promise<Pick<FoundChange, 'added' | 'removed' | 'withheld'>> => {
  if (isSecret(path)) return { added: 0, removed: 0, withheld: 'secret' }
  if (before?.oid === after?.oid) return { added: 0, removed: 0 }
  const pair = blobPair(before, after)
  const inDir = { cwd: store.dir, env: envOf(store.dir, store.dir) }
  const lost = await unreadable(host, inDir, pair)
  const withheld = pair.map(oid => lost.get(oid)).find(reason => reason !== undefined)
  if (withheld) return { added: 0, removed: 0, withheld }
  const { stdout } = await run(host, [...PLAIN_DIFF, '--numstat', ...pair], inDir)
  return stdout === '' ? { added: 0, removed: 0 } : parseCounts(stdout)
}

const parseCounts = (row: string): Pick<FoundChange, 'added' | 'removed' | 'withheld'> => {
  const [added = '', removed = ''] = row.split('\t')
  return added === '-' ? { added: 0, removed: 0, withheld: 'binary' } : { added: Number(added), removed: Number(removed) }
}

/** The hunks between two contents, '' when they are equal. Runs in the store: the work tree may be gone. */
export const diffText = async (host: Host, dir: string, before: Side, after: Side): Promise<string> => {
  if (before?.oid === after?.oid) return ''
  const { stdout, isStdoutTruncated } = await run(host, [...PLAIN_DIFF, ...blobPair(before, after)], { cwd: dir, env: envOf(dir, dir) })
  if (isStdoutTruncated) throw new Error('git diff: over 4 MiB')
  const start = stdout.startsWith('@@') ? 0 : stdout.indexOf('\n@@') + 1
  return start === 0 && !stdout.startsWith('@@') ? '' : stdout.slice(start)
}

const quotePath = (path: string) => (/["\\\n]/.test(path) ? `"${path.replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n')}"` : path)

/** Puts these paths in the private index by hash alone, or takes them out, so no content of theirs reaches the disk. */
const hold = async (host: Host, store: Store, held: string[], gone: string[], isExecutable: (path: string) => boolean) => {
  const { stdout } = held.length === 0 ? { stdout: '' } : await run(host, ['git', 'hash-object', '--stdin-paths'], inStore(store, held.map(path => `${quotePath(path)}\n`).join('')))
  const oids = stdout.trim().split('\n')
  const rows = [
    ...held.map((path, n) => `${isExecutable(path) ? '100755' : '100644'} ${oids[n]}\t${path}\0`),
    ...gone.map(path => `0 ${store.zeroOid}\t${path}\0`),
  ]
  await script(host, 'hold', [], inStore(store, rows.join('')))
}

/** Brings the private index to the work tree and answers its tree with what differs from `base`. */
export const snapshot = async (host: Host, store: Store, base: string | undefined, isBusy: (path: string) => boolean): Promise<{ tree: string; changes: FoundChange[] }> => {
  let staged = ''
  for (let pass = 0; ; pass += 1) {
    if (pass === MAX_PASSES) throw new Error('scan: too many changed files')
    const scan = await script(host, 'scan', [], inStore(store))
    const paths = [...new Set(splitNul(scan.stdout))].filter(path => !path.endsWith('/') && !isBusy(path))
    const marks = new Set<string>()
    if (paths.length > 0) {
      const sorted = splitNul((await script(host, 'sort', [], inStore(store, paths.map(path => `./${path}\0`).join('')))).stdout)
      if (sorted.pop() !== 'done') throw new Error('sort: incomplete')
      for (const mark of sorted) marks.add(mark)
    }
    const reasonFor = (path: string): Withheld | undefined => {
      const isMarked = (mark: string) => marks.has(`${mark}./${path}`)
      if (isSecret(path)) return 'secret'
      if (!isMarked('f') || isMarked('e') || isMarked('')) return undefined
      return isMarked('l') ? 'large' : 'binary'
    }
    const held: string[] = []
    const gone: string[] = []
    const plain: string[] = []
    for (const path of paths) {
      const reason = reasonFor(path)
      if (reason) store.held.set(path, reason)
      else store.held.delete(path)
      if (reason && marks.has(`f./${path}`)) held.push(path)
      else if (reason === 'secret' && !marks.has(`h./${path}`)) gone.push(path)
      else plain.push(`${path}\0`)
    }
    if (held.length + gone.length > 0) await hold(host, store, held, gone, path => marks.has(`x./${path}`))
    if (paths.length > 0 || base === undefined || staged !== '') {
      const result = await script(host, 'stage', [base ?? ''], inStore(store, plain.join('')))
      if (result.isStdoutTruncated) throw new Error('git diff-tree: over 4 MiB')
      staged = result.stdout
    }
    if (!scan.isStdoutTruncated) break
  }

  const [tree = base!, ...raw] = splitNul(staged)
  const changes: FoundChange[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [oldMode = '', newMode = '', oldOid = '', newOid = ''] = raw[i]!.slice(1).split(' ')
    const path = raw[i + 1]!
    const side = (mode: string, oid: string): Side => (mode === '000000' ? null : { mode, oid })
    const withheld = isSecret(path) ? 'secret' : store.held.get(path)
    changes.push({ path, before: side(oldMode, oldOid), after: side(newMode, newOid), added: 0, removed: 0, ...(withheld && { withheld }) })
  }
  await addCounts(host, store, base, tree, changes)
  return { tree, changes }
}

const addCounts = async (host: Host, store: Store, base: string | undefined, tree: string, changes: FoundChange[]) => {
  const open = changes.filter(change => !change.withheld)
  if (base === undefined || open.length === 0) return
  const lost = await unreadable(host, inStore(store), open.flatMap(({ before, after }) => [before?.oid, after?.oid].filter(oid => oid !== undefined)))
  const byPath = new Map<string, FoundChange>()
  for (const change of open) {
    const reason = lost.get(change.before?.oid ?? '') ?? lost.get(change.after?.oid ?? '')
    if (reason) change.withheld = reason
    else byPath.set(change.path, change)
  }
  const paths = [...byPath.keys()]
  for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
    const part = paths.slice(i, i + PATHS_PER_CALL)
    const { stdout } = await run(host, ['git', 'diff-tree', '-r', '-z', '--no-renames', '--numstat', base, tree, '--', ...part], inStore(store))
    for (const row of splitNul(stdout)) Object.assign(byPath.get(row.split('\t').slice(2).join('\t')) ?? {}, parseCounts(row))
  }
}

/** What the baseline holds for a path, and where the path belongs. */
export const entryOf = async (host: Host, store: Store, path: string): Promise<{ side: Side; isIgnored: boolean; isNested: boolean }> => {
  const rows = splitNul((await script(host, 'entry', [path], inStore(store))).stdout)
  const code = rows.pop()
  const [mode = '', oid = ''] = rows[0]?.split(' ') ?? []
  return { side: rows[0] ? { mode, oid } : null, isIgnored: code === 'ignored=0', isNested: code === 'ignored=128' }
}

export const hashText = async (host: Host, store: Store, path: string, text: string, isKept: boolean) => {
  const { stdout } = await run(host, ['git', 'hash-object', ...(isKept ? ['-w'] : []), '--stdin', ...(store.common === null ? [] : [`--path=${path}`])], inStore(store, text))
  return stdout.trim()
}

export const hashFile = async (host: Host, store: Store, path: string, isKept: boolean) => {
  const { stdout } = await run(host, ['git', 'hash-object', ...(isKept ? ['-w'] : []), ...(store.common === null ? ['--no-filters'] : []), '--', path], inStore(store))
  return stdout.trim()
}

/** Moves the baseline for one path and answers the new tree. */
export const moveEntry = async (host: Host, store: Store, path: string, side: NonNullable<Side>) =>
  (await script(host, 'move', [], inStore(store, `${side.mode} ${side.oid}\t${path}\0`))).stdout.trim()
