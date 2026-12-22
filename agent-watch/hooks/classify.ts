import type { Label, TestOutcome } from './model'

type Segment = {
  words: string[]
  /** The operator that follows the segment, '' at the end. */
  after: '' | '&&' | '||' | ';' | '|' | '&'
  isWritingFile: boolean
}

type Parsed = {
  segments: Segment[]
  /** Substitution, heredoc, group or loop: text a word list cannot vouch for. */
  isOpaque: boolean
}

const isHarmlessTarget = (target: string) => target === '/dev/null' || /^&?\d$|^&-$/.test(target)

/** Splits a command at its operators. Text inside quotes, substitutions and heredocs never splits it. */
export const parse = (command: string): Parsed => {
  const segments: Segment[] = []
  const heredocs: string[] = []
  let isOpaque = false
  let words: string[] = []
  let word: string | undefined
  let isWritingFile = false
  let redirect: '' | 'out' | 'in' | 'heredoc' = ''
  let i = 0

  const endWord = () => {
    if (word === undefined) return
    if (redirect === 'heredoc') heredocs.push(word)
    else if (redirect === 'out') isWritingFile ||= !isHarmlessTarget(word)
    else if (redirect === '') words.push(word)
    word = undefined
    redirect = ''
  }
  const endSegment = (after: Segment['after']) => {
    endWord()
    if (words.length > 0 || isWritingFile) segments.push({ words, after, isWritingFile })
    words = []
    isWritingFile = false
  }
  const skipParens = () => {
    let depth = 1
    while (i < command.length && depth > 0) {
      if (command[i] === '\\') i += 1
      else if (command[i] === "'") i = Math.max(i, command.indexOf("'", i + 1))
      else if (command[i] === '(') depth += 1
      else if (command[i] === ')') depth -= 1
      i += 1
    }
  }

  while (i < command.length) {
    const char = command[i]!
    const two = command.slice(i, i + 2)

    if (char === '\\') {
      if (command[i + 1] !== '\n') word = (word ?? '') + (command[i + 1] ?? '')
      i += 2
    } else if (char === "'") {
      const end = command.indexOf("'", i + 1)
      word = (word ?? '') + command.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? command.length : end + 1
    } else if (char === '"') {
      word ??= ''
      i += 1
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\') {
          word += command[i + 1] ?? ''
          i += 2
        } else if (command[i] === '`' || command.slice(i, i + 2) === '$(') {
          isOpaque = true
          i += command[i] === '`' ? 1 : 2
          if (command[i - 1] === '(') skipParens()
        } else {
          word += command[i]
          i += 1
        }
      }
      i += 1
    } else if (two === '$(' || two === '<(' || two === '>(') {
      isOpaque = true
      word ??= ''
      i += 2
      skipParens()
    } else if (char === '`') {
      isOpaque = true
      const end = command.indexOf('`', i + 1)
      word ??= ''
      i = end < 0 ? command.length : end + 1
    } else if (char === '#' && word === undefined) {
      const end = command.indexOf('\n', i)
      i = end < 0 ? command.length : end
    } else if (two === '<<' && command[i + 2] !== '<') {
      isOpaque = true
      if (/^\d+$/.test(word ?? '')) word = undefined
      endWord()
      redirect = 'heredoc'
      i += command[i + 2] === '-' ? 3 : 2
    } else if (char === '<' || char === '>' || two === '&>') {
      if (/^\d+$/.test(word ?? '')) word = undefined
      endWord()
      const operator = /^(&>>|&>|<<<|>>|>\||<>|<|>)/.exec(command.slice(i))![0]
      redirect = operator === '<' || operator === '<<<' ? 'in' : 'out'
      i += operator.length
      if (command[i] === '&') {
        word = '&'
        i += 1
      }
    } else if (two === '&&' || two === '||') {
      endSegment(two)
      i += 2
    } else if (char === '|') {
      endSegment('|')
      i += two === '|&' ? 2 : 1
    } else if (char === '&') {
      endSegment('&')
      i += 1
    } else if (char === ';' || char === '\n') {
      endSegment(';')
      i += 1
      if (char === '\n') {
        for (const end of heredocs.splice(0)) {
          const lines = command.slice(i).split('\n')
          const last = lines.findIndex(line => line.replace(/^\t+/, '') === end)
          i = last < 0 ? command.length : i + lines.slice(0, last + 1).join('\n').length
        }
      }
    } else if (char === '(' || char === ')') {
      isOpaque = true
      endSegment(';')
      i += 1
    } else if (char === ' ' || char === '\t') {
      endWord()
      i += 1
    } else {
      word = (word ?? '') + char
      i += 1
    }
  }
  endSegment('')
  const last = segments.at(-1)
  if (last?.after === ';') last.after = ''

  return { segments, isOpaque }
}

const KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{'])
const CLOSERS = new Set(['done', 'fi', '}', 'esac'])

/** The program and its arguments, without what only wraps them. */
const unwrap = (words: string[]): string[] => {
  let rest = words
  for (;;) {
    const [head = '', next = ''] = rest
    if (KEYWORDS.has(head) || /^[A-Za-z_]\w*=/.test(head)) rest = rest.slice(1)
    else if (['env', 'time', 'command', 'sudo', 'nohup', 'npx', 'bunx', 'fvm', 'xcrun', 'exec'].includes(head) && !next.startsWith('-')) rest = rest.slice(1)
    else if (head === 'timeout' && /^\d/.test(next)) rest = rest.slice(2)
    else if ((head === 'uv' || head === 'poetry') && next === 'run') rest = rest.slice(2)
    else return rest
  }
}

const READ_PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'pwd', 'echo', 'printf', 'which', 'file', 'stat', 'du', 'df',
  'diff', 'cmp', 'cut', 'tr', 'jq', 'basename', 'dirname', 'realpath', 'readlink', 'whoami', 'uname', 'test', '[', 'true',
  'false', ':', 'type', 'sleep', 'cd', 'ps', 'nl', 'column', 'rg', 'find', 'sort', 'tree', 'sed', 'git', 'uniq', 'date',
])
const SETUP_PROGRAMS = new Set(['cd', 'echo', 'printf', 'true', 'false', ':', 'sleep', 'export', 'set', 'source', '.', 'unset', 'pwd', 'wait', 'for', 'test', '['])
/** Programs whose failure beside a test run cannot be taken for the test's own; `cd` is told by its message. */
const SAFE_BEFORE = new Set(['cd', 'echo', 'printf', 'true', 'export', 'set'])
const SAFE_AFTER = new Set(['echo', 'printf', 'true'])
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'describe', 'cat-file', 'shortlog', 'grep', 'merge-base', 'rev-list'])

const gitCommand = (words: string[]): string[] => {
  let rest = words.slice(1)
  while (rest[0]?.startsWith('-')) rest = rest.slice(rest[0] === '-C' || rest[0] === '-c' ? 2 : 1)
  return rest
}

const isReadGit = (words: string[]) => {
  const [sub = '', ...args] = gitCommand(words)
  if (words.some(word => /^--(output|ext-diff|exec|open-files-in-pager)/.test(word)) || words.includes('-c')) return false
  if (sub === 'branch') return args.every(arg => /^(-a|-r|-v|-vv|--list|--show-current|--all)$/.test(arg))
  if (sub === 'remote') return args.length === 0 || args.join(' ') === '-v'
  if (sub === 'worktree' || sub === 'stash') return args[0] === 'list'
  return GIT_READS.has(sub)
}

const isReadSegment = ({ words, isWritingFile }: Segment): boolean => {
  const [program = '', ...args] = words
  if (isWritingFile || !READ_PROGRAMS.has(program)) return false
  if (program === 'git') return isReadGit(words)
  if (program === 'find') return !args.some(arg => /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fprint0|fls)$/.test(arg))
  if (program === 'rg') return !args.some(arg => arg.startsWith('--pre') || arg.startsWith('--hostname-bin'))
  if (program === 'sort' || program === 'tree') return !args.some(arg => /^-[A-Za-z]*o|^--output/.test(arg))
  if (program === 'uniq') return args.every(arg => arg.startsWith('-'))
  if (program === 'date') return args.every(arg => arg.startsWith('+'))
  if (program === 'sed') return args[0] === '-n' && /^[\d,$ ]+p$/.test(args[1] ?? '') && !args.slice(2).some(arg => arg.startsWith('-'))
  return true
}

type Pattern = { failed: RegExp; count?: RegExp; passed: RegExp }

const DART: Pattern = { failed: /Some tests failed\.|Test failed\. See exception logs above/, count: /^.*\+\d+(?: ~\d+)? -(\d+):/gm, passed: /All tests passed!/ }
const PYTEST: Pattern = { failed: /\b\d+ (?:failed|errors?)\b.* in [\d.]+s/, count: /\b(\d+) failed\b/g, passed: /\b\d+ passed\b.* in [\d.]+s/ }
const UNITTEST: Pattern = { failed: /^FAILED \((?:failures|errors|unexpected successes)=/m, count: /^FAILED \(.*?failures=(\d+)/gm, passed: /^Ran [1-9]\d* tests? in [\d.]+s\s+OK\b/m }
const JS: Pattern = {
  failed: /^\s*(?:Tests|Test Suites|Test Files):?\s+.*\b\d+ failed/m,
  count: /^\s*Tests:?\s+.*?\b(\d+) failed/gm,
  passed: /^\s*Tests:?\s+.*\b\d+ passed/m,
}
const SWIFT: Pattern = {
  failed: /with [1-9]\d* (?:failures?|issues?)|\*\* TEST FAILED \*\*|Test run with .* failed/,
  count: /Executed \d+ tests?, with (?:\d+ tests? skipped and )?(\d+) failures?/g,
  passed: /\*\* TEST SUCCEEDED \*\*|Executed [1-9]\d* tests?, with 0 failures|Test run with [1-9]\d* tests? .*passed/,
}
const CARGO: Pattern = { failed: /^test result: FAILED|^error: .*(?:test failed|could not compile)/m, count: /^test result: FAILED\..* (\d+) failed/gm, passed: /^test result: ok\. [1-9]/m }
const GO: Pattern = { failed: /^(?:--- FAIL|FAIL)\b/m, count: /^\s*(--- FAIL)/gm, passed: /^ok\s+\S+/m }

/** `pattern` is absent where a runner prints no summary known here: its exit code alone then speaks. */
const TESTS: readonly { command: RegExp; pattern?: Pattern }[] = [
  { command: /^(flutter|dart|very_good|melos|patrol)( run)? test\b/, pattern: DART },
  { command: /^(pytest|py\.test|python3? -m pytest)\b/, pattern: PYTEST },
  { command: /^(jest|vitest)\b|^(npm|pnpm|yarn|bun)( run)? test\S*|^npm t\b/, pattern: JS },
  { command: /^swift test\b|^xcodebuild\b.*\btest(-without-building)?\b/, pattern: SWIFT },
  { command: /^cargo (\+\S+ )?(test|nextest)\b/, pattern: CARGO },
  { command: /^go test\b/, pattern: GO },
  { command: /^python3? -m unittest\b/, pattern: UNITTEST },
  { command: /^(node .*--test\b|deno test|make test|mvn .*\btest\b|(\.\/)?gradlew? .*test|rspec|phpunit|mix test|ctest|claude plugin test)/i },
]

const RULES: readonly { command: RegExp; label: Label }[] = [
  { command: /^(rm|rmdir|unlink|trash)\b/, label: { kind: 'did', text: '刪了檔案' } },
  { command: /^(mv|rename)\b/, label: { kind: 'did', text: '搬了檔案' } },
  { command: /^(cp|rsync|ditto|install)\b/, label: { kind: 'did', text: '複製了檔案' } },
  { command: /^(mkdir|touch|ln|chmod|chown)\b/, label: { kind: 'did', text: '建立檔案或改了權限' } },
  { command: /^(tee|patch|truncate|dd)\b|^sed\b.* -[A-Za-z]*i|^perl\b.* -[A-Za-z]*i/, label: { kind: 'did', text: '用指令寫了檔案' } },
  { command: /^(awk|sed)\b/, label: { kind: 'did', text: '用 awk 或 sed 處理了文字' } },
  { command: /^(prettier|dart format|flutter format|swiftformat|swift-format|black|gofmt|cargo fmt|ruff format|(npm|pnpm|yarn) run format)\b/, label: { kind: 'did', text: '跑了格式化' } },
  { command: /^(eslint|tsc|(dart|flutter) analyze|swiftlint|ruff|mypy|pyright|cargo (clippy|check)|go vet|(npm|pnpm|yarn) run (lint|typecheck|check))\b/, label: { kind: 'did', text: '跑了靜態檢查' } },
  { command: /^((npm|pnpm|yarn|bun) (run )?build|(flutter|swift|cargo|go|docker|dart run build_runner|dart run) build|xcodebuild|make|(\.\/)?gradlew?|mvn)\b/, label: { kind: 'did', text: '跑了建置' } },
  { command: /^((npm|pnpm|yarn|bun) (i|install|ci|add|remove)|(flutter|dart) pub|pip3? install|uv (add|sync|lock|remove)|pod|brew|cargo (add|fetch)|go (get|mod))\b/, label: { kind: 'did', text: '處理了套件' } },
  { command: /^(curl|wget)\b/, label: { kind: 'did', text: '用指令連了網路' } },
  { command: /^(kill|pkill|killall)\b/, label: { kind: 'did', text: '停了程式' } },
]

export type Classified = {
  labels: Label[]
  /** Every segment is on the read-only list and nothing redirects, substitutes or detaches. */
  isReadOnly: boolean
  /** A process may go on writing after the call returned, with no end anyone reports. */
  isDetached: boolean
  test?: {
    pattern?: Pattern
    /** The command's exit code is not the test run's. */
    isExitMasked: boolean
    /** Part of the test output was dropped before it was seen. */
    isFiltered: boolean
    /** A failing exit code can only be the test run's. */
    isAlone: boolean
  }
}

const RAN_NOTHING = /no tests? (?:found|ran|specified|files|to run)|\b0 tests\b|collected 0 items/i
const CD_FAILED = /\bcd: /

/** Labels keep the order of the command's segments; a segment no rule knows adds `unknown`. */
export const classify = (command: string): Classified => {
  const { segments, isOpaque } = parse(command)
  const labels: Label[] = []
  let test: Classified['test']
  const add = (label: Label) => {
    if (!labels.some(one => JSON.stringify(one) === JSON.stringify(label))) labels.push(label)
  }

  segments.forEach((segment, at) => {
    const words = unwrap(segment.words)
    const [program = ''] = words
    const line = words.join(' ')
    if (program === '' ? !segment.isWritingFile : CLOSERS.has(program)) return

    const runner = TESTS.find(one => one.command.test(line))
    if (runner) {
      const pipe = segments.slice(at)
      const end = pipe.findIndex(one => one.after !== '|')
      add({ kind: 'test', outcome: 'unknown' })
      test = {
        ...(runner.pattern && { pattern: runner.pattern }),
        isExitMasked: test !== undefined || isOpaque || segments.slice(0, at).some(one => one.after === '||') || KEYWORDS.has(segment.words[0] ?? '') || pipe.some((one, n) => one.after !== '' && (one.after !== '&&' || n < end)),
        isFiltered: test !== undefined || pipe.slice(1, end + 1).some(one => !['tail', 'cat', 'tee'].includes(one.words[0] ?? '')),
        isAlone: segments.every((one, n) => n === at || (n < at ? SAFE_BEFORE : SAFE_AFTER).has(one.words[0] ?? '')),
      }
      return
    }

    if (segment.isWritingFile && (READ_PROGRAMS.has(program) || program === '')) return add({ kind: 'did', text: '用指令寫了檔案' })
    if (program === 'git') {
      const [sub = ''] = gitCommand(words)
      return add(isReadGit(words) ? { kind: 'read' } : { kind: 'did', text: `執行了 git ${sub}` })
    }
    if (SETUP_PROGRAMS.has(program)) return
    if (isReadSegment({ ...segment, words })) return add({ kind: 'read' })
    add(RULES.find(rule => rule.command.test(line))?.label ?? { kind: 'unknown' })
  })

  const background = segments.map(segment => segment.after).lastIndexOf('&')
  const isCollected = segments.slice(background + 1).some(({ words }) => ['wait', 'kill', 'pkill', 'killall'].includes(words[0] ?? ''))

  return {
    labels,
    isReadOnly: !isOpaque && segments.length > 0 && segments.every(one => one.after !== '&' && isReadSegment(one)),
    isDetached: (background >= 0 && !isCollected) || segments.some(({ words }) => ['nohup', 'setsid', 'disown'].includes(words[0] ?? '')),
    ...(test && { test }),
  }
}

export type CommandResult = {
  output: string
  hasFailed: boolean
  /** Interrupted, timed out or moved to the background: the exit code never came. */
  isUnfinished: boolean
}

/** Passed is said only of a clean exit that nothing masked, or of a summary that nothing filtered. */
export const testOutcome = (test: NonNullable<Classified['test']>, result: CommandResult): { outcome: TestOutcome; failures?: number } => {
  const { pattern } = test
  if (pattern?.failed.test(result.output)) {
    const matches = pattern.count ? [...result.output.matchAll(pattern.count)] : []
    const failures = pattern === GO ? matches.length : Number(matches.at(-1)?.[1] ?? 0)
    return failures > 0 ? { outcome: 'failed', failures } : { outcome: 'failed' }
  }
  if (result.isUnfinished) return { outcome: 'unknown' }
  if (result.hasFailed) return { outcome: test.isAlone && !test.isExitMasked && !CD_FAILED.test(result.output) ? 'failed' : 'unknown' }
  const saysPassed = pattern?.passed.test(result.output) ?? false
  const hasPassed = test.isExitMasked ? saysPassed && !test.isFiltered : saysPassed || !RAN_NOTHING.test(result.output)
  return { outcome: hasPassed ? 'passed' : 'unknown' }
}

const SECRET_NAMES = /^(\.env.*|.*\.(pem|key|p8|p12|jks|keystore|mobileprovision)|id_(rsa|ed25519).*|\.netrc|\.npmrc|key\.properties|credentials.*|secrets\..*)$/is

export const isSecret = (path: string) => SECRET_NAMES.test(path.split('/').at(-1) ?? '')

/** A command that writes and names a secret file may carry its content (a heredoc, an echo). */
export const mayCarrySecret = (command: string) => command.split(/[\s'"`=:<>|;&()]+/).some(word => word !== '' && isSecret(word))
