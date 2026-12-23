import type { Label, TestOutcome } from './model'

type Segment = {
  words: string[]
  /** The operator that follows the segment, '' at the end. */
  after: '' | '&&' | '||' | ';' | '|' | '&'
  isWritingFile: boolean
  /** Where its output, or its errors, go instead of to the reader. */
  outTo?: string
  errTo?: string
  /** The commands its substitutions run, those in its heredoc included. */
  inner: Parsed[]
}

type Parsed = {
  segments: Segment[]
  /** Substitution, heredoc, group or loop: text a word list cannot vouch for. */
  isOpaque: boolean
}

const isHarmlessTarget = (target: string) => target === '/dev/null' || /^&?\d$|^&-$/.test(target)

/** Reads the substitution that opens at `at`. `inner` is absent for arithmetic. */
const substitution = (command: string, at: number): { inner?: Parsed; end: number } => {
  if (command[at] === '`') {
    const length = /^(?:\\[^]|[^`\\])*/.exec(command.slice(at + 1))![0].length
    return { inner: parse(command.slice(at + 1, at + 1 + length).replace(/\\([`$\\])/g, '$1')), end: at + length + 2 }
  }
  if (command.startsWith('$((', at)) {
    const close = command.indexOf('))', at)
    return { end: close < 0 ? command.length : close + 2 }
  }
  const { parsed, end } = parseFrom(command, at + 2, true)
  return { inner: parsed, end }
}

/** What the shell runs while it expands a heredoc whose delimiter is not quoted. */
const heredocInner = (body: string): Parsed[] => {
  const found: Parsed[] = []
  let i = 0
  while (i < body.length) {
    if (body[i] === '`' || body.startsWith('$(', i)) {
      const { inner, end } = substitution(body, i)
      if (inner) found.push(inner)
      i = end
    } else i += body[i] === '\\' ? 2 : 1
  }
  return found
}

/** Where the `((` at `at` closes; undefined where it only opens two groups. */
const arithmeticEnd = (command: string, at: number) => {
  let depth = 0
  // Bounded: many that never close would each be read to the end of the command.
  for (let i = at; i < Math.min(command.length, at + 2_000); i += 1) {
    if (command[i] === '(') depth += 1
    if (command[i] === ')') depth -= 1
    if (depth === 1 && command[i] === ')') return command[i + 1] === ')' ? i + 2 : undefined
  }
  return undefined
}

const isAssignment = (word: string) => /^[A-Za-z_]\w*\+?=/.test(word)

/** Splits a command at its operators. A bracket stays, as the first word of what it opens or closes. Text inside quotes, substitutions and heredocs never splits it. */
export const parse = (command: string): Parsed => parseFrom(command, 0, false).parsed

/** `isInner`: reads up to the `)` that closes a substitution. `end` is the place after what was read. */
const parseFrom = (command: string, start: number, isInner: boolean): { parsed: Parsed; end: number } => {
  const segments: Segment[] = []
  const heredocs: { end: string; isExpanded: boolean; inner: Parsed[] }[] = []
  let isOpaque = false
  let words: string[] = []
  let word: string | undefined
  let isWritingFile = false
  let redirect: '' | 'out' | 'in' | 'heredoc' = ''
  /** The descriptor in front of a redirect; `&` is both. */
  let from = ''
  let away: Pick<Segment, 'outTo' | 'errTo'> = {}
  let isQuoted = false
  let isArray = false
  /** Inside `[[ ]]`, where an operator is text. */
  let isCondition = false
  let inner: Parsed[] = []
  let depth = 0
  let i = start

  const endWord = () => {
    if (word === undefined) return
    if (redirect === 'heredoc') heredocs.push({ end: word, isExpanded: !isQuoted, inner })
    else if (redirect === 'out') {
      isWritingFile ||= !isHarmlessTarget(word)
      if (!/^&\d$/.test(word)) away = { ...away, ...(/^[1&]?$/.test(from) && { outTo: word }), ...(/[2&]/.test(from) && { errTo: word }) }
    } else if (redirect === '') {
      const next = word
      word = undefined
      // `f() { …` and `case … a) …`: a command starts there.
      if (words[0] === ')') endSegment(';')
      isCondition = next === '[[' ? bare(words).length === 0 : isCondition && next !== ']]'
      words.push(next)
    }
    word = undefined
    redirect = ''
  }
  const endSegment = (after: Segment['after']) => {
    endWord()
    if (words.length > 0 || isWritingFile || inner.length > 0) segments.push({ words, after, isWritingFile, ...away, inner })
    words = []
    isWritingFile = false
    away = {}
    inner = []
  }
  /** Reads the substitution that opens at `i`, and leaves `i` after it. */
  const substitute = () => {
    isOpaque = true
    word ??= ''
    const found = substitution(command, i)
    if (found.inner) inner.push(found.inner)
    i = found.end
  }

  while (i < command.length) {
    const char = command[i]!
    const two = command.slice(i, i + 2)

    if (redirect === 'heredoc' && (char === '\\' || char === "'" || char === '"')) isQuoted = true

    if (isArray && /[\s)]/.test(char)) {
      isArray = char !== ')'
      word += ' '
      i += 1
    } else if (char === '\\') {
      if (command[i + 1] !== '\n') word = (word ?? '') + (command[i + 1] ?? '')
      i += 2
    } else if (char === "'") {
      const end = command.indexOf("'", i + 1)
      word = (word ?? '') + command.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? command.length : end + 1
    } else if (two === "$'") {
      const text = /^(?:\\[^]|[^'\\])*/.exec(command.slice(i + 2))![0]
      word = (word ?? '') + text.replace(/\\([^])/g, (_, escaped: string) => (escaped === 'n' ? '\n' : escaped))
      i += text.length + 3
    } else if (char === '"') {
      word ??= ''
      i += 1
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\') {
          word += command[i + 1] ?? ''
          i += 2
        } else if (command[i] === '`' || command.startsWith('$(', i)) {
          substitute()
        } else {
          word += command[i]
          i += 1
        }
      }
      i += 1
    } else if (two === '$(' || two === '<(' || two === '>(' || char === '`') {
      substitute()
    } else if (isCondition && word !== ']]' && /[#&|;<>()\n]/.test(char)) {
      word = (word ?? '') + char
      i += 1
    } else if (char === '#' && word === undefined) {
      const end = command.indexOf('\n', i)
      i = end < 0 ? command.length : end
    } else if (two === '<<' && command[i + 2] !== '<') {
      isOpaque = true
      if (/^\d+$/.test(word ?? '')) word = undefined
      endWord()
      redirect = 'heredoc'
      isQuoted = false
      i += command[i + 2] === '-' ? 3 : 2
    } else if (char === '<' || char === '>' || two === '&>') {
      const digits = /^\d+$/.exec(word ?? '')?.[0]
      if (digits !== undefined) word = undefined
      endWord()
      const operator = /^(&>>|&>|<<<|>>|>\||<>|<|>)/.exec(command.slice(i))![0]
      redirect = operator === '<' || operator === '<<<' ? 'in' : 'out'
      from = digits ?? (two === '&>' ? '&' : '')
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
        for (const heredoc of heredocs.splice(0)) {
          const body = i
          let [from, isClosed] = [i, false]
          while (!isClosed && from <= command.length) {
            const newline = command.indexOf('\n', from)
            i = newline < 0 ? command.length : newline
            isClosed = command.slice(from, i).replace(/^\t+/, '') === heredoc.end
            if (!isClosed) from = i + 1
          }
          if (heredoc.isExpanded) heredoc.inner.push(...heredocInner(command.slice(body, isClosed ? from : undefined)))
        }
      }
    } else if (char === ')' && isInner && depth === 0) {
      break
    } else if (char === '(' && word !== undefined && isAssignment(word) && word.endsWith('=')) {
      isOpaque = true
      isArray = true
      i += 1
    } else if (two === '((' && (bare(words).length === 0 || words.at(-1) === 'for') && arithmeticEnd(command, i) !== undefined) {
      const end = arithmeticEnd(command, i)!
      const found = heredocInner(command.slice(i + 2, end - 2))
      isOpaque ||= found.length > 0
      inner.push(...found)
      words.push('((')
      i = end
    } else if (char === '(' || char === ')') {
      isOpaque = true
      depth += char === '(' ? 1 : -1
      endSegment(';')
      words = [char]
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

  return { parsed: { segments, isOpaque }, end: i + 1 }
}

const KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '('])
const OPENERS = new Set(['{', '(', 'if', 'while', 'until', 'for', 'select', 'case'])
const CLOSERS = new Set(['done', 'fi', '}', ')', 'esac'])

/** Without the keywords and brackets in front. */
const bare = (words: string[]) => {
  const at = words.findIndex(word => !KEYWORDS.has(word))
  return at < 0 ? [] : words.slice(at)
}
/** The groups that open in front of a segment's own command. */
const openedBy = (words: string[]) => words.slice(0, words.length - bare(words).length + 1).filter(word => OPENERS.has(word))

/** Options of a launcher that take the next word with them. */
const TAKES_WORD = /^(?:--(?:filter|prefix|dir|cwd|workspace|with|python|extra|group|package|project|directory)|-[CFp])$/
const withoutOptions = (words: string[], takesWord = TAKES_WORD) => {
  let at = 0
  while (words[at]?.startsWith('-')) at += takesWord.test(words[at]!) ? 2 : 1
  return words.slice(at)
}
const MANY_PACKAGES = /^(?:-r|-F|-ws|--recursive|--filter|--workspaces)(?:=|$)/
/** What a launcher starts, put in the place of the launcher; as it was where nothing is started. */
const launched = (words: string[]): string[] => {
  const [head = '', next = ''] = words
  // `bun --filter x test` runs a script, `bun test` does not, so bun's options stay.
  const isManager = ['npm', 'pnpm', 'yarn'].includes(head)
  if (['npx', 'bunx'].includes(head)) return withoutOptions(words.slice(1))
  if ((['uv', 'poetry', 'pipenv'].includes(head) && next === 'run') || (head === 'bundle' && next === 'exec')) return withoutOptions(words.slice(2))
  if (head === 'yarn' && next === 'workspace') return [head, ...words.slice(3)]
  if (isManager) {
    const rest = withoutOptions(words.slice(1), head === 'npm' ? /^(?:--(?:prefix|workspace)|-w)$/ : TAKES_WORD)
    if (rest[0] === 'exec') {
      const started = withoutOptions(rest.slice(1))
      const isMany = words.slice(1, words.length - started.length).some(word => MANY_PACKAGES.test(word))
      // Each package prints a summary of its own, as behind a script.
      return isMany ? [head, 'run', ...started] : started
    }
    if (rest[0] === 'run' && rest[1]?.startsWith('-')) return [head, 'run', ...withoutOptions(rest.slice(1), head === 'npm' ? /^(?:--(?:prefix|workspace)|-w)$/ : TAKES_WORD)]
    return rest.length > 0 && next.startsWith('-') ? [head, ...rest] : words
  }
  if (head === 'node') {
    const [script = '', ...args] = withoutOptions(words.slice(1))
    if (/(^|\/)node_modules\//.test(script)) return [script.replace(/\.[cm]?js$/, ''), ...args]
  }
  return words
}

/** The program and its arguments, without what only wraps them. */
const unwrap = (words: string[]): string[] => {
  let rest = words
  for (;;) {
    const [head = '', next = ''] = rest
    if (KEYWORDS.has(head) || isAssignment(head)) rest = rest.slice(1)
    else if (['env', 'time', 'command', 'sudo', 'nohup', 'fvm', 'xcrun', 'exec'].includes(head) && !next.startsWith('-')) rest = rest.slice(1)
    else if (head === 'timeout' && /^\d/.test(next)) rest = rest.slice(2)
    else {
      const inner = launched(rest)
      if (inner === rest || inner.length === 0) return rest
      rest = inner
    }
  }
}

const READ_PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'pwd', 'echo', 'printf', 'which', 'file', 'stat', 'du', 'df',
  'diff', 'cmp', 'cut', 'tr', 'jq', 'basename', 'dirname', 'realpath', 'readlink', 'whoami', 'uname', 'test', '[', '[[', '((', 'true',
  'false', ':', 'type', 'sleep', 'cd', 'ps', 'nl', 'column', 'rg', 'find', 'sort', 'tree', 'sed', 'git', 'uniq', 'date',
])
const SETUP_PROGRAMS = new Set(['break', 'continue', 'return', 'shift', 'local', 'trap', 'cd', 'echo', 'printf', 'true', 'false', ':', 'sleep', 'export', 'set', 'unset', 'pwd', 'wait', 'exit', 'for', 'test', '[', '[[', '(('])
/** Programs whose failure beside a test run cannot be taken for the test's own; `cd` is told by its message. */
const SAFE_BEFORE = new Set(['cd', 'echo', 'printf', 'true', 'export', 'set', 'exit'])
const SAFE_AFTER = new Set(['echo', 'printf', 'true'])
/** Sourcing any other script runs commands nobody sees. */
const isActivation = ([program = '', script = '']: string[]) => (program === 'source' || program === '.') && /(^|\/)activate(\.\w+)?$/.test(script)
/** `kill -0` only asks whether the process is alive. */
const isProbe = ([program = '', ...args]: string[]) => ['kill', 'pkill', 'killall'].includes(program) && (args.includes('-0') || /(^| )-s 0( |$)/.test(args.join(' ')))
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

type Pattern = {
  failed: RegExp
  /** Each match is one failed test, or as many as its group says. */
  count?: RegExp
  /** Failures the count leaves out, so there is no whole number. */
  uncounted?: RegExp
  /** Where `tail` cut the output, only this shows that none such was cut away. */
  allCounted?: RegExp
  passed: RegExp
  /** Speaks for the whole run, so it still counts where `tail` dropped what came before it. */
  whole?: RegExp
  /** Some failures are said on stderr alone. */
  isErrorApart?: true
  /** One run prints several summaries, so their number tells no runs apart, and a cut output may lack some. */
  isPerPackage?: true
}

const DART: Pattern = { failed: /Some tests failed\.|Test failed\. See exception logs above|^Failing tests:/m, count: / -(\d+): Some tests failed\./g, passed: /All tests passed!/, whole: /All tests passed!/ }
const VERY_GOOD: Pattern = { ...DART, failed: /Some tests failed\.|Test failed\. See exception logs above|^Failing tests:|^Expected coverage >= /m, isErrorApart: true }
const PYTEST: Pattern = {
  failed: /^(?:=+ )?(?:\d+ \w+, )*[1-9]\d* (?:failed|errors?)\b.{0,200} in [\d.]+s|^FAIL Required test coverage|^ERROR: Coverage failure|^!+ \S*Exit: .* !+$/m,
  count: /\b(\d+) failed\b.{0,200} in [\d.]+s/g,
  uncounted: /\b\d+ errors?\b.{0,200} in [\d.]+s/,
  passed: /\b[1-9]\d* passed\b.{0,200} in [\d.]+s/,
  whole: /\b\d+ passed\b.{0,200} in [\d.]+s/,
}
const UNITTEST_PASSED = /^Ran ([1-9]\d*) tests? in [\d.]+s\s+OK\b(?! \(.*skipped=\1\b)/m
const UNITTEST: Pattern = { failed: /^FAILED \((?:failures|errors|unexpected successes)=/m, count: /^FAILED \(.*?failures=(\d+)/gm, uncounted: /^FAILED \(.*(?:errors|unexpected successes)=/m, passed: UNITTEST_PASSED, whole: UNITTEST_PASSED }
/** A suite that never loaded, or an error outside every test, fails the run beside a clean `Tests:` line. */
const JS: Pattern = {
  failed: /^[ \t]*(?:Tests|Test Suites|Test Files):?\s+.*\b[1-9]\d* failed|^[ \t]*Errors:?\s+[1-9]\d* errors?\b|^(?:Error: )?Jest: (?:Coverage|Uncovered|Got error running) |^ERROR: (?:Coverage for|Uncovered) .* threshold \(|^error during close\b/m,
  count: /^[ \t]*Tests:?\s+.*?\b(\d+) failed/gm,
  uncounted: /Test suite failed to run|^\S+ Failed Suites \d|^[ \t]*Errors:?\s+[1-9]/m,
  // Its one failed suite holds the failed tests, so it did load.
  allCounted: /^[ \t]*Test (?:Suites|Files):?\s+1 failed\b/m,
  passed: /^[ \t]*Tests:?\s+.*\b[1-9]\d* passed/m,
  whole: /^[ \t]*Test (?:Suites|Files):?\s+.*\b\d+ passed.*\n\s*Tests:?\s+.*\b\d+ passed/m,
  isErrorApart: true,
}
/** Inner suites report too, and may have passed before a crash: only the outer one speaks for XCTest. */
const SWIFT: Pattern = {
  failed: /Executed \d+ tests?, with (?:\d+ tests? skipped and )?[1-9]\d* failures?|seconds with [1-9]\d* issues?|\*\* TEST FAILED \*\*|Test run with .* failed|^(?:Note: )?Some test targets reported failures|unexpected signal code|^Restarting after unexpected exit/m,
  // The `Executed` line counts failed assertions.
  count: /^(?:Test Case '.*' failed \(|\S Test (?!run |case ).* failed after )/gm,
  uncounted: /unexpected (?:signal|exit)/,
  passed: /\*\* TEST SUCCEEDED \*\*|^Test Suite '(?:All|Selected) tests' passed.*\n\s*Executed (?!(\d+) tests?, with \1 )[1-9]\d* tests?, with (?:\d+ tests? skipped and )?0 failures|^.*Test (?!run ).* passed after .*\n(?:(?!.*Test (?!run ).* passed after ).*\n)*?.*Test run with [1-9]\d* tests? .*passed/m,
  whole: /\*\* TEST SUCCEEDED \*\*/,
  isPerPackage: true,
}
const CARGO: Pattern = { failed: /^test result: FAILED|^error: .*(?:test failed|targets? failed|could not compile)/m, count: /^test result: FAILED\..* (\d+) failed/gm, passed: /^test result: ok\. [1-9]/m, isErrorApart: true, isPerPackage: true }
/** A crash, or a package that failed with no failed test of its own since the package before it. */
const GO_UNCOUNTED = /^(?:panic|fatal error): |(?:(?<![^])|^(?:ok {2}|FAIL|\? {3})\t.*\n)(?:(?!--- FAIL: |(?:ok {2}|FAIL|\? {3})\t).*\n)*FAIL\t/m
const GO: Pattern = { failed: /^(?:--- FAIL: |FAIL(?:\t|$))/m, count: /^--- FAIL: /gm, uncounted: GO_UNCOUNTED, passed: /^ok {2}\t(?!.*\[no tests to run\])\S+/m, isPerPackage: true }
/** A file none of whose tests ran is itself reported as one passed test, under its own name. */
const NODE_PASSED = /^[ \t]*(?:✔|ok \d+ -) (?!\S+\.[cm]?[jt]sx?(?: \(|$)).*\n(?:(?![ \t]*(?:✔|ok \d+ -) (?!\S+\.[cm]?[jt]sx?(?: \(|$))).*\n)*?[ℹ#] pass [1-9]/m
const NODE: Pattern = { failed: /^[ℹ#] (?:(?:fail|cancelled) [1-9]|Error: .* coverage does not meet threshold)/m, count: /^[ℹ#] fail (\d+)/gm, uncounted: /^[ℹ#] cancelled [1-9]|^(?:✖|not ok \d+ -) \S+\.[cm]?[jt]sx?(?: \(|$)/m, allCounted: /^✖ failing tests:/m, passed: NODE_PASSED, whole: NODE_PASSED }
const MOCHA: Pattern = { failed: /^[ \t]*[1-9]\d* failing$/m, count: /^[ \t]*(\d+) failing$/gm, passed: /^[ \t]*[1-9]\d* passing \(/m }
/** Two spaces, unlike the TAP of others. It counts assertions, so no number of tests can be told. */
const TAPE: Pattern = { failed: /^# fail {2}[1-9]/m, passed: /^# pass {2}[1-9]/m }
const PLAYWRIGHT: Pattern = { failed: /^ {2}[1-9]\d* (?:failed|interrupted)$|^ {2}[1-9]\d* errors? (?:was|were) not a part of any test/m, count: /^ {2}(\d+) failed$/gm, uncounted: /^ {2}\d+ (?:interrupted$|errors? )/m, passed: /^ {2}[1-9]\d* passed \([\d.]+\w+\)$/m }
const BUN: Pattern = { failed: /^ [1-9]\d* (?:fail|errors?)$/m, count: /^ (\d+) fail$/gm, uncounted: /^ \d+ errors?$/m, passed: /^ [1-9]\d* pass$/m, whole: /^ [1-9]\d* pass$/m, isErrorApart: true }
/** What a package manager or `make` says when a step failed. The step may be no test, so it gives no number. */
const WRAPPER: Pattern = {
  failed: /^npm (?:error|ERR!) (?:Lifecycle script|command failed|Test failed)|^\s?\[?ELIFECYCLE\]?\s+(?:Test|Command) failed|^\s?\[?ERR_PNPM_RECURSIVE_(?:RUN_FIRST_)?FAIL\b|^error Command failed with exit code \d|^g?make(?:\[\d+\])?: \*\*\* /m,
  passed: /(?!)/,
}
const KNOWN = [DART, PYTEST, UNITTEST, JS, SWIFT, CARGO, GO, NODE, MOCHA, TAPE, PLAYWRIGHT, BUN, WRAPPER]

/**
 * `patterns`: the summaries it may print, of which one has to show for a pass. Several: any runner, several or none may be behind it.
 * None: its summary is not known here, so nothing shows a pass.
 */
const TESTS: readonly { command: RegExp; patterns: readonly Pattern[] }[] = [
  { command: /^very_good( run)? test\b/, patterns: [VERY_GOOD] },
  { command: /^(flutter|dart)( run)? test\b/, patterns: [DART] },
  { command: /^(pytest|py\.test|python -m pytest)(?= |$)/, patterns: [PYTEST] },
  { command: /^(jest|vitest)(?= |$)/, patterns: [JS] },
  { command: /^playwright test(?= |$)/, patterns: [PLAYWRIGHT] },
  { command: /^swift test\b|^xcodebuild\b.*\btest(-without-building)?\b/, patterns: [SWIFT] },
  { command: /^cargo (\+\S+ )?test\b/, patterns: [CARGO] },
  { command: /^go test\b/, patterns: [GO] },
  { command: /^python -m unittest\b/, patterns: [UNITTEST] },
  { command: /^node .*--test\b/, patterns: [NODE] },
  { command: /^(bun|claude plugin) test(?= |$)/, patterns: [BUN] },
  { command: /^(melos( run)? test\b|(?!bun test(?: |$))(npm|pnpm|yarn|bun)( run)? (test|jest|vitest)\S*|npm t\b|make( .*)? test\b)/, patterns: KNOWN },
  { command: /^(cargo (\+\S+ )?nextest run\b|deno test|mvn (.* )?test|gradlew? (.*[ :])?(?!assemble|compile|build|bundle|install)\w*test|rspec|phpunit|mix test|ctest|patrol( run)? test)(?= |$)/i, patterns: [] },
]
/** However its path or its version is spelled, a runner has one name. A scoped package is another program. */
const byName = ([program = '', ...args]: string[]) => [(/^@[^/]+\/[^/]+$/.test(program) ? program : program.replace(/^.*\//, '').replace(/(.)@.*$/, '$1')).replace(/^python[\d.]+$/, 'python'), ...args]
/** Names or builds the tests, skips them, or asks about the runner. Whole words only: a test's name may hold any of these. */
const runsNoTest = (words: string[]) =>
  words.some(word => /^--?(?:list|listTests|collect-only|co|no-run|version|help|dry-run)(?:=.*)?$|^-D(?:skipTests|maven\.test\.skip)(?!=false)/.test(word))
  || / (?:-x|--exclude-task) (?:\S*:)?test(?: |$)/.test(words.join(' '))
  || (words[0] === 'make' && words.includes('-n'))
/** How many last lines a `tail` keeps; 0 where it cannot be told. */
const tailLines = ({ words }: Segment) => {
  const args = words.slice(1).join(' ')
  return args === '' ? 10 : Number(/^(?:-n ?|--lines[= ]|-)(\d+)$/.exec(args)?.[1] ?? 0)
}
/** Their usual targets may run the tests too. */
const MAY_TEST_GIT = /^(?:commit|push|merge|rebase|bisect run)(?= |$)/
/** They change no file themselves, so what they follow made the changes. */
const KEEPS_FILES_GIT = new Set(['add', 'commit', 'push'])
const skipsHooks = ([sub, ...args]: string[]) => args.includes('--no-verify') || (sub === 'commit' && args.some(arg => /^-[^-mFCctuS]*n/.test(arg)))
/** They print a wrapper's words when a step of theirs fails. */
const WRAPS = new Set(['npm', 'pnpm', 'yarn', 'make'])
const MAY_TEST = /^(?:docker build|make|mvn|(?:\.\/)?gradlew?|(?:npm|pnpm|yarn|bun) (?:run|build))\b/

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
  /** It holds a `&` operator or `nohup`, so a process may go on writing after the call returned. */
  mayDetach: boolean
  test?: {
    /** The summaries each test run in it may print. */
    runs: readonly (readonly Pattern[])[]
    /** More runs than one, a loop's included. */
    isRepeated: boolean
    /** The command's clean exit does not prove the test run's. */
    isExitMasked: boolean
    /** Test output may be missing: `some` anywhere, or all before the last so many lines, by `tail`. */
    dropped?: 'some' | { tail: number }
    /** The command only lists tests, or builds them. */
    isListing: boolean
    /** A failing exit code can only be the test run's. */
    isAlone: boolean
    /** A command beside it may have printed what a package manager or `make` says of a failed step. */
    isWrapperShared?: true
  }
}

const BLANK_LINES = 5
/** Each test run is held against the whole command, so after this many the result of the rest is left open. */
const RUNS_READ = 50
const CD_FAILED = /\bcd: /

/** Every command in it, those its substitutions run included. */
const everySegment = ({ segments }: Parsed): Segment[] => segments.flatMap(one => [...one.inner.flatMap(everySegment), one])

/** Where the groups that hold a segment close, innermost first. */
const endsAround = (segments: Segment[], at: number): number[] => {
  const ends: number[] = []
  let depth = 0
  segments.forEach(({ words }, n) => {
    if (n <= at) return
    if (!CLOSERS.has(words[0] ?? '')) depth += openedBy(words).length
    else if (depth > 0) depth -= 1
    else ends.push(n)
  })
  return ends
}

/** What the output of a segment, or of the group it closes, is piped through. */
const filtersAfter = (segments: Segment[], from: number): Segment[] => {
  const rest = segments.slice(from)
  return rest.slice(1, rest.findIndex(one => one.after !== '|') + 1)
}

/** Whether the command may end cleanly though the segment at `at` did not. Only its own list counts, and that of each group around it. */
const hidesExit = (segments: Segment[], at: number) => {
  // One for each group open there: may what comes next be skipped, or its exit code turned around?
  const doubts = [false]
  for (const [n, { words, after }] of segments.slice(0, at + 1).entries()) {
    if (CLOSERS.has(words[0] ?? '') && doubts.length > 1) doubts.pop()
    for (const word of words.slice(0, words.length - bare(words).length + 1)) {
      if (word === '!') doubts[doubts.length - 1] = true
      if (OPENERS.has(word)) doubts.push(false)
    }
    if (n === at) break
    if (after === '||') doubts[doubts.length - 1] = true
    else if ((after === ';' || after === '&') && bare(words).length > 0) doubts[doubts.length - 1] = false
  }
  if (doubts.includes(true)) return true

  let depth = 0
  return segments.slice(at).some(({ words, after }, n, rest) => {
    const isClosing = n > 0 && CLOSERS.has(words[0] ?? '')
    const isAround = isClosing && depth === 0
    if (isAround && ![')', '}'].includes(words[0]!)) return true
    if (isClosing) depth = Math.max(0, depth - 1)
    else if (n > 0) depth += openedBy(words).length
    if (depth > 0) return false
    const isLast = after === ';' && CLOSERS.has(rest[n + 1]?.words[0] ?? '')
    return after === '||' || after === '&' || (after === '|' && (n === 0 || isAround)) || (after === ';' && !isLast)
  })
}

type TestRuns = NonNullable<Classified['test']>
const joined = (before: TestRuns | undefined, next: TestRuns): TestRuns =>
  before
    ? {
        runs: [...before.runs, ...next.runs],
        isRepeated: true,
        isExitMasked: before.isExitMasked || next.isExitMasked,
        ...((before.dropped || next.dropped) && { dropped: 'some' as const }),
        isListing: before.isListing || next.isListing,
        isAlone: false,
      }
    : next

/** Labels keep the order of the command's parts; a part no rule knows adds `unknown`. */
export const classify = (command: string): Classified => classifyParsed(parse(command))

const classifyParsed = (parsed: Parsed): Classified => {
  const { segments, isOpaque } = parsed
  const labels: Label[] = []
  let test: Classified['test']
  let isWrapping = false
  let mayDetach = segments.some(({ words, after }) => after === '&' || words.slice(0, words.length - unwrap(words).length).includes('nohup'))
  const logs = new Set<Segment>()
  // Said again after a test run: what follows the run may have changed what it tested.
  const add = (label: Label) => {
    const isSame = (one: Label | undefined) => JSON.stringify(one) === JSON.stringify(label)
    const from = Math.max(0, labels.findLastIndex(one => one.kind === 'test'))
    if (label.kind === 'test' ? !isSame(labels.at(-1)) : !labels.slice(from).some(isSame)) labels.push(label)
  }

  segments.forEach((segment, at) => {
    for (const inner of segment.inner.map(classifyParsed)) {
      // Reading inside another command only feeds it (`git commit -m "$(cat …)"`).
      inner.labels.filter(label => label.kind !== 'read' || bare(segment.words).every(isAssignment)).forEach(add)
      mayDetach ||= inner.mayDetach
      // Its output went to the command around it, and its exit code nowhere.
      if (inner.test) test = joined(test, { ...inner.test, isExitMasked: true, dropped: 'some', isAlone: false })
    }
    const words = unwrap(segment.words)
    const [program = ''] = words
    const line = words.join(' ')
    if (CLOSERS.has(program)) {
      if (segment.isWritingFile && !logs.has(segment)) add({ kind: 'did', text: '用指令寫了檔案' })
      return
    }
    if (program === '' && !segment.isWritingFile) return

    const named = byName(words)
    const runner = TESTS.find(one => one.command.test(named.join(' ')))
    if (runner && test && test.runs.length >= RUNS_READ) {
      add({ kind: 'test', outcome: 'unknown' })
      test = { ...test, isExitMasked: true, dropped: 'some' }
      return
    }
    if (runner) {
      const ends = endsAround(segments, at)
      const holders = [at, ...ends].map(from => segments[from]!)
      const piped = [at, ...ends].flatMap(from => filtersAfter(segments, from))
      const filters = piped.filter(one => one.outTo !== undefined || !['cat', 'tee'].includes(one.words[0] ?? ''))
      const isLost = holders.some(one => one.outTo !== undefined || (one.errTo !== undefined && runner.patterns.some(pattern => pattern.isErrorApart)))
      const dropped = isLost || filters.some(filter => filter.words[0] !== 'tail' || filter.outTo !== undefined) ? 'some' : filters.length > 0 ? { tail: Math.min(...filters.map(tailLines)) } : undefined
      const written = [...holders, ...piped].filter(one => one.isWritingFile || one.words[0] === 'tee')
      written.forEach(one => logs.add(one))
      // Its log is written while it runs. Named after the run, it would count as a change made after the test.
      if (written.length > 0) add({ kind: 'did', text: '用指令寫了檔案' })
      add({ kind: 'test', outcome: 'unknown' })
      test = joined(test, {
        runs: [runner.patterns],
        isRepeated: ends.some(from => segments[from]!.words[0] === 'done'),
        isExitMasked: hidesExit(segments, at),
        ...(dropped && { dropped }),
        isListing: runsNoTest(named),
        isAlone: segments.every((one, n) => n === at || (n < at ? SAFE_BEFORE : SAFE_AFTER).has(one.words[0] ?? '')),
      })
      return
    }

    if (logs.has(segment) && (program === 'tee' || READ_PROGRAMS.has(program))) return
    const isGitWork = program === 'git' && !isReadGit(words)
    if (segment.isWritingFile && !isGitWork && (READ_PROGRAMS.has(program) || program === '')) return add({ kind: 'did', text: '用指令寫了檔案' })
    if (program === 'git') {
      const git = gitCommand(words)
      return add(!isGitWork ? { kind: 'read' } : { kind: 'did', text: `執行了 git ${git[0] ?? ''}`, ...(MAY_TEST_GIT.test(git.join(' ')) && !skipsHooks(git) && { mayTest: true }), ...(KEEPS_FILES_GIT.has(git[0] ?? '') && { keepsFiles: true }) })
    }
    if (SETUP_PROGRAMS.has(program) || isActivation(words) || isProbe(words)) return
    if (isReadSegment({ ...segment, words })) return add({ kind: 'read' })
    const label = RULES.find(rule => rule.command.test(line))?.label ?? { kind: 'unknown' }
    add(label.kind === 'did' && MAY_TEST.test(line) ? { ...label, mayTest: true } : label)
    isWrapping ||= WRAPS.has(program)
  })
  isWrapping ||= labels.some(label => label.kind === 'unknown' || (label.kind === 'did' && label.mayTest))

  return {
    labels,
    isReadOnly: !isOpaque && segments.length > 0 && segments.every(one => one.after !== '&' && isReadSegment(one)),
    mayDetach,
    ...(test && { test: { ...test, ...(isWrapping && { isWrapperShared: true as const }) } }),
  }
}

/** Deletes files or a work tree and does nothing else, so a tree gone after it took no unseen work along. */
export const isOnlyRemoval = (command: string) =>
  everySegment(parse(command)).every(segment => {
    const words = bare(segment.words)
    const [program = '', ...args] = words
    if (segment.isWritingFile) return false
    if (program === 'git') return isReadGit(words) || ['worktree remove', 'worktree prune', 'branch -d', 'branch -D'].includes(gitCommand(words).slice(0, 2).join(' '))
    return ['rm', 'rmdir', 'cd', 'echo'].includes(program) || (program === '' && args.length === 0) || CLOSERS.has(program) || isReadSegment({ ...segment, words })
  })

export type CommandResult = {
  output: string
  hasFailed: boolean
  /** Interrupted, timed out or moved to the background: the exit code never came. */
  isUnfinished: boolean
}

const NAMES_KEPT = 20
const NAME_CHARS = 200
/** How runners name a failed test, each on a line of its own. */
const FAILED_NAMES = [
  /^[ \t]*✖ (?!failing tests:)(.+?)(?: \([\d.]+m?s\))?$/gm,
  /^[ \t]+● (?!Console$)(.+)$/gm,
  /^ FAIL  (.+ > .+)$/gm,
  /^FAILED (\S+::.+?)(?: - .*)?$/gm,
  /^\d+:\d+ (?:\+\d+ )?(?:~\d+ )?-\d+: (.+) \[E\]$/gm,
  /^[ \t]*--- FAIL: (\S+)/gm,
  /^test (.+) \.\.\. FAILED$/gm,
  /^Test Case '(.+)' failed \(/gm,
  /^\S+ Test (?!run |case )(.+) failed after /gm,
  /^(?:FAIL|ERROR): (\w+ \(.+\))$/gm,
]

export const failedNames = (output: string): string[] => {
  const names = FAILED_NAMES.flatMap(pattern => [...output.matchAll(pattern)].map(match => match[1]!.trim().slice(0, NAME_CHARS)))
  return [...new Set(names)].slice(0, NAMES_KEPT)
}

const failuresIn = ({ count, uncounted }: Pattern, output: string) =>
  !count || uncounted?.test(output) ? 0 : [...output.matchAll(count)].reduce((sum, [, failures = '1']) => sum + Number(failures), 0)

/** Every run shows a passed test. Of several, a run that may print any summary, or one not known here, cannot be told from the others. */
const isPassShown = (runs: TestRuns['runs'], output: string) =>
  [...new Set(runs)].every(patterns => {
    if (runs.length === 1) return patterns.some(pattern => pattern.passed.test(output))
    const [own] = patterns
    if (!own || patterns.length > 1) return false
    const needed = runs.filter(other => other[0] === own).length
    return [...output.matchAll(new RegExp(own.passed, 'gm'))].length >= needed && (needed === 1 || !own.isPerPackage)
  })

/** Passed is said only where a summary shows a passed test. */
export const testOutcome = ({ runs, isRepeated, isExitMasked, dropped, isListing, isAlone, isWrapperShared }: TestRuns, { output, hasFailed, isUnfinished }: CommandResult): { outcome: TestOutcome; failures?: number; isExitHidden?: true; isExitClean?: true } => {
  const own = !isRepeated && runs[0]!.length === 1 ? runs[0]![0] : undefined
  // Well under the lines `tail` keeps, it dropped none. The tool strips blank lines at both ends, hence the margin.
  const isCut = dropped === 'some' || (dropped !== undefined && output.trim().split('\n').length + BLANK_LINES >= dropped.tail)

  // Beside a clean exit code of its own, a test printed the wrapper's words.
  const isClean = !hasFailed && !isExitMasked && !isUnfinished
  const shown = [...new Set(runs.flat())].filter(pattern => pattern.failed.test(output) && !(isClean && pattern === WRAPPER))
  const broken = isWrapperShared ? shown.filter(pattern => pattern !== WRAPPER) : shown
  if (broken.length > 0) {
    const counts = broken.filter(pattern => pattern !== WRAPPER).map(pattern => failuresIn(pattern, output))
    const isShownWhole = !isCut || (own !== undefined && !own.isPerPackage && (own.allCounted?.test(output) ?? true))
    const isWhole = !isRepeated && !isUnfinished && counts.length > 0 && !counts.includes(0) && isShownWhole
    return { outcome: 'failed', ...(isWhole && { failures: counts.reduce((sum, count) => sum + count, 0) }) }
  }
  if (isUnfinished) return { outcome: 'unknown' }
  if (hasFailed) return { outcome: isAlone && !isExitMasked && !CD_FAILED.test(output) ? 'failed' : 'unknown' }
  if (isListing) return { outcome: 'unknown' }
  if (shown.length > 0) return { outcome: 'unknown' }
  if (isClean && runs.length === 1 && runs[0]!.length === 0) return { outcome: 'unknown', isExitClean: true }
  if (!isPassShown(runs, output)) return { outcome: 'unknown' }
  if (!isExitMasked) return { outcome: 'passed' }
  return !isCut || (dropped !== 'some' && own?.whole?.test(output)) ? { outcome: 'passed', isExitHidden: true } : { outcome: 'unknown' }
}

const SECRET_NAMES = new RegExp(
  `^(${[
    '\\.env.*',
    '.*\\.(env|pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|mobileprovision|tfvars|tfvars\\.json)',
    'id_(rsa|dsa|ecdsa|ed25519).*',
    '[._]netrc',
    '\\.dev\\.vars(\\..*)?',
    '\\.(npmrc|pypirc|pgpass|htpasswd|git-credentials|credentials|secrets?)',
    'key\\.properties',
    'credentials.*',
    '(aws|gcp|gcloud|google|azure)[-_.]credentials',
    'secrets\\..*',
    // Only with an ending that holds data: `user_credentials.dart` is source.
    '(.*credentials?|secret)\\.(json|ya?ml|toml|ini|cfg|conf|properties|txt|csv|xml|plist)',
    'client[-_]secret.*\\.json',
    'service[-_]?account.*\\.json',
  ].join('|')})$`,
  'is',
)

export const isSecret = (path: string) => SECRET_NAMES.test(path.split('/').at(-1) ?? '')

/** Code that reads the environment, which names no file. */
const ENV_IN_CODE = /(^|[^\w./-])(process|import\.meta|Deno|Bun)\.env$/
/** `row.env` and `e.key` read a field in code, and name a file elsewhere. */
const MAY_BE_FIELD = /^[\w$]+(\.[\w$]+)*\.(env|key)$/i
/** Inside quoted text or a heredoc: names in quotes of their own, redirected to or from, or given to `tee`. */
const NAMED_IN_TEXT = /(?:["'`]|(?:^|[^=])[<>]\s*|\btee (?:-a )?)([\w$]+(?:\.[\w$]+)+)(?![\w.])/g
/** A command that writes and names a secret file may carry its content (a heredoc, an echo). */
export const mayCarrySecret = (command: string) => {
  const segments = everySegment(parse(command))
  const args = new Set(segments.flatMap(one => one.words).filter(word => !/\s/.test(word)).flatMap(word => word.split(/[=:,]/)))
  const named = new Set([...command.matchAll(NAMED_IN_TEXT)].map(([, name]) => name!))
  if (segments.some(({ outTo = '', errTo = '' }) => isSecret(outTo) || isSecret(errTo))) return true
  return command
    .split(/(?:[\s'"`=:<>|;&()]|\\+(?=["'`]))+/)
    .some(word => word !== '' && isSecret(word) && !ENV_IN_CODE.test(word) && (!MAY_BE_FIELD.test(word) || args.has(word) || named.has(word)))
}
