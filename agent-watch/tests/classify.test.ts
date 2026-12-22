import { expect, test } from 'claude-code/testing'

import type { Label } from '../hooks/model'
import type { CommandResult } from '../hooks/classify'
import { classify, isSecret, mayCarrySecret, testOutcome } from '../hooks/classify'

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

test('a detached process is one with no known end', () => {
  expect(classify('sh serve.sh &').isDetached).toBe(true)
  expect(classify('nohup sh serve.sh').isDetached).toBe(true)
  expect(classify('sh a.sh & sh b.sh; wait').isDetached).toBe(false)
  expect(classify('sh a.sh && sh b.sh 2>&1').isDetached).toBe(false)
})

const outcomeOf = (command: string, result: Partial<CommandResult>) =>
  testOutcome(classify(command).test!, { output: '', hasFailed: false, isUnfinished: false, ...result })

test('each known runner says failed and passed in its own words', () => {
  const runs = [
    ['flutter test', '00:03 +5 -2: Some tests failed.', 2, '00:03 +7: All tests passed!'],
    ['fvm flutter test | tail -5', '00:03 +5 -2: Some tests failed.', 2, '00:03 +7: All tests passed!'],
    ['uv run pytest', '=== 3 failed, 4 passed in 0.12s ===', 3, '=== 7 passed in 0.12s ==='],
    ['python3 -m unittest test_calc', 'Ran 3 tests in 0.001s\n\nFAILED (failures=2, errors=1)', 2, 'Ran 3 tests in 0.001s\n\nOK'],
    ['npx jest', 'Tests:       1 failed, 4 passed, 5 total', 1, 'Tests:       5 passed, 5 total'],
    ['npx vitest run', '      Tests  2 failed | 3 passed (5)', 2, '      Tests  5 passed (5)'],
    ['swift test', 'Executed 5 tests, with 2 failures (0 unexpected) in 0.1 seconds', 2, 'Executed 5 tests, with 0 failures (0 unexpected) in 0.1 seconds'],
    ['cargo test', 'test result: FAILED. 4 passed; 1 failed; 0 ignored', 1, 'test result: ok. 5 passed; 0 failed; 0 ignored'],
    ['go test ./...', '--- FAIL: TestA (0.00s)\nFAIL\tpkg\t0.1s', 1, 'ok  \tpkg\t0.1s'],
  ] as const
  for (const [command, failed, failures, passed] of runs) {
    expect([command, outcomeOf(command, { output: failed })]).toEqual([command, { outcome: 'failed', failures }])
    expect([command, outcomeOf(command, { output: passed })]).toEqual([command, { outcome: 'passed' }])
  }
})

test('a masked exit code never makes a test run pass', () => {
  for (const command of ['npm test | tail -3', 'npm test || true', 'npm test; echo done', 'npm test | grep ok', 'npm test &', 'false || npm test', 'if npm test\nthen echo ok\nfi']) {
    expect([command, outcomeOf(command, { output: 'something ran' })]).toEqual([command, { outcome: 'unknown' }])
  }
})

test('a filter that could have dropped the failures leaves the outcome open', () => {
  expect(outcomeOf('npx jest | grep passed', { output: 'Tests:       5 passed, 5 total' })).toEqual({ outcome: 'unknown' })
})

test('an exit code is taken for the test run only where it can be nothing else', () => {
  expect(outcomeOf('npm test', { hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(outcomeOf('cd app && npm test', { hasFailed: true })).toEqual({ outcome: 'failed' })
  expect(outcomeOf('cd app && npm test', { hasFailed: true, output: 'cd: no such file: app' })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npm run build && npm test', { hasFailed: true })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npm test', {})).toEqual({ outcome: 'passed' })
  expect(outcomeOf('npm test', { output: 'No tests found' })).toEqual({ outcome: 'unknown' })
  expect(outcomeOf('npm test', { isUnfinished: true })).toEqual({ outcome: 'unknown' })
})

test('secret files are known by name, wherever they are', () => {
  for (const path of ['.env', 'a/.env.local', 'x/server.PEM', 'k.p8', 'id_ed25519', 'id_rsa.pub', '.npmrc', 'android/key.properties', 'credentials.json', 'secrets.yaml', 'odd\nname.key']) {
    expect([path, isSecret(path)]).toEqual([path, true])
  }
  for (const path of ['env.dart', 'keyboard.dart', 'secret_page.dart', 'monkey.txt', '.environment/readme.md']) expect([path, isSecret(path)]).toEqual([path, false])
  expect(mayCarrySecret('echo TOKEN=1 >.env')).toBe(true)
  expect(mayCarrySecret('echo "x" > "conf/server.key"')).toBe(true)
  expect(mayCarrySecret('git commit -m "fix env"')).toBe(false)
})
