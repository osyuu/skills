import type { Host, RunInit } from './host'
import type { ChangeEntry, Side, Withheld } from './model'
import { isSecret } from './classify'

export const MAX_BYTES = 1_048_576
const PROCESS_TIMEOUT_MS = 120_000
/** The one git call an agent's tool waits for with no other limit. */
const LOCATE_TIMEOUT_MS = 5_000
/** An agent's tool waits for these too, and does without the answer. */
const LOOK_TIMEOUT_MS = 1_000
const PATHS_PER_CALL = 500
/** What the globs of one command may match before the look at its paths gives up. */
const MAX_MATCHES = 5_000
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
  /** Paths whose content is secret, by a filter, by a link of such a name, or by their own name as far as git knows them. */
  secrets: Set<string>
  /** Named after the moment the last good snapshot began; absent before the first. */
  lastScan?: 'scan-a' | 'scan-b'
  /** An ignore file was edited since that snapshot, so files that were there all along may look new. */
  hasNewIgnore: boolean
  /** The tree whose folders `note` last wrote down. */
  notedTree?: string
  /** A snapshot failed after it began to stage: the private index holds changes nobody was told of, and a scan finds nothing. */
  isIndexAhead: boolean
}

export type FoundChange = Pick<ChangeEntry, 'path' | 'before' | 'after' | 'added' | 'removed' | 'withheld'>
/** `isUnsure`: an ignore rule went, and nothing tells whether the file was there all along. */
type SeenChange = FoundChange & { isUnsure?: true }

const UNSET = 'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX'

/** The named steps below are what a test's stand-in for git has to answer. */
export const SCRIPTS = {
  /**
   * `* -filter`: a clean filter (LFS) would write contents into this store, secret and large ones included.
   * The copied index loses the flags that tell git to overlook a file's changes.
   * Answers the tracked paths under a filter; LFS is left out, or the first snapshot would read every large file.
   */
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
[ -f "$store/index" ] || [ ! -f "$index" ] || cp "$index" "$store/index"
export GIT_DIR="$store" GIT_WORK_TREE="$root" GIT_INDEX_FILE="$store/index"
if git ls-files -v | LC_ALL=C grep -q '^[a-zS]'; then
  git ls-files -z | git update-index -z --no-skip-worktree --stdin
  git ls-files -z | git update-index -z --no-assume-unchanged --stdin
fi
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
git ls-files -z -- ':(exclude,attr:!filter)' ':(exclude,attr:-filter)' ':(exclude,attr:filter=lfs)' | git check-attr -z --stdin filter`,

  /** The engine: a task it started ends with it. */
  owner: `echo "$PPID"`,

  /** This shell and the engine, then every process: id, group, user, state, start. */
  processes: `echo "$$ $PPID"
LC_ALL=C TZ=UTC0 ps -axo pid=,pgid=,uid=,stat=,lstart=`,

  /**
   * What each of these processes runs: id, program, arguments; the id alone where no command of the engine (none given: this one) left it.
   * One at a terminal is of a shell the user closed, and what another engine's command started names that engine in its environment, of
   * which nothing else is read. macOS shows none for its own programs, such as `sh`.
   */
  others: `engine=\${1:-$PPID}
shift
for pid in "$@"; do
  case $(ps -o tty= -p "$pid") in *[a-z]*) echo "$pid"; continue ;; esac
  if [ -r "/proc/$pid/environ" ]; then tr '\\0' '\\n' < "/proc/$pid/environ"; else ps eww -o command= -p "$pid" | tr ' ' '\\n'; fi 2>/dev/null |
    sed -n 's/^CLAUDE_PID=\\([0-9][0-9]*\\)$/\\1/p' | grep -qvx "$engine" && { echo "$pid"; continue; }
  printf '%s\\t%s\\t%s\\n' "$pid" "$(ps -o comm= -p "$pid")" "$(ps -ww -o args= -p "$pid" | tr '\\n\\t' '  ')"
done`,

  /** The home folder and the one for temporary files, then git's list of the project's work trees. */
  around: `printf '%s\\n%s\\n' "$HOME" "\${TMPDIR:-/tmp}"
git worktree list --porcelain 2>/dev/null || :`,

  /**
   * For each path on stdin the nearest folder at or above it that holds a repository, '' where none does.
   * Many paths may lie in one folder that does not exist, so the last such one is remembered with its answer: sorted paths make the most of it.
   * A path with a glob is every folder it or the path above it matches: with IFS empty, an unquoted variable is matched to files and nothing else.
   */
  repositories: `IFS=
left=${MAX_MATCHES}
missing=/
nearest() {
  case $1 in "$missing"/*) printf '%s\\0' "$folder"; return ;; esac
  folder=\${1%/}
  until [ -z "$folder" ] || [ -e "$folder/.git" ]; do
    [ -e "$folder" ] || missing=$folder
    folder=\${folder%/*}
  done
  printf '%s\\0' "$folder"
}
while read -r path; do
  nearest "$path"
  case $path in *[*?[]*) ;; *) continue ;; esac
  for match in $path/ \${path%/*}/; do
    [ $((left -= 1)) -gt 0 ] || exit 1
    nearest "$match"
  done
done`,

  /** The filters a repository's attribute files name, one a line, and `done` where all of them were read: a pipe hides what failed in it. */
  filters: `set -e
own=$(git rev-parse --git-path info/attributes)
{ git ls-files -co -z -- .gitattributes '*/.gitattributes' && printf '%s\\0//done\\0' "$own"; } | xargs -0 sh -c '
lines=$(grep -hsv "^#" "$@")
[ $? -le 2 ] || exit 1
printf "%s\\n" "$lines" | grep -o "filter=[^[:space:]]*"
[ $? -le 1 ] || exit 1
for last; do :; done
[ "$last" != //done ] || echo done' sh`,

  /** Takes paths out of the private index: the next snapshot reads them from the work tree. */
  forget: `git update-index --force-remove -z --stdin`,

  /**
   * Changed, deleted and new paths, NUL-separated; a nested repository ends in `/`.
   * Beside them, at no cost in time, it notes which folder stood at each path that is ignored whole, as `note` does.
   */
  scan: `set -e
if [ -n "$1" ]; then
  touch "$GIT_DIR/$1"
  { git ls-files -o -i --exclude-standard --directory -z | tr '\\0' '\\n' | sed -n 's|^\\(.*/\\)$|./\\1|p' | tr '\\n' '\\0' |
    xargs -0 sh -c 'mark=$1; shift; [ $# -eq 0 ] || find "$@" -prune -type d ! -cnewer "$mark" -exec ls -di {} +' sh "$GIT_DIR/$1" |
    sed 's/^ *//' | sort > "$GIT_DIR/ignored-$1"; } >/dev/null 2>&1 &
fi
git diff-files --name-only --ignore-submodules=dirty -z
git ls-files -o --exclude-standard -z
wait`,

  /** Which paths on stdin were written, moved or created since the given scan began. */
  touched: `mark="$GIT_DIR/$1"
xargs -0 sh -c 'mark=$1; shift; find "$@" -prune -cnewer "$mark" -exec printf "%s\\0" {} +' sh "$mark"`,

  /**
   * Which folder stood at each path of a tree: moved ones keep their inode. One touched since the given scan began is left out,
   * as another may have taken its place after the scan. A name with a line break never matches, and so counts as moved.
   */
  note: `git ls-tree -r -d -z --name-only "$2" | tr '\\0' '\\n' | sed 's|^|./|' | tr '\\n' '\\0' |
  xargs -0 sh -c 'mark=$1; shift; find "$@" -prune -type d ! -cnewer "$mark" -exec ls -di {} +' sh "$GIT_DIR/$1" 2>/dev/null |
  sed 's/^ *//' | sort > "$GIT_DIR/folders"`,

  /** Which folders on stdin are the ones noted by then, each after its inode; one that was ignored whole ends in `/`. */
  same: `touch "$GIT_DIR/folders" "$GIT_DIR/ignored-$1"
sort -u "$GIT_DIR/folders" "$GIT_DIR/ignored-$1" > "$GIT_DIR/noted"
xargs -0 ls -di 2>/dev/null | sed 's/^ *//' | sort | comm -12 - "$GIT_DIR/noted"`,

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

  /** A path inside a nested repository answers as git does for one inside a submodule. */
  entry: `set -e
folder=$1
while [ "$folder" != "\${folder%/*}" ]; do
  folder=\${folder%/*}
  if [ -e "$folder/.git" ]; then printf 'ignored=128\\0'; exit 0; fi
done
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

const NO_WORK_TREE = /not a git repository|must be run in a work tree/

/** The work tree that holds `cwd`; null where there is none. */
export const locate = async (host: Host, cwd: string): Promise<Location | null> => {
  const paths = ['--show-toplevel', '--git-common-dir', '--git-path', 'index', '--git-path', 'info/exclude', '--git-path', 'info/attributes']
  const found = await host.run(['git', 'rev-parse', '--path-format=absolute', ...paths, '--show-object-format'], { cwd, env: { LC_ALL: 'C' }, timeoutMs: LOCATE_TIMEOUT_MS })
  if (found.exitCode !== 0) {
    if (NO_WORK_TREE.test(found.stderr)) return null
    throw new Error(`git rev-parse: ${found.stderr.trim().slice(0, 300)}`)
  }
  const [root = '', common = '', index = '', exclude = '', attributes = '', format = ''] = found.stdout.split('\n')
  return { root, common, index, exclude, attributes, format }
}

const TIDYING_FILTER = /notebook|ipynb|^nb|strip|format|indent/i
/** Only a filter known to tidy text, or LFS, is no encryption. */
const mayEncrypt = (filter: string) => !['unspecified', 'unset', 'lfs'].includes(filter) && !TIDYING_FILTER.test(filter)

/** Whether the repository around `folder`, which may be one no store was opened for, keeps any of these paths of its encrypted. */
export const isEncrypted = async (host: Host, folder: string, paths: string[]) => {
  const found = await host.run(['git', 'check-attr', '-z', '--stdin', 'filter'], { cwd: folder, env: { LC_ALL: 'C' }, stdin: paths.map(path => `${path}\0`).join(''), timeoutMs: LOCATE_TIMEOUT_MS })
  return found.exitCode === 0 ? splitNul(found.stdout).some((value, n) => n % 3 === 2 && mayEncrypt(value)) : !NO_WORK_TREE.test(found.stderr)
}

/** Which engine process this is. */
export const ownerOf = async (host: Host) => (await script(host, 'owner', [], {})).stdout.trim()

/** Processes whose group leader is gone, by group. `start`: that of the oldest, in seconds. */
export type Orphans = Map<number, { start: number; pids: number[] }>

/** A command's shell leads a group, so what it left behind is in one of these. The engine's own group never is. */
export const orphanGroups = async (host: Host): Promise<Orphans> => {
  const { stdout } = await script(host, 'processes', [], { timeoutMs: LOOK_TIMEOUT_MS })
  const [head = '', ...rows] = stdout.trim().split('\n')
  const listed = rows.map(row => {
    const [pid, group, user, state = '', ...start] = row.trim().split(/\s+/)
    return { pid: Number(pid), group: Number(group), user, isAlive: !state.startsWith('Z'), start: Date.parse(`${start.join(' ')} UTC`) / 1000 }
  })
  const [shell, engine] = head.split(' ').map(pid => listed.find(one => one.pid === Number(pid)))
  if (!shell || !engine || Number.isNaN(engine.start)) throw new Error('ps: not understood')

  const alive = listed.filter(one => one.isAlive)
  const pids = new Set(alive.map(one => one.pid))
  const groups: Orphans = new Map()
  for (const { pid, group, user, start } of alive) {
    // The shell may have become `ps` itself, which runs as root on macOS.
    if (user !== engine.user || pids.has(group) || group === shell.group || group === engine.group) continue
    const { start: oldest, pids: found } = groups.get(group) ?? { start, pids: [] }
    groups.set(group, { start: Math.min(start, oldest), pids: [...found, pid] })
  }
  return groups
}

/**
 * Build and helper servers that write only when a client asks, each as the program, or the assembly or class that `dotnet` or `java` runs,
 * and the arguments that tell the server from its client.
 */
const HELPERS = new RegExp(`^(${[
  'VBCSCompiler',
  'MSBuild .*[/-]nodemode:.*',
  'org\\.gradle\\.launcher\\.daemon\\.bootstrap\\.GradleDaemon',
  'org\\.jetbrains\\.kotlin\\.daemon\\.KotlinCompileDaemon',
  'adb .*\\bfork-server',
  'sccache$',
  'watchman',
  'git[ -](credential-cache|fsmonitor)--daemon',
].join('|')})( |$)`)

/** Paths may hold spaces, which `ps` does not mark: it is the program's own name in front that tells where its path ends. */
const isHelper = (program: string, line: string) => {
  const path = `${line} `.startsWith(`${program} `) ? program : line.split(' ', 1)[0]!
  const [name, args] = [path.split('/').at(-1)!, line.slice(path.length)]
  const [, assembly, rest] = (name === 'dotnet' && /^(.*?)\.dll(?= |$)(.*)$/.exec(args)) || []
  if (assembly !== undefined) return HELPERS.test(`${assembly.split(/[/ ]/).at(-1)}${rest}`)
  return HELPERS.test(name === 'java' ? args.replace(/^(?: -(?:cp|classpath|-class-path|-add-\w+) \S+| -\S+)* /, '') : `${name}${args}`)
}

/** Which of these processes no command of `engine` left, and which only serve a client. */
export const processesApart = async (host: Host, engine: string | undefined, pids: number[]) => {
  const { stdout } = await script(host, 'others', [engine ?? '', ...pids.map(String)], { timeoutMs: LOOK_TIMEOUT_MS })
  const rows = stdout.split('\n').slice(0, -1).map(row => row.split('\t'))
  const pidsOf = (found: string[][]) => new Set(found.map(([pid]) => Number(pid)))
  return { others: pidsOf(rows.filter(row => row.length === 1)), helpers: pidsOf(rows.filter(([, program, line]) => line !== undefined && isHelper(program!, line))) }
}

/** The folder of the repository around each path, '' for none. */
export const repositoriesOf = async (host: Host, paths: string[]) => {
  const found = splitNul((await script(host, 'repositories', [], { stdin: paths.map(path => `${path}\n`).join(''), timeoutMs: LOOK_TIMEOUT_MS })).stdout)
  if (found.length < paths.length) throw new Error('repositories: incomplete')
  return found
}

/** Whether a repository no store was opened for keeps any file encrypted. */
export const mayHoldEncrypted = async (host: Host, root: string) => {
  const lines = (await script(host, 'filters', [], { cwd: root, timeoutMs: LOOK_TIMEOUT_MS })).stdout.trim().split('\n')
  if (lines.pop() !== 'done') throw new Error('filters: incomplete')
  return lines.some(line => mayEncrypt(line.slice('filter='.length)))
}

/** Folders the shell knows by name, and every work tree git knows of a project and still finds. */
export type Around = { home: string; temporary: string; roots: string[] }

export const lookAround = async (host: Host, root: string): Promise<Around> => {
  const [home = '', temporary = '', ...rest] = (await script(host, 'around', [], { cwd: root, env: { LC_ALL: 'C' }, timeoutMs: LOOK_TIMEOUT_MS })).stdout.split('\n')
  const listed = rest.join('\n').trim().split('\n\n').filter(entry => entry !== '' && !/^(prunable|bare)\b/m.test(entry))
  return { home, temporary, roots: listed.map(entry => entry.split('\n')[0]!.slice('worktree '.length)) }
}

export const openStore = async (host: Host, folder: string, at: Location | null): Promise<Store> => {
  const root = at?.root ?? '/'
  const dir = `${folder}/stores/${await storeName(root)}`
  const opened = await script(host, 'open', [dir, root, at?.common ?? '', at?.index ?? '', at?.exclude ?? '', at?.attributes ?? '', at?.format ?? 'sha1'], { cwd: root })
  const store: Store = { dir, root, common: at?.common ?? null, zeroOid: '0'.repeat(at?.format === 'sha256' ? 64 : 40), env: envOf(dir, root), held: new Map(), secrets: new Set(), hasNewIgnore: false, isIndexAhead: false }

  // The project stores these as their filter wrote them, which is not what the work tree holds.
  const filtered: string[] = []
  const rows = splitNul(opened.stdout)
  for (let i = 0; i + 2 < rows.length; i += 3) {
    filtered.push(rows[i]!)
    // The first snapshot stores what the work tree holds of these.
    if (mayEncrypt(rows[i + 2]!)) store.secrets.add(rows[i]!)
  }
  if (at) for (const path of splitNul((await run(host, ['git', 'ls-files', '-z'], inStore(store))).stdout)) if (isSecret(path)) store.secrets.add(path)
  if (filtered.length > 0) await script(host, 'forget', [], inStore(store, filtered.map(path => `${path}\0`).join('')))
  return store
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
export const snapshot = async (host: Host, store: Store, base: string | undefined, isBusy: (path: string) => boolean): Promise<{ tree: string; changes: SeenChange[] }> => {
  const isHidden = (path: string) => isSecret(path) || store.secrets.has(path)
  const mark = store.lastScan === 'scan-a' ? 'scan-b' : 'scan-a'
  let staged = ''
  for (let pass = 0; ; pass += 1) {
    if (pass === MAX_PASSES) throw new Error('scan: too many changed files')
    const scan = await script(host, 'scan', [pass === 0 ? mark : ''], inStore(store))
    const paths = [...new Set(splitNul(scan.stdout))].filter(path => !path.endsWith('/') && !isBusy(path))
    const marks = new Set<string>()
    if (paths.length > 0) {
      const sorted = splitNul((await script(host, 'sort', [], inStore(store, paths.map(path => `./${path}\0`).join('')))).stdout)
      if (sorted.pop() !== 'done') throw new Error('sort: incomplete')
      for (const mark of sorted) marks.add(mark)
    }
    const reasonFor = (path: string): Withheld | undefined => {
      const isMarked = (mark: string) => marks.has(`${mark}./${path}`)
      if (isHidden(path)) return 'secret'
      if (!isMarked('f') || isMarked('e') || isMarked('')) return undefined
      return isMarked('l') ? 'large' : 'binary'
    }
    const held: string[] = []
    const gone: string[] = []
    const plain: string[] = []
    for (const path of paths) {
      const reason = reasonFor(path)
      if (reason === 'secret') store.secrets.add(path)
      if (reason) store.held.set(path, reason)
      else store.held.delete(path)
      if (reason && marks.has(`f./${path}`)) held.push(path)
      else if (reason === 'secret' && !marks.has(`h./${path}`)) gone.push(path)
      else plain.push(`${path}\0`)
    }
    const isStaging = paths.length > 0 || base === undefined || staged !== '' || store.isIndexAhead
    store.isIndexAhead = isStaging
    if (held.length + gone.length > 0) await hold(host, store, held, gone, path => marks.has(`x./${path}`))
    if (isStaging) {
      const result = await script(host, 'stage', [base ?? ''], inStore(store, plain.join('')))
      if (result.isStdoutTruncated) throw new Error('git diff-tree: over 4 MiB')
      staged = result.stdout
    }
    if (!scan.isStdoutTruncated) break
  }

  const [tree = base!, ...raw] = splitNul(staged)
  const found: FoundChange[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [oldMode = '', newMode = '', oldOid = '', newOid = ''] = raw[i]!.slice(1).split(' ')
    const path = raw[i + 1]!
    const side = (mode: string, oid: string): Side => (mode === '000000' ? null : { mode, oid })
    const withheld = isHidden(path) ? 'secret' : store.held.get(path)
    found.push({ path, before: side(oldMode, oldOid), after: side(newMode, newOid), added: 0, removed: 0, ...(withheld && { withheld }) })
  }
  const { old, unsure } = await uncovered(host, store, found)
  const changes = found.filter(change => !old.has(change.path)).map((change): SeenChange => (unsure.has(change.path) ? { ...change, isUnsure: true } : change))
  await addCounts(host, store, base, tree, changes)
  store.isIndexAhead = false
  store.lastScan = mark
  store.hasNewIgnore = false
  if (tree !== store.notedTree) {
    // Older notes only make more folders count as moved, so a failure here loses nothing.
    await script(host, 'note', [mark, tree], inStore(store)).then(() => void (store.notedTree = tree), () => undefined)
  }
  return { tree, changes }
}

export const isIgnoreFile = (path: string) => path.split('/').at(-1) === '.gitignore'

/**
 * `old`: new to git only because an ignore rule went. Since the last snapshot neither the file was touched nor a folder above it moved here:
 * a folder that was there then did not move while its inode is the one noted, whatever touched it.
 * `unsure`: a folder above it was touched, inside one that was ignored whole, whose own folders nobody noted.
 */
const uncovered = async (host: Host, store: Store, changes: FoundChange[]): Promise<{ old: Set<string>; unsure: Set<string> }> => {
  const [old, unsure] = [new Set<string>(), new Set<string>()]
  const created = changes.filter(change => !change.before).map(change => change.path)
  if (!store.lastScan || created.length === 0 || !(store.hasNewIgnore || changes.some(change => isIgnoreFile(change.path)))) return { old, unsure }
  const foldersOf = (path: string) => path.split('/').slice(0, -1).map((_, n, parts) => `./${parts.slice(0, n + 1).join('/')}`)
  const folders = [...new Set(created.flatMap(foldersOf))]
  const asked = [...folders, ...created.map(path => `./${path}`)]
  const touched = new Set(splitNul((await script(host, 'touched', [store.lastScan], inStore(store, asked.map(path => `${path}\0`).join('')))).stdout))
  const same = new Set<string>()
  if (folders.some(folder => touched.has(folder))) {
    const { stdout } = await script(host, 'same', [store.lastScan], inStore(store, folders.map(path => `${path}\0${path}/\0`).join('')))
    for (const row of stdout.split('\n')) same.add(row.slice(row.indexOf(' ') + 1))
  }
  for (const path of created) {
    if (touched.has(`./${path}`)) continue
    const above = foldersOf(path)
    const strange = above.findIndex(folder => touched.has(folder) && !same.has(folder) && !same.has(`${folder}/`))
    if (strange < 0) old.add(path)
    else if (above.slice(0, strange).some(folder => same.has(`${folder}/`))) unsure.add(path)
  }
  return { old, unsure }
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
