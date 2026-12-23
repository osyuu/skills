import { expect, test } from 'claude-code/testing'

import type { Label } from '../../hooks/agent-watch/model'
import type { CommandResult } from '../../hooks/agent-watch/classify'
import { classify, isOnlyRemoval, isSecret, mayCarrySecret, testOutcome, failedNames } from '../../hooks/agent-watch/classify'

const words = (label: Label) => (label.kind === 'did' ? label.text : label.kind)
const labelsOf = (command: string) => classify(command).labels.map(words)

test('only commands made of read-only parts skip the checkpoint', () => {
  const skipped = [
    'ls -la',
    'grep -rn "a && b | c; rm x" lib',
    "rg 'x > y' src | head -20",
    'cat a.txt && git log --oneline -5; git diff HEAD~1',
    'find . -name "*.dart" 2>/dev/null | wc -l',
    'ls missing 2>&1',
    "sed -n '1,40p' a.txt",
    'git -C sub status',
  ]
  for (const command of skipped) expect([command, classify(command).isReadOnly]).toEqual([command, true])
})

test('anything that may write takes the checkpoint', () => {
  const checked = [
    'ls > out.txt',
    'cat a >> b',
    'echo x &> log',
    'ls | tee out.txt',
    'ls && rm a',
    'echo $(rm a)',
    'echo "$(rm a)"',
    'echo `rm a`',
    'cat <(rm a)',
    "cat <<'EOF'\nhi\nEOF",
    'cat a\nrm b',
    'find . -delete',
    'find . -exec rm {} +',
    'sort -o a a',
    "sed -i '' s/a/b/ a.txt",
    'git diff --output=x',
    'git branch new',
    'git commit -m x',
    'PAGER=evil git log',
    'ls &',
    'some-tool',
    '',
  ]
  for (const command of checked) expect([command, classify(command).isReadOnly]).toEqual([command, false])
})

test('quoted operators do not split a command, and heredoc text is not a command', () => {
  expect(labelsOf('grep "a && some-tool | b" x')).toEqual(['read'])
  expect(labelsOf("cat > a.txt <<'EOF'\nrm everything\nsome-tool\nEOF\ngit commit -m x")).toEqual(['用指令寫了檔案', '執行了 git commit'])
})

test('a part no rule knows is named beside the parts that are known', () => {
  expect(labelsOf('git commit -m x && some-tool --go')).toEqual(['執行了 git commit', 'unknown'])
  expect(labelsOf('some-tool')).toEqual(['unknown'])
  expect(labelsOf('./scripts/deploy.sh | tail -5')).toEqual(['unknown', 'read'])
})

test('a command may leave a process behind where it holds a `&` operator or nohup', () => {
  for (const command of ['sh serve.sh &', 'nohup sh serve.sh', 'env FOO=1 nohup sh serve.sh', 'cd app && sh serve.sh & kill $!', '(sh serve.sh &); ls', 'PID=$(sh serve.sh & echo $!)', 'cat <<EOF\n$(sh serve.sh &)\nEOF']) expect([command, classify(command).mayDetach]).toEqual([command, true])
  for (const command of ['sh a.sh && sh b.sh 2>&1', 'sh a.sh &> log', 'curl "x?a=1&b=2"', 'echo nohup', 'git commit -m "$(cat <<\'EOF\'\nR&D & more\nEOF\n)"', 'if (( n & 1 )); then echo odd; fi', '[[ $a == & ]]']) expect([command, classify(command).mayDetach]).toEqual([command, false])
})

test('a condition in [[ ]] or (( )) is one test, not commands split at its operators', () => {
  const known = [
    ['[[ -f a && -f b || $c > 1 ]] && ls', ['read']],
    ['[[ $a =~ ^(x|y)$ ]]; ls', ['read']],
    ['if [[ $a == "x" && ! -f b ]]\nthen ls; fi', ['read']],
    ['(( n & 1 )) && ls', ['read']],
    ['if (( n > 1 && n < 9 )); then ls; fi', ['read']],
    ['for (( i=0; i<3; i++ )); do ls; done', ['read']],
    ['[[ $(npm test) == ok ]] && ls', ['test', 'read']],
    ['(( $(npm test | wc -l) > 3 )) && ls', ['test', 'read']],
    ['((ls; rm a) && some-tool)', ['read', '刪了檔案', 'unknown']],
    ['echo [[ && rm a', ['刪了檔案']],
  ] as const
  for (const [command, labels] of known) expect([command, labelsOf(command)]).toEqual([command, [...labels]])
  expect(classify('[[ -f a && -f b ]] && cat a').isReadOnly).toBe(true)
  expect(classify('[[ -f a ]] && rm a').isReadOnly).toBe(false)
})

test('an escaped quote, or a heredoc the shell expands, hides no test run', () => {
  expect(labelsOf("git commit -m $'fix: don\\'t crash' && npm test")).toEqual(['執行了 git commit', 'test'])
  expect(labelsOf("git commit -m $'fix\\n\\nbody' && npm test -- 'a'")).toEqual(['執行了 git commit', 'test'])
  expect(labelsOf('cat > report.md <<EOF\nResult: "it\'s"\n$(npm test 2>&1)\nEOF\nrm a')).toEqual(['test', '用指令寫了檔案', '刪了檔案'])
  expect(labelsOf('cat <<-EOF | tee r.md\n\t`npm test`\n\tEOF')).toEqual(['test', 'read', '用指令寫了檔案'])
  for (const start of ["<<'EOF'", '<<"EOF"', '<<\\EOF']) expect([start, labelsOf(`cat > run.sh ${start}\n$(npm test)\n\`npm test\`\nEOF`)]).toEqual([start, ['用指令寫了檔案']])
  expect(labelsOf('cat > run.sh <<EOF\nnpm test\n\\$(npm test) \\`npm test\\` $((1 + 2)) $HOME\nEOF')).toEqual(['用指令寫了檔案'])
})

test('a git command that runs hooks may have run tests', () => {
  const mayTest = (command: string) => classify(command).labels.some(label => label.kind === 'did' && label.mayTest)
  for (const command of ['git commit -m "say -n"', 'git -c user.name=t commit -am x', 'git push > push.log 2>&1', 'git push -n', 'git merge -n x', 'git rebase main', 'git bisect run node --test']) expect([command, mayTest(command)]).toEqual([command, true])
  for (const command of ['docker build -t web .']) expect([command, mayTest(command)]).toEqual([command, true])
  for (const command of ['git commit --no-verify -m x', 'git commit -n -m x', 'git commit -anm x', 'git push --no-verify', 'git add -A', 'git bisect start', 'git checkout x', 'git commit-tree x', 'git log']) expect([command, mayTest(command)]).toEqual([command, false])
})

test('staging, committing and pushing are told from commands that change files', () => {
  const keeps = (command: string) => classify(command).labels.map(label => label.kind === 'did' && label.keepsFiles === true)
  expect(keeps('git add -A && git commit -m x && git push')).toEqual([true, true, true])
  for (const command of ['git checkout x', 'git stash', 'git merge x', 'git commit-tree x', 'rm a']) expect([command, keeps(command)]).toEqual([command, [false]])
})

test('what a substitution runs is named, and what cannot be seen into is unclassified', () => {
  expect(labelsOf('OUT=$(npm test 2>&1); echo "$OUT"')).toEqual(['test'])
  expect(labelsOf('echo "$(npm test 2>&1)"')).toEqual(['test'])
  expect(labelsOf('echo "`npm test`"')).toEqual(['test'])
  expect(labelsOf('x=$(rm -rf build)')).toEqual(['刪了檔案'])
  expect(labelsOf('export V=$(some-tool --go)')).toEqual(['unknown'])
  expect(labelsOf('source ./run_tests.sh')).toEqual(['unknown'])
  expect(labelsOf('source .venv/bin/activate && pytest')).toEqual(['test'])
  expect(labelsOf('n=$((1 + 2)); ls')).toEqual(['read'])
})

test('an apostrophe or a bracket in a heredoc message hides nothing after it', () => {
  for (const text of ["don't crash", 'close ) this', 'open ( this']) {
    expect([text, labelsOf(`git commit -m "$(cat <<'EOF'\nfix: ${text}\nEOF\n)" && npm test -- 'login'`)]).toEqual([text, ['執行了 git commit', 'test']])
  }
})

test('the first command of a function or of a case is named', () => {
  expect(labelsOf('f() { rm a; }')).toEqual(['unknown', '刪了檔案'])
  expect(labelsOf('case $x in a) npm test;; esac')).toEqual(['unknown', 'test'])
})

test('a step repeated after a test run is named again', () => {
  expect(labelsOf('rm a && npm test && rm b')).toEqual(['刪了檔案', 'test', '刪了檔案'])
  expect(labelsOf('rm a && rm b')).toEqual(['刪了檔案'])
  expect(labelsOf('npm test; rm a; npm test')).toEqual(['test', '刪了檔案', 'test'])
})

test('a command that only deletes is told from one that did work first', () => {
  for (const command of ['git worktree remove ../x && git branch -D y', 'rm -rf ../x', '(cd .. && rm -rf x)']) expect([command, isOnlyRemoval(command)]).toEqual([command, true])
  for (const command of ['sh gen.sh && git worktree remove .', 'git worktree remove $(sh gen.sh)', 'echo x > a && rm -rf ../x', 'git commit -am x && git worktree remove .', '(rm -rf ../x; sh gen.sh)', '(rm -rf ../x) > a']) expect([command, isOnlyRemoval(command)]).toEqual([command, false])
})

const BY_SUMMARY = { outcome: 'passed', isExitHidden: true } as const
const outcomeOf = (command: string, result: Partial<CommandResult>) =>
  testOutcome(classify(command).test!, { output: '', hasFailed: false, isUnfinished: false, ...result })

const ENDED_CLEANLY = { outcome: 'unknown', isExitClean: true } as const

const said = (command: string, result: Partial<CommandResult>) => {
  const { outcome, isExitHidden } = outcomeOf(command, result)
  return isExitHidden ? `${outcome} by summary` : outcome
}

const XCTEST_FAIL = `Test Case '-[LTests.ATests testBad]' started.
/x/Tests/LTests/a.swift:3: error: -[LTests.ATests testBad] : failed
Test Case '-[LTests.ATests testBad]' failed (0.526 seconds).
Test Case '-[LTests.ATests testTwice]' started.
/x/Tests/LTests/a.swift:3: error: -[LTests.ATests testTwice] : XCTAssertEqual failed: ("1") is not equal to ("2")
/x/Tests/LTests/a.swift:3: error: -[LTests.ATests testTwice] : XCTAssertEqual failed: ("1") is not equal to ("3")
Test Case '-[LTests.ATests testTwice]' failed (0.000 seconds).
Test Suite 'ATests' failed at 2026-12-23 09:11:29.464.
\t Executed 3 tests, with 3 failures (0 unexpected) in 0.527 (0.527) seconds
Test Suite 'All tests' failed at 2026-12-23 09:11:29.464.
\t Executed 3 tests, with 3 failures (0 unexpected) in 0.527 (0.529) seconds`

test('each known runner says failed and passed in its own words', () => {
  const runs = [
    ['flutter test', '00:03 +5 -2: Some tests failed.', 2, '00:03 +7: All tests passed!'],
    ['fvm flutter test', '00:01 +0 -1: a [E]\n00:03 +5 -2: b [E]\n00:03 +5 -2: Some tests failed.', 2, '00:03 +7: All tests passed!'],
    ['uv run pytest', '=== 3 failed, 4 passed in 0.12s ===', 3, '=== 7 passed in 0.12s ==='],
    ['python3 -m unittest test_calc', 'Ran 3 tests in 0.001s\n\nFAILED (failures=2)', 2, 'Ran 3 tests in 0.001s\n\nOK'],
    ['npx jest', 'Tests:       1 failed, 4 passed, 5 total', 1, 'Tests:       5 passed, 5 total'],
    ['npx vitest run', '      Tests  2 failed | 3 passed (5)', 2, '      Tests  5 passed (5)'],
    ['swift test', XCTEST_FAIL, 2, "Test Suite 'All tests' passed at 2026-12-22 18:21:28.259.\n\t Executed 5 tests, with 0 failures (0 unexpected) in 0.1 (0.1) seconds"],
    ['cargo test', 'test result: FAILED. 4 passed; 1 failed; 0 ignored', 1, 'test result: ok. 5 passed; 0 failed; 0 ignored'],
    ['go test ./...', '--- FAIL: TestA (0.00s)\nFAIL\tpkg\t0.1s', 1, 'ok  \tpkg\t0.1s'],
  ] as const
  for (const [command, failed, failures, passed] of runs) {
    expect([command, outcomeOf(command, { output: failed })]).toEqual([command, { outcome: 'failed', failures }])
    expect([command, outcomeOf(command, { output: passed })]).toEqual([command, { outcome: 'passed' }])
  }
})

test('a known runner is recognised however it is started', () => {
  const direct = ['.venv/bin/pytest -q', '/x/venv/bin/python -m pytest', 'python3.11 -m pytest', 'uv run --no-project pytest', 'uv run --with pytest pytest -q', 'poetry run pytest']
  const js = ['./node_modules/.bin/jest', 'node node_modules/jest/bin/jest.js', 'node --experimental-vm-modules node_modules/.bin/vitest run', 'npx --yes jest', 'pnpm exec vitest run', 'npm --prefix web exec jest', 'npm exec jest -- --ci']
  const scripts = ['yarn jest', 'pnpm vitest run', 'bun run jest', 'pnpm --filter web exec jest', 'pnpm -r exec jest', 'pnpm --filter web test', 'npm --prefix web test', 'npm --prefix . test', 'npm -w web test', 'pnpm -w test', 'yarn workspace web test', 'yarn --cwd web run test']
  for (const command of direct) expect([command, labelsOf(command), said(command, { output: '1 passed in 0.01s' })]).toEqual([command, ['test'], 'passed'])
  for (const command of [...js, ...scripts]) expect([command, labelsOf(command), said(command, { output: JEST_PASS }), said(command, { output: JEST_FAIL })]).toEqual([command, ['test'], 'passed', 'failed'])
  // The name of a script proves nothing.
  for (const command of scripts) expect([command, said(command, { output: 'done' })]).toEqual([command, 'unknown'])
  // One package's summary does not speak for the others.
  expect([said('pnpm -r exec jest 2>&1 | tail -5', { output: JEST_PASS }), said('pnpm exec jest 2>&1 | tail -5', { output: JEST_PASS })]).toEqual(['unknown', 'passed by summary'])
  expect(labelsOf('npm --prefix web install')).toEqual(['處理了套件'])
  expect(labelsOf('pnpm exec tsc --noEmit')).toEqual(['跑了靜態檢查'])
  for (const command of ['./jest.sh', 'scripts/pytest-all', './ctest_run.sh', './test', './install', 'npx --version', 'uv run --help', 'npm --version', 'bun --filter web test', 'node jest.js']) expect([command, labelsOf(command)]).toEqual([command, ['unknown']])
})

test('playwright is read by its summary', () => {
  const pass = '\nRunning 1 test using 1 worker\n\n  ✓  1 a.spec.js:2:1 › ok (2ms)\n\n  1 passed (247ms)\n'
  const fail = '    Error Context: test-results/a-bad/error-context.md\n\n  1 failed\n    a.spec.js:3:1 › bad ────────────\n  1 skipped\n  1 passed (279ms)\n'
  const skip = '\nRunning 1 test using 1 worker\n\n  -  1 a.spec.js:4:6 › later\n\n  1 skipped\n'
  expect(outcomeOf('npx playwright test', { output: pass })).toEqual({ outcome: 'passed' })
  expect(outcomeOf('npm test', { output: pass })).toEqual({ outcome: 'passed' })
  expect(outcomeOf('npx playwright test', { output: skip })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npx playwright test 2>&1 | tail -40', { output: fail })).toEqual({ outcome: 'failed', failures: 1 })
  expect(outcomeOf('npx playwright test 2>&1 | tail -1', { output: '  1 passed (279ms)' })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npx playwright test; ls', { output: `${pass}  1 error was not a part of any test, see above for details` })).toEqual({ outcome: 'failed' })
})

test('a masked exit code alone never makes a test run pass', () => {
  for (const command of ['npm test | tail -3', 'npm test || true', 'npm test; echo done', 'npm test | grep ok', 'npm test &', 'false || npm test', 'if npm test\nthen echo ok\nfi']) {
    expect([command, outcomeOf(command, { output: 'something ran' })]).toEqual([command, { outcome: 'unknown' }])
  }
})

test('the exit code is that of the last list, so what ran before it, or only after a pass, hides nothing', () => {
  const PASS = 'Tests:       1 passed, 1 total'
  for (const command of ['cd app || exit 1; npx jest', 'cd app || exit 1\nnpx jest', 'cd app || cd lib; npx jest', '! ls x; npx jest', 'npx jest && { echo ok; git status --short | head -2; }', 'npx jest && git status | head -2', '(ls || true; npx jest)', 'cd app && (ls; npx jest) && ls']) {
    expect([command, outcomeOf(command, { output: PASS })]).toEqual([command, { outcome: 'passed' }])
  }
  for (const command of ['ls || npx jest', '(ls || npx jest)', 'npx jest && ls || true', '! npx jest', '! (npx jest && ls)', 'npx jest && ls; ls', '(npx jest && ls) | cat', 'npx jest && ls &', '(npx jest; ls) && ls', 'ls || (ls; npx jest)']) {
    expect([command, outcomeOf(command, { output: PASS })]).toEqual([command, BY_SUMMARY])
  }
  expect(outcomeOf('cd app || exit 1; npm test', { hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(labelsOf('cd app || exit 1; npm test')).toEqual(['test'])
})

test('several runs pass only where each one shows its own pass', () => {
  const pytest = '.                                                                        [100%]\n1 passed in 0.00s'
  const both = `${pytest}\n${JEST_PASS}`
  const runs = [
    ['pytest -q && npx jest', both, 'passed'],
    ['pytest -q; npx jest', both, 'passed by summary'],
    ['pytest -q && npx jest', pytest, 'unknown'],
    ['pytest -q && npx jest', JEST_PASS, 'unknown'],
    ['npx jest a && npx jest b', `${JEST_PASS}\n${JEST_PASS}`, 'passed'],
    ['npx jest a && npx jest b', `${JEST_SKIP}\n${JEST_PASS}`, 'unknown'],
    ['node --test a.mjs && node --test b.mjs', `${NODE_PASS}\n${NODE_PASS}`, 'passed'],
    ['node --test a.mjs && node --test b.mjs', NODE_PASS, 'unknown'],
    ['go test ./a && go test ./b', '?   \tx/a\t[no test files]\nok  \tx/b\t0.1s\nok  \tx/b/c\t0.1s', 'unknown'],
    ['pytest -q && npm run test:types', pytest, 'unknown'],
    ['pytest -q && rspec', pytest, 'unknown'],
    ['pytest -q | tail -3; npx jest | tail -5', both, 'unknown'],
    ['pytest -q && npx jest', `1 failed, 1 passed in 0.02s`, 'failed'],
  ] as const
  for (const [command, output, outcome] of runs) expect([command, output, said(command, { output })]).toEqual([command, output, outcome])
})

test('a number of failed tests is given only where it is the whole number', () => {
  const go = '--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/one (0.00s)\n        a_test.go:3: no\n    --- FAIL: TestA/two (0.00s)\n        a_test.go:3: no\n--- FAIL: TestB (0.00s)\n    a_test.go:4: no\nFAIL\nFAIL\tx/a\t0.352s\n--- FAIL: TestD (0.00s)\n    b_test.go:3: no\nFAIL\nFAIL\tx/b\t0.352s\nFAIL'
  const jest = (failed: number) => `Test Suites: 1 failed, 1 total\nTests:       ${failed} failed, ${failed} total\nSnapshots:   0 total\nTime:        0.096 s, estimated 1 s\nRan all test suites.`
  const cargo = 'test result: FAILED. 4 passed; 1 failed; 0 ignored\ntest result: FAILED. 0 passed; 2 failed; 0 ignored\nerror: 2 targets failed:'
  const testing = '✔ Test two() passed after 0.001 seconds.\n✘ Test one() recorded an issue at a.swift:4:20: Expectation failed: 1 == 2\n✘ Test one() recorded an issue at a.swift:4:37: Expectation failed: 1 == 3\n✘ Test one() failed after 0.001 seconds with 2 issues.\n✘ Test run with 2 tests in 0 suites failed after 0.001 seconds with 2 issues.'
  const runs = [
    ['npm test --workspaces', `${jest(5)}\n${jest(1)}`, 6],
    ['npm test --workspaces 2>&1 | tail -80', `${jest(5)}\n${jest(1)}`, 6],
    ['npm test --workspaces 2>&1 | tail -10', `${jest(5)}\n${jest(1)}`, undefined],
    ['npm test 2>&1 | grep Tests', jest(5), undefined],
    ['npx jest a.test.js; npx jest b.test.js', `${jest(3)}\n${jest(1)}`, undefined],
    ['for d in a b; do npx jest $d; done', `${jest(3)}\n${jest(1)}`, undefined],
    ['npx jest 2>&1 | tail -5', jest(3), 3],
    ['go test ./...', go, 3],
    ['go test ./... 2>&1 | tail -14', go, undefined],
    ['go test ./...', `${go}\nFAIL\tx/c [build failed]`, undefined],
    ['cargo test --no-fail-fast', cargo, 3],
    ['swift test', `${XCTEST_FAIL}\n${testing}`, 3],
    ['swift test', `${XCTEST_FAIL}\nerror: Exited with unexpected signal code 5`, undefined],
    ['pytest', '=== 1 failed, 2 passed, 1 error in 0.12s ===', undefined],
    ['python3 -m unittest', 'Ran 3 tests in 0.001s\n\nFAILED (failures=1, errors=1)', undefined],
    ['npm test', `${JEST_FAIL}\n# tests 2\n# pass  1\n# fail  1`, undefined],
  ] as const
  for (const [command, output, failures] of runs) expect([command, outcomeOf(command, { output, hasFailed: true })]).toEqual([command, { outcome: 'failed', ...(failures && { failures }) }])
  expect(outcomeOf('npx jest', { output: jest(1), isUnfinished: true })).toEqual({ outcome: 'failed' })
})

test('a suite that could not load, or a crash, leaves no whole number', () => {
  const jest = 'FAIL ./b.test.js\n  ● Test suite failed to run\n\n    Cannot find module \'./gone\' from \'b.test.js\'\n\nTest Suites: 2 failed, 2 total\nTests:       1 failed, 1 total\nSnapshots:   0 total\nTime:        0.4 s\nRan all test suites.'
  const twoSuites = jest.replace('Test suite failed to run', 'no').replace('1 failed, 1 total', '2 failed, 2 total')
  const vitest = ' Test Files  2 failed (2)\n      Tests  1 failed (1)\n\n⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  b.test.js [ b.test.js ]\nError: Cannot find module \'./gone.js\' imported from /x/b.test.js'
  const go = '--- FAIL: TestA (0.00s)\n    a_test.go:3: no\nFAIL\nFAIL\tx/a\t0.589s\n'
  const node = '✖ bad (0.702ms)\n✔ fine (0.091375ms)\nℹ tests 3\nℹ suites 0\nℹ pass 1\nℹ fail 2\nℹ cancelled 0\n'
  const runs = [
    ['npx jest', jest, undefined],
    ['npx jest 2>&1 | tail -5', jest.split('\n').slice(-5).join('\n'), undefined],
    ['npm test', jest, undefined],
    ['npx jest', twoSuites, 2],
    ['npx vitest run', vitest, undefined],
    ['npx vitest run', vitest.split('\n\n')[0]!, 1],
    ['npx vitest run', ' Test Files  1 failed (1)\n      Tests  1 failed (1)\n     Errors  1 error', undefined],
    ['go test ./...', `${go}panic: x\n\ngoroutine 21 [running]:\nFAIL\tx/b\t0.593s\nFAIL`, undefined],
    ['go test ./...', `${go}exit status 1\nFAIL\tx/b\t0.548s\nFAIL`, undefined],
    ['go test ./...', '--- FAIL: TestA (0.00s)\n    a_test.go:3: no\nfatal error: sync: unlock of unlocked mutex\n\ngoroutine 21 [running]:\nFAIL\tx/a\t0.581s\nFAIL', undefined],
    ['go test ./...', `FAIL\tx/0 [build failed]\n${go}FAIL`, undefined],
    ['go test ./...', `ok  \tx/0\t0.1s\n?   \tx/1\t[no test files]\n${go}ok  \tx/b\t0.1s\n${go}FAIL`, 2],
    ['node --test', `${node}\n✖ failing tests:\n\ntest at a.test.mjs:2:1\n✖ bad (0.702ms)\n\ntest at b.test.mjs:1:1\n✖ b.test.mjs (52.949875ms)\n  'test failed'`, undefined],
    ['node --test', `${node}\n✖ failing tests:\n\ntest at a.test.mjs:2:1\n✖ bad (0.702ms)`, 2],
    ['node --test 2>&1 | tail -13', `${node}\n✖ failing tests:\n\ntest at a.test.mjs:2:1\n✖ bad (0.702ms)`, 2],
    ['node --test 2>&1 | tail -5', 'ℹ fail 2\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 87.19075', undefined],
  ] as const
  for (const [command, output, failures] of runs) expect([command, output, outcomeOf(command, { output, hasFailed: !command.includes('tail') })]).toEqual([command, output, { outcome: 'failed', ...(failures && { failures }) }])
})

test('dart names its failing tests after its summary, so a cut output still shows a failure', () => {
  const cut = "Failing tests:\n  test/b_test.dart: c\n\nConsider enabling the flag chain-stack-traces to receive more detailed exceptions.\nFor example, 'dart test --chain-stack-traces'."
  for (const command of ['dart test 2>&1 | tail -5', 'very_good test 2>&1 | tail -5', 'npm test 2>&1 | tail -5']) expect([command, outcomeOf(command, { output: cut })]).toEqual([command, { outcome: 'failed' }])
})

test('a filter that could have dropped the failures leaves the outcome open', () => {
  expect(outcomeOf('npx jest | grep passed', { output: 'Tests:       5 passed, 5 total' })).toEqual({ outcome: 'unknown' })
})

test('a failed run whose failure was cut away or is worded otherwise never passes', () => {
  const runs = [
    ['npx jest 2>&1 | tail -4', 'Tests:       2 passed, 2 total\nSnapshots:   0 total', 'unknown'],
    ['npx vitest run 2>&1 | tail -4', '      Tests  1 passed (1)\n   Start at  17:27:37', 'unknown'],
    ['npx vitest run 2>&1 | tail -40', ' Test Files  1 passed (1)\n      Tests  1 passed (1)\n     Errors  1 error', 'failed'],
    ['cargo test --no-fail-fast 2>&1 | tail -12', 'test result: ok. 1 passed; 0 failed\n\nerror: 1 target failed:\n    `--lib`', 'failed'],
    ['cargo test 2>/dev/null | tail -3', 'test result: ok. 1 passed; 0 failed', 'unknown'],
    ['npm test --workspaces 2>&1 | tail -4', 'Test Suites: 1 passed, 1 total\nTests:       1 passed, 1 total\nSnapshots:   0 total\nTime: 1 s', 'unknown'],
    ['npm test 2>&1 | tail -12', 'npm error command failed\nTest Suites: 1 passed, 1 total\nTests:       1 passed, 1 total', 'failed'],
    ['go test ./... > o.log 2>&1; grep ok o.log', 'ok  \tx/a\t(cached)', 'unknown'],
    ['go test ./... > o.log 2>&1; head -1 o.log', 'ok  \tx/a\t(cached)', 'unknown'],
    ['OUT=$(go test ./... 2>&1); echo "$OUT" | grep ok', 'ok  \tx/a\t(cached)', 'unknown'],
  ] as const
  for (const [command, output, outcome] of runs) expect([command, outcomeOf(command, { output }).outcome]).toEqual([command, outcome])
})

test('a run whose summary is complete passes, behind tail too', () => {
  const runs = [
    ['npx jest 2>&1 | tail -5', 'Test Suites: 1 passed, 1 total\nTests:       2 passed, 2 total'],
    ['npx vitest run | tail -5', ' Test Files  1 passed (1)\n      Tests  1 passed (1)'],
    ['npx jest -t "prints --help text"', 'Tests:       1 passed, 1 total'],
    ['npm test', '✔ adds (0.4ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0'],
    ['uv run pytest | tail -1', '=== 7 passed in 0.12s ==='],
    ['node --test 2>&1 | tail -9', '✔ adds (0.4ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ cancelled 0'],
  ] as const
  for (const [command, output] of runs) expect([command, outcomeOf(command, { output })]).toEqual([command, command.includes('tail') ? BY_SUMMARY : { outcome: 'passed' }])
})

const NODE_PASS = '✔ adds (0.318208ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 91.448333'
const JEST_PASS = 'Test Suites: 1 passed, 1 total\nTests:       1 passed, 1 total\nSnapshots:   0 total\nTime:        0.22 s\nRan all test suites.'
const JEST_FAIL = JEST_PASS.replaceAll('1 passed', '1 failed')
const JEST_SKIP = 'Test Suites: 1 skipped, 0 of 1 total\nTests:       1 skipped, 1 total\nSnapshots:   0 total\nTime:        0.517 s, estimated 1 s\nRan all test suites with tests matching "typo".'

test('behind a package script, a failure any step prints wins', () => {
  for (const command of ['npm test', 'npm test 2>&1 | tail -60', 'npm test --workspaces 2>&1 | tail -80', 'make test; echo "exit $?"']) {
    for (const output of [`${NODE_PASS}\nFAIL ./ui.spec.js\n\n${JEST_FAIL}`, `${JEST_FAIL}\n\n${NODE_PASS}`]) {
      expect([command, outcomeOf(command, { output })]).toEqual([command, { outcome: 'failed', failures: 1 }])
    }
  }
  expect(outcomeOf('npm test', { output: `${JEST_PASS}\n=== 2 failed, 4 passed in 0.12s ===` })).toEqual({ outcome: 'failed', failures: 2 })
  // A runner with words of its own never fails by another's.
  expect(outcomeOf('git diff; claude plugin test .', { output: '+FAILED (failures=2)\n 85 pass\n 0 fail' })).toEqual({ outcome: 'passed' })
  // Names of passing tests, and tools that count to zero.
  for (const output of [`✔ gives up with 3 failures (0.3ms)\n✔ retries 1 failed job in 3s (0.1ms)\n${NODE_PASS}`, `Found 0 errors in 1.2s\n${JEST_PASS}`]) {
    expect([output, outcomeOf('npm test', { output })]).toEqual([output, { outcome: 'passed' }])
  }
})

test('a package manager or make that says a step failed is believed, behind such a wrapper only', () => {
  const runs = [
    ['pnpm test', '[ELIFECYCLE] Test failed. See above for more details.'],
    ['pnpm run test:all', '[ELIFECYCLE] Command failed with exit code 2.'],
    ['pnpm test', '\u2009ELIFECYCLE\u2009 Test failed. See above for more details.'],
    ['pnpm --filter b test', '/x/b:\n[ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] b@1.0.0 test: `jest && tsc`\nExit status 2'],
    ['yarn test', 'error Command failed with exit code 2.\ninfo Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.'],
    ['make test', 'make: *** [test] Error 2'],
    ['make test', 'make[1]: *** [Makefile:4: inner] Error 3\nmake: *** [Makefile:2: test] Error 2'],
  ] as const
  for (const [command, words] of runs) {
    for (const hidden of [`${command} 2>&1 | tail -40`, `${command}; echo "exit: $?"`]) {
      expect([hidden, words, outcomeOf(hidden, { output: `${JEST_PASS}\nsrc/a.ts(3,1): error TS2322\n${words}` })]).toEqual([hidden, words, { outcome: 'failed' }])
      expect([hidden, words, outcomeOf(hidden, { output: `${JEST_FAIL}\n${words}` })]).toEqual([hidden, words, { outcome: 'failed', failures: 1 }])
      expect([hidden, outcomeOf(hidden, { output: JEST_PASS })]).toEqual([hidden, BY_SUMMARY])
    }
    // Its own exit code is clean, so a test printed them.
    expect([command, outcomeOf(command, { output: `${words}\n${JEST_PASS}` })]).toEqual([command, { outcome: 'passed' }])
    expect([words, outcomeOf('npx jest; ls', { output: `${words}\n${JEST_PASS}` })]).toEqual([words, BY_SUMMARY])
  }
})

test('behind a package script, a hidden exit code leaves a pass to the summary, and to the whole output', () => {
  for (const command of ['npm test 2>&1 | tail -40', 'npm test; echo "exit $?"', 'npm run test 2>&1 | tee out.log', '(npm test; ls)', '(npm test) | cat', '{ npm test || true; }', '! npm test', 'if true; then npm test; fi']) {
    for (const output of [`${NODE_PASS}\nlint: 3 problems`, JEST_PASS]) expect([command, outcomeOf(command, { output })]).toEqual([command, BY_SUMMARY])
  }
  for (const command of ['npm test 2>&1 | tail -9', 'npm test | grep -v x', 'npm test 2>/dev/null | cat', 'npm test > out.log 2>&1; cat out.log']) expect([command, outcomeOf(command, { output: NODE_PASS })]).toEqual([command, { outcome: 'unknown' }])
  for (const command of ['npm test', 'cd app && npm test', '(cd app && npm test)', '{ cd app; npm test; } 2>&1', 'cd "$(git rev-parse --show-toplevel)" && npm test && echo done']) {
    for (const output of [NODE_PASS, JEST_PASS]) expect([command, outcomeOf(command, { output })]).toEqual([command, { outcome: 'passed' }])
  }
})

test('the name of a package script or of a make target proves no test ran', () => {
  const runs = [
    ['npm run test:types', '\n> p@1.0.0 test:types\n> tsc --noEmit x.ts\n'],
    ['make test-env', 'starting containers'],
    ['npm test -- -t typo > ../npm.log 2>&1 && echo done', 'done'],
    ['make test', '100% tests passed, 0 tests failed out of 3'],
    ['bun run test', '\n> lint\nok'],
  ] as const
  for (const [command, output] of runs) expect([command, outcomeOf(command, { output })]).toEqual([command, { outcome: 'unknown' }])
  expect(outcomeOf('npm run test:types', { output: 'x.ts(1,7): error TS2322', hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(outcomeOf('bun test', { output: ' 109 pass\n 0 fail\nRan 109 tests across 4 files. [3.64s]' })).toEqual({ outcome: 'passed' })
})

test('mocha and tape are read behind a package script', () => {
  const mocha = '\n> p@1.0.0 test\n> mocha a.test.js\n\n\n\n  adds\n    ✔ one\n    ✔ two\n    - three\n\n\n  2 passing (1ms)\n  1 pending\n'
  const failing = '\n\n  adds\n    ✔ one\n    1) two\n    2) t\n\n\n  1 passing (2ms)\n  2 failing\n\n  1) adds\n       two:'
  const tape = 'TAP version 13\n# adds\nok 1 should be strictly equal\n# adds2\nok 2 should be strictly equal\n\n1..2\n# tests 2\n# pass  2\n\n# ok\n'
  const tapeFail = 'TAP version 13\n# adds\nok 1 should be strictly equal\nnot ok 2 should be strictly equal\n  ---\n    operator: equal\n  ...\n\n1..2\n# tests 2\n# pass  1\n# fail  1\n'
  const runs = [
    [mocha, { outcome: 'passed' }],
    [failing, { outcome: 'failed', failures: 2 }],
    ['\n\n  0 passing (1ms)\n', { outcome: 'unknown' }],
    [tape, { outcome: 'passed' }],
    // tape counts assertions, not tests.
    [tapeFail, { outcome: 'failed' }],
    ['TAP version 13\n# SKIP a\n\n1..0\n# tests 0\n# pass  0\n\n# ok\n', { outcome: 'unknown' }],
  ] as const
  for (const [output, outcome] of runs) expect([output, outcomeOf('npm test', { output })]).toEqual([output, outcome])
})

test('a run that fails outside its tests does not pass behind a filter', () => {
  const jest = 'Jest: Coverage for lines (50%) does not meet "global" threshold (90%)'
  const table = '----------|---------|----------|---------|---------|-------------------'
  const pytest = 'FAIL Required test coverage of 90% not reached. Total coverage: 60.00%'
  const vitest = ' Test Files  1 passed (1)\n      Tests  1 passed (1)'
  const inner = "Test Suite 'ATests' passed at 2026-12-22 18:21:28.257.\n\t Executed 1 test, with 0 failures (0 unexpected) in 0.001 (0.001) seconds"
  const crash = `${inner}\nTest Suite 'BTests' started at 2026-12-22 18:21:28.257.\nTest Case '-[LTests.BTests testCrash]' started.\nSwift/ContiguousArrayBuffer.swift:695: Fatal error: Index out of range`
  const runs = [
    ['npx jest --coverage 2>&1 | tail -30', `${table}\n${jest}\n${JEST_PASS}`, 'failed'],
    ['npx jest --coverage 2>&1 | tail -5', JEST_PASS, 'passed by summary'],
    ['npx jest --coverage 2>&1 | tail -7', `${table}\n${JEST_PASS}`, 'passed by summary'],
    ['npx vitest run --coverage; echo done', `${vitest}\ndone\n\nERROR: Coverage for lines (50%) does not meet global threshold (90%)`, 'failed'],
    ['npx jest 2>&1 | tail -40', `${JEST_PASS}\nError: Jest: Got error running globalTeardown - /x/td.js, reason: db container did not stop\n    at module.exports (/x/td.js:2:9)`, 'failed'],
    ['npx jest --coverage 2>&1 | tail -40', `Jest: Coverage data for ./src/old.js was not found.\n${JEST_PASS}`, 'failed'],
    ['npx vitest run 2>&1 | tail -40', `${vitest}\n\nerror during close Error: db did not stop\n    at Object.teardown (/x/gs.mjs:3:46)`, 'failed'],
    ['pytest 2>&1 | tail -5', '============================== 1 passed in 0.13s ===============================\n!!!!!!!!!!!!!!!!!! _pytest.outcomes.Exit: database went away !!!!!!!!!!!!!!!!!!!', 'failed'],
    ['npx vitest run --coverage 2>/dev/null | tail -40', vitest, 'unknown'],
    ['pytest --cov=a --cov-fail-under=90 2>&1 | tail -3', `TOTAL       5      2    60%\n${pytest}\n============================== 1 passed in 0.03s ===============================`, 'failed'],
    ['pytest -q --cov=a --cov-fail-under=90 | tail -1', '1 passed in 0.01s', 'passed by summary'],
    ['pytest -q --cov=a --cov-fail-under=30 | tail -2', 'Required test coverage of 30% reached. Total coverage: 60.00%\n1 passed in 0.01s', 'passed by summary'],
    ['pytest 2>/dev/null | tail -5', '=== 7 passed in 0.12s ===', 'passed by summary'],
    ['node --test --experimental-test-coverage --test-coverage-lines=95 2>&1 | tail -40', `${NODE_PASS}\nℹ Error: 55.56% line coverage does not meet threshold of 95%.\nℹ start of coverage report`, 'failed'],
    ['node --test --experimental-test-coverage 2>&1 | tail -40', `${NODE_PASS}\nℹ start of coverage report`, 'passed by summary'],
    ['very_good test --min-coverage 100 2>&1 | tail -5', '00:03 +7: All tests passed!\nExpected coverage >= 100.00% but actual is 62.50%.', 'failed'],
    ['flutter test --coverage 2>/dev/null | tail -1', '00:03 +7: All tests passed!', 'passed by summary'],
    ['swift test 2>&1 | tail -60', `${crash}\n✔ Test run with 0 tests in 0 suites passed after 0.001 seconds.\nNote: Some test targets reported failures:\n  - LTests (XCTest)`, 'failed'],
    ['swift test 2>&1 | grep -v Note | tail -60', crash, 'unknown'],
    ['swift test 2>&1 | tail -60', crash, 'unknown'],
    ['swift test 2>&1 | tail -60', `${crash}\nerror: Exited with unexpected signal code 5`, 'failed'],
    ['xcodebuild test -scheme L | tail -60', `${crash}\n\nRestarting after unexpected exit, crash, or test timeout; summary will include totals from previous launches.\n\nTest Suite 'Selected tests' passed at 2026-12-22 18:22:57.577.\n\t Executed 1 test, with 0 failures (0 unexpected) in 0.000 (0.002) seconds`, 'failed'],
    ['swift test 2>&1 | tail -60', `${inner}\nTest Suite 'All tests' passed at 2026-12-22 18:21:28.259.\n\t Executed 2 tests, with 1 test skipped and 0 failures (0 unexpected) in 0.002 (0.005) seconds\n✔ Test run with 0 tests in 0 suites passed after 0.001 seconds.`, 'passed by summary'],
    ['swift test --filter ATests 2>&1 | tail -60', `${inner}\nTest Suite 'Selected tests' passed at 2026-12-22 18:22:35.390.\n\t Executed 1 test, with 0 failures (0 unexpected) in 0.001 (0.004) seconds`, 'passed by summary'],
    ['swift test 2>&1 | tail -60', "Test Suite 'All tests' passed at 2026-12-22 18:22:12.554.\n\t Executed 0 tests, with 0 failures (0 unexpected) in 0.000 (0.002) seconds\n◇ Test one() started.\n✔ Test one() passed after 0.001 seconds.\n✔ Test run with 1 test in 0 suites passed after 0.001 seconds.", 'passed by summary'],
    ['xcodebuild test -scheme L | tail -5', '\n** TEST SUCCEEDED **\n\nTesting started', 'passed by summary'],
  ] as const
  for (const [command, output, outcome] of runs) expect([command, output, said(command, { output })]).toEqual([command, output, outcome])
})

test('a filter on the group around a test is a filter on the test', () => {
  const runs = [
    ['(cd app && npx jest) 2>&1 | tail -4', 'Tests:       1 passed, 1 total\nSnapshots:   0 total\nTime:        0.2 s\nRan all test suites.', 'unknown'],
    ['{ cd app; npx jest; } 2>&1 | tail -4', 'Tests:       1 passed, 1 total\nSnapshots:   0 total\nTime:        0.2 s\nRan all test suites.', 'unknown'],
    ['( { cd app; npx jest; } ) 2>&1 | grep passed', JEST_PASS, 'unknown'],
    ['if true; then npx jest; fi | head -3', JEST_PASS, 'unknown'],
    ['(cd g && go test ./...) 2>&1 | grep ok', 'ok  \tx/a\t0.1s', 'unknown'],
    ['(cd g && go test ./...) > o.log 2>&1; grep ok o.log', 'ok  \tx/a\t0.1s', 'unknown'],
    ['for d in app lib; do npx jest --rootDir $d; done 2>&1 | tail -5', JEST_PASS, 'unknown'],
    ['npx jest 2>&1 | tee out.log > /dev/null; tail -4 out.log', 'Tests:       1 passed, 1 total', 'unknown'],
    ['go test ./... 2>&1 | cat > o.log; grep ok o.log', 'ok  \tx/a\t0.1s', 'unknown'],
    ['(cd app && npx jest) 2>&1 | tail -40', JEST_PASS, 'passed by summary'],
    ['(cd app && npx jest) 2>&1 | tail -5', JEST_PASS, 'passed by summary'],
    ['{ cd app; npx jest; } 2>&1', JEST_PASS, 'passed'],
    ['npx jest 2>&1 | tee out.log', JEST_PASS, 'passed by summary'],
    ['npx jest 2>&1; (ls | head -3) | grep x', JEST_PASS, 'passed by summary'],
    ['(ls | grep x); npx jest', JEST_PASS, 'passed'],
  ] as const
  for (const [command, output, outcome] of runs) expect([command, said(command, { output })]).toEqual([command, outcome])
})

test('a redirect on a group or a loop is a write after the test before it', () => {
  for (const group of ['{ echo a; echo b; }', '(echo a; echo b)', 'for i in 1 2; do echo $i; done']) {
    expect([group, labelsOf(`node --test && ${group} > main.txt`)]).toEqual([group, ['test', '用指令寫了檔案']])
    expect([group, labelsOf(`node --test && ${group} 2>&1`)]).toEqual([group, ['test']])
  }
  expect(labelsOf('(cd app && npx jest) > out.log 2>&1')).toEqual(labelsOf('npx jest > out.log 2>&1'))
})

test("a test's own log is written while it runs, not after it", () => {
  for (const command of ['node --test 2>&1 | tee out.log', 'node --test > out.log 2>&1', '(cd app && npx jest) 2>&1 | tee out.log', '{ npx jest; echo done; } > out.log', 'npx jest 2>&1 | tail -5 > out.log', 'npx jest | tee out.log | tail -5']) {
    const labels = labelsOf(command)
    expect([command, labels.filter(label => label === '用指令寫了檔案').length, labels.indexOf('用指令寫了檔案') < labels.indexOf('test')]).toEqual([command, 1, true])
  }
  expect(labelsOf('node --test > /dev/null')).toEqual(['test'])
  expect(labelsOf('node --test && ls | tee files.txt')).toEqual(['test', 'read', '用指令寫了檔案'])
  expect(labelsOf('node --test | tee out.log; rm a')).toEqual(['用指令寫了檔案', 'test', '刪了檔案'])
})

test('a run that executed no test does not pass', () => {
  const runs = [
    ['npm test -- -t typo', `> test\n> jest -t typo\n\n\n${JEST_SKIP}`],
    ['npm test -- -t typo', '> test\n> vitest run -t typo\n\n\n Test Files  1 skipped (1)\n      Tests  1 skipped (1)\n   Start at  18:14:19'],
    ['npx jest -t typo', JEST_SKIP],
    ['make test', "make: Nothing to be done for `test'."],
    ['make test', "make: 'test' is up to date."],
    ['make test', '=== 2 skipped in 0.01s ==='],
    ['npm test', 'TAP version 13\n# Subtest: adds\nok 1 - adds # SKIP\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 1'],
    ['python3 -m unittest', 'ss\n----------------------------------------------------------------------\nRan 2 tests in 0.000s\n\nOK (skipped=2)'],
    ['swift test', '➜ Test laterOne() skipped: "later"\n✔ Test run with 1 test in 0 suites passed after 0.001 seconds.'],
    ['swift test', "Test Suite 'All tests' passed at 2026-12-22 18:21:28.259.\n\t Executed 1 test, with 1 test skipped and 0 failures (0 unexpected) in 0.002 (0.003) seconds"],
    ['go test -run Typo ./...', 'ok  \tx\t0.354s [no tests to run]'],
    ['go test -list . ./...', 'TestA\nok  \tx\t0.354s'],
    ['node --test --test-name-pattern=typo a.test.mjs', '✔ a.test.mjs (121.4ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0'],
    ['node --test', 'ℹ tests 0\nℹ pass 0\nℹ fail 0'],
    ['npm test --if-present', '\n'],
    ['npm test', '> node --test\n\nℹ tests 0\nℹ pass 0\nℹ fail 0'],
    ['npm test -- --test-name-pattern=typo', '✔ a.test.mjs (121.4ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0'],
    ['npm test -- -g typo', '  0 passing (2ms)'],
    ['make -n test', 'npx jest'],
    ['./gradlew test -x test', 'BUILD SUCCESSFUL in 1s'],
    ['mvn test -DskipTests', 'Tests are skipped.'],
    ['npm test -- --listTests', '/x/a.test.js'],
    ['cargo test --no-run', '    Finished test profile\n  Executable unittests src/lib.rs'],
    ['pytest --collect-only -q', 'test_a.py::test_bad\n\n1 test collected in 0.01s'],
    ['npx jest --listTests', '/x/a.test.js'],
    ['npx vitest --version', 'vitest/5.1.2'],
    ['bun test', 'bun test v1.5.0 (9749a871a)\n\n 0 pass\n 1 skip\n 1 todo\n 0 fail\nRan 2 tests across 1 file. [3.00ms]'],
  ] as const
  for (const [command, output] of runs) expect([command, outcomeOf(command, { output })]).toEqual([command, { outcome: 'unknown' }])
})

test('a run that skipped some of its tests, or found part of the work done, still passes', () => {
  const runs = [
    ['npm test', `> jest\n\nTest Suites: 1 passed, 1 total\nTests:       1 skipped, 1 passed, 2 total`],
    ['python3 -m unittest', 'Ran 12 tests in 0.000s\n\nOK (skipped=1)'],
    ['make test', `make[1]: Nothing to be done for \`all'.\nmake[1]: \`libtool' is up to date.\n${NODE_PASS}`],
  ] as const
  for (const [command, output] of runs) expect([command, output, outcomeOf(command, { output })]).toEqual([command, output, { outcome: 'passed' }])
})

test('building the tests is no test run', () => {
  for (const command of ['./gradlew testClasses', './gradlew assembleAndroidTest', './gradlew :app:assembleDebugAndroidTest', 'mvn test-compile', './gradlew build -x test']) expect([command, classify(command).labels.some(label => label.kind === 'did' && label.mayTest) || outcomeOf(command, { output: 'BUILD SUCCESSFUL' }).outcome === 'unknown']).toEqual([command, true])
})

test('the clean exit of a runner whose summary is not known is no pass', () => {
  const runs = [
    ['rspec a_spec.rb', '1 example, 0 failures, 1 pending'],
    ['vendor/bin/phpunit --filter testNope', 'No tests executed!'],
    ['ctest -N', 'Test project /x/b\n  Test #1: ok\n\nTotal Tests: 1'],
    ['./gradlew :app:connectedAndroidTest', 'BUILD SUCCESSFUL in 3s'],
    ['mvn clean test', ''],
  ] as const
  for (const [command, output] of runs) {
    expect([command, outcomeOf(command, { output })]).toEqual([command, ENDED_CLEANLY])
    expect([command, outcomeOf(command, { output, hasFailed: true })]).toEqual([command, { outcome: 'failed' }])
    expect([command, outcomeOf(`${command} | tail -5`, { output })]).toEqual([command, { outcome: 'unknown' }])
  }
  expect(outcomeOf('vendor/bin/phpunit --list-tests', { output: 'Available test(s):\n - FooTest::testA' }).outcome).toBe('unknown')
})

test('bun and `claude plugin test` are read by their summary', () => {
  const pass = 'bun test v1.5.0 (9749a871a)\n\n 2 pass\n 0 fail\n 1 expect() calls\nRan 2 tests across 1 file. [55.00ms]'
  const fail = '(fail) bad [4.13ms]\n\n 1 pass\n 1 skip\n 1 fail\n 1 expect() calls\nRan 3 tests across 1 file. [8.00ms]'
  const load = "# Unhandled error between tests\n-------------------------------\nerror: Cannot find module './gone' from '/x/load.test.ts'\n-------------------------------\n\n\n 2 pass\n 1 fail\n 1 error\n 1 expect() calls\nRan 3 tests across 2 files. [6.00ms]"
  for (const command of ['bun test', 'claude plugin test .', 'npm test']) {
    expect([command, outcomeOf(command, { output: pass })]).toEqual([command, { outcome: 'passed' }])
    expect([command, outcomeOf(`${command} 2>&1 | tail -40`, { output: pass })]).toEqual([command, BY_SUMMARY])
    expect([command, outcomeOf(`${command} 2>&1 | tail -40`, { output: fail })]).toEqual([command, { outcome: 'failed', failures: 1 }])
    expect([command, outcomeOf(command, { output: load, hasFailed: true })]).toEqual([command, { outcome: 'failed' }])
  }
  // It quits in the middle of a test with a clean exit and no summary.
  expect(outcomeOf('bun test', { output: 'bun test v1.5.0 (9749a871a)' })).toEqual({ outcome: 'unknown' })
})

test("a wrapper's failure line that another command may have printed fails no test", () => {
  const pnpm = '[ELIFECYCLE] Command failed with exit code 1.'
  const make = 'make: *** [lint] Error 1'
  const yarn = 'error Command failed with exit code 1.'
  const runs = [
    ['pnpm test && pnpm lint', pnpm, true],
    ['make test && make lint', make, true],
    ['yarn test && yarn lint', yarn, true],
    ['pnpm lint 2>&1 | tail -20; pnpm test 2>&1 | tail -30', pnpm, false],
    ['npm ci; npm test | tail -30', 'npm error command failed', false],
    ['X=$(make lint 2>&1 | tee /dev/stderr); make test | tail -30', make, false],
  ] as const
  for (const [command, line, hasFailed] of runs) {
    expect([command, outcomeOf(command, { output: `${NODE_PASS}\n${line}`, hasFailed })]).toEqual([command, { outcome: 'unknown' }])
    expect([command, outcomeOf(command, { output: `${JEST_FAIL}\n${line}`, hasFailed }).outcome]).toEqual([command, 'failed'])
  }
  expect(outcomeOf('pnpm lint; pnpm test', { output: `${pnpm}\n${NODE_PASS}` })).toEqual({ outcome: 'passed' })
  for (const command of ['cd app && pnpm test 2>&1 | tail -40', 'rm -rf out; pnpm test 2>&1 | tee o.log; echo "exit $?"']) expect([command, outcomeOf(command, { output: `${NODE_PASS}\n${pnpm}` })]).toEqual([command, { outcome: 'failed' }])
})

test('a pinned version does not hide which runner it is', () => {
  for (const command of ['npx jest@29', 'npx vitest@latest run', 'npx --yes jest@29 --ci']) expect([command, said(command, { output: JEST_PASS }), said(command, { output: JEST_FAIL })]).toEqual([command, 'passed', 'failed'])
  expect(said('npx playwright@1.50 test', { output: '  1 failed\n' })).toBe('failed')
  expect(labelsOf('npx @acme/jest@29')).toEqual(['unknown'])
})

test('an exit code is taken for the test run only where it can be nothing else', () => {
  expect(outcomeOf('npm test', { hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(outcomeOf('cd app && npm test', { hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(outcomeOf('cd app && npm test', { hasFailed: true, output: 'cd: no such file: app' })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npm run build && npm test', { hasFailed: true })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npm test', { isUnfinished: true })).toEqual({ outcome: 'unknown' })
})

test('secret files are known by name, wherever they are', () => {
  for (const path of ['.env', 'a/.env.local', 'x/server.PEM', 'k.p8', 'id_ed25519', 'id_rsa.pub', '.npmrc', 'android/key.properties', 'credentials.json', 'secrets.yaml', 'odd\nname.key', 'id_ecdsa', 'id_dsa', 'prod.env', '.git-credentials', '.pgpass', '.pypirc', 'service-account.json', 'aws_credentials', 'gcp-credentials.json', '.claude/.credentials.json', 'application_default_credentials.json', 'client_secret.json', 'client_secret_12.apps.googleusercontent.com.json', 'secret.yaml', '.secrets', 'terraform.tfvars', '.dev.vars', 'worker/.dev.vars.staging', 'prod.auto.tfvars.json']) {
    expect([path, isSecret(path)]).toEqual([path, true])
  }
  for (const path of ['env.dart', 'keyboard.dart', 'secret_page.dart', 'monkey.txt', '.environment/readme.md', 'dev.vars.md', 'user_credentials.dart', 'secretary.ts', 'token_secret_view.swift', 'secret.dart', 'client_secret_view.tsx', 'tfvars.md']) expect([path, isSecret(path)]).toEqual([path, false])
  expect(mayCarrySecret('echo TOKEN=1 >.env')).toBe(true)
  expect(mayCarrySecret('echo "x" > "conf/server.key"')).toBe(true)
  expect(mayCarrySecret('git commit -m "fix env"')).toBe(false)
  expect(mayCarrySecret('git commit -m "fix: stop reading process.env"')).toBe(false)
  expect(mayCarrySecret('echo X=1 > prod.env')).toBe(true)
  expect(mayCarrySecret(`printf '{"k":"v"}' > gcp-credentials.json`)).toBe(true)
  expect(mayCarrySecret('git commit -m "fix: never log the secret. Rotate client secret"')).toBe(false)
  expect(mayCarrySecret('flutter test --name user_credentials')).toBe(false)
  for (const command of ['openssl genrsa -out server.key', 'echo x > server.key', 'echo x > "server.key"', 'echo x | tee server.key', 'tool --out=server.key', 'scp host:server.key x', "bash -c 'echo x > server.key'", "bash -c 'echo x | tee -a prod.env'", `python3 -c 'open("server.key", "w").write("x")'`, 'bash <<EOF\necho x >server.key\nEOF', 'echo x > .env', 'echo x > .dev.vars', 'echo x > "my server.key"']) expect([command, mayCarrySecret(command)]).toEqual([command, true])
  for (const command of [`node -e 'const m=[{key:1}];console.log(m.map(e=>e.key))' > o.txt`, "node <<'EOF' > o.txt\nrows.map(row => row.env)\nif (a.key) x = b.c.key\nEOF", `python3 -c "print(cfg.env)" > o.txt`, 'grep -rn process.env src > o.txt', 'git commit -m "fix: read e.key, not row.env"']) expect([command, mayCarrySecret(command)]).toEqual([command, false])
})

test('a secret name in escaped quotes is still a name', () => {
  for (const command of [String.raw`node -e "require('fs').writeFileSync(\"server.key\", 'x')"`, String.raw`bash -c "echo x > \"prod.env\""`, String.raw`bash -c "node -e \"f(\\\"server.key\\\")\""`]) expect([command, mayCarrySecret(command)]).toEqual([command, true])
  for (const command of [String.raw`node -e "f(\"x\", e.key)" > o.txt`, String.raw`node -e "f(\"\", cfg.env, \"\")" > o.txt`]) expect([command, mayCarrySecret(command)]).toEqual([command, false])
})

test('past the runs it reads one by one, a command passes no test', () => {
  const runs = (count: number) => Array.from({ length: count }, (_, n) => `npx jest a${n}`).join(' && ')
  expect(outcomeOf(runs(3), { output: `${JEST_PASS}\n`.repeat(3) })).toEqual({ outcome: 'passed' })
  expect(outcomeOf(runs(60), { output: `${JEST_PASS}\n`.repeat(60) })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf(runs(60), { output: JEST_FAIL })).toEqual({ outcome: 'failed' })
})

test('options between run and the script, and shell words, hide no test run', () => {
  const failed = { output: 'Tests:       1 failed, 1 total', hasFailed: true }
  for (const command of ['npm run test', 'npm run --silent test', 'npm run -w web test', 'npm -s run test', 'pnpm run --if-present test']) expect([command, outcomeOf(command, failed).outcome]).toEqual([command, 'failed'])
  for (const command of ['npm run', 'npm run --', 'npm run -s']) expect([command, classify(command).test]).toEqual([command, undefined])
  expect(classify('for i in 1 2; do npm test && break; done').labels.some(label => label.kind === 'unknown')).toBe(false)
})

test('failed tests are named as each runner names them', () => {
  const cases: [string, string[]][] = [
    ['✖ totals (0.9ms)\n✔ fine (0.1ms)\n  ✖ rejects (x) (1ms)\n✖ failing tests:\n✖ totals (0.9ms)', ['totals', 'rejects (x)']],
    ['  ● cart › totals\n  ● Console\n', ['cart › totals']],
    ['FAILED tests/test_a.py::test_x - assert 1 == 2', ['tests/test_a.py::test_x']],
    ['00:01 +3 -1: cart totals [E]\n00:01 +3 -1: Some tests failed.', ['cart totals']],
    ['--- FAIL: TestCart (0.00s)\nFAIL', ['TestCart']],
    ['test cart::totals ... FAILED\ntest a ... ok', ['cart::totals']],
    ["Test Case '-[Cart totals]' failed (0.1 seconds).", ['-[Cart totals]']],
    ['error: something else', []],
  ]
  for (const [output, names] of cases) expect(failedNames(output)).toEqual(names)
})
