import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import { createVitestRunner } from '../../../../.vowen/scripts/test-runner/run-and-report.mts'
import {
  failingTestsPath,
  readFailingScopes,
  recordFailingScope,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/failing-tests-ledger.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const RUN_AND_REPORT_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/test-runner/run-and-report.mts',
)

function makeFakeRepo(t: test.TestContext) {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'run-and-report-test-'))
  t.after(() => rmSync(repoRoot, { force: true, recursive: true }))

  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  const rootVitestConfig = path.join(configDir, 'vitest.config.mts')
  const runVitestScript = path.join(repoRoot, 'fake-run-vitest.mjs')

  writeFileSync(
    runVitestScript,
    `import { writeFileSync } from 'node:fs'

const mode = process.env.FAKE_MODE ?? 'pass'
const capturePath = process.env.FAKE_CAPTURE_PATH
if (capturePath) {
  writeFileSync(
    capturePath,
    JSON.stringify({
      argv: process.argv.slice(2),
      hasCoverage: Object.hasOwn(process.env, 'COVERAGE'),
      customEnv: process.env.CUSTOM_ENV,
      summaryPath: process.env.VOWEN_TEST_SUMMARY_PATH,
    }),
  )
}
if (mode === 'pass') {
  writeFileSync(
    process.env.VOWEN_TEST_SUMMARY_PATH,
    JSON.stringify({ failed: 0, passed: 2, total: 2 }),
  )
  process.exit(0)
}
if (mode === 'no-summary') {
  process.exit(0)
}
if (mode === 'all-skipped') {
  writeFileSync(
    process.env.VOWEN_TEST_SUMMARY_PATH,
    JSON.stringify({ failed: 0, passed: 0, total: 3 }),
  )
  process.exit(0)
}
if (mode === 'no-tests') {
  writeFileSync(
    process.env.VOWEN_TEST_SUMMARY_PATH,
    JSON.stringify({ failed: 0, passed: 0, total: 0 }),
  )
  process.exit(0)
}
if (mode === 'fail') {
  process.exit(1)
}
if (mode === 'exit-137') {
  process.exit(137)
}
if (mode === 'exit-143') {
  process.exit(143)
}
if (mode === 'signal') {
  process.kill(process.pid, 'SIGTERM')
}
if (mode === 'timeout') {
  setTimeout(() => {}, 10_000)
}
`,
  )

  return { configDir, repoRoot, rootVitestConfig, runVitestScript }
}

function createCollector() {
  const logs: string[] = []
  const warnings: string[] = []
  return {
    log: (msg: string) => logs.push(msg),
    logs,
    warn: (msg: string) => warnings.push(msg),
    warnings,
  }
}

test('runVitest forwards config, strips COVERAGE, resolves budgets, and clears failing scope on pass', t => {
  const { repoRoot, rootVitestConfig, runVitestScript } = makeFakeRepo(t)
  writeFileSync(rootVitestConfig, 'export default {}\n')
  const capturePath = path.join(repoRoot, 'capture.json')
  const ledgerDir = path.dirname(rootVitestConfig)
  recordFailingScope(ledgerDir, { key: 'a.test.mts', label: 'unit' })

  const collector = createCollector()
  const runVitest = createVitestRunner({
    capacityBudget: baseMs => ({
      baseMs,
      effectiveMs: baseMs,
      multiplier: 1.25,
      reason: 'ac',
      refused: false,
    }),
    log: collector.log,
    passthroughArgs: ['--reporter=dot'],
    rerunHint: 'pnpm test a.test.mts',
    rootVitestConfig,
    runVitestScript,
    stdio: 'pipe',
    useShell: false,
    warn: collector.warn,
  })

  const exitCode = withEnvSync(
    { CI: '1', COVERAGE: '1', VOWEN_LANE: 'fast', VOWEN_TEST_MEASURE: '' },
    () =>
      runVitest(['a.test.mts'], 'unit', {
        env: {
          COVERAGE: '1',
          CUSTOM_ENV: 'hello',
          FAKE_CAPTURE_PATH: capturePath,
          FAKE_MODE: 'pass',
        },
      }),
  )

  assert.equal(exitCode, 0)
  assert.deepEqual(readFailingScopes(ledgerDir), [])
  assert.deepEqual(collector.warnings, [])
  const captured = JSON.parse(readFileSync(capturePath, 'utf8')) as {
    argv: string[]
    customEnv: string
    hasCoverage: boolean
    summaryPath: string
  }
  assert.deepEqual(captured.argv, [
    'a.test.mts',
    '--reporter=dot',
    '--config',
    rootVitestConfig,
  ])
  assert.equal(captured.hasCoverage, false)
  assert.equal(captured.customEnv, 'hello')
  assert.ok(captured.summaryPath.includes('vowen-test-summary-'))
})

test('runVitest handles missing config, VOWEN_TEST_MEASURE, allSkipped, and noTestsMatched variants', t => {
  const { rootVitestConfig, runVitestScript } = makeFakeRepo(t)
  const collector = createCollector()
  const ledgerDir = path.dirname(rootVitestConfig)
  const runVitest = createVitestRunner({
    capacityBudget: baseMs => ({
      baseMs,
      effectiveMs: baseMs,
      multiplier: 1,
      reason: 'ci',
      refused: false,
    }),
    log: collector.log,
    rerunHint: 'pnpm test scope',
    rootVitestConfig,
    runVitestScript,
    stdio: 'pipe',
    useShell: false,
    warn: collector.warn,
  })

  const skipCode = withEnvSync({ VOWEN_TEST_MEASURE: '1' }, () =>
    runVitest(['b.test.mts'], 'skipped-scope', {
      env: { FAKE_MODE: 'all-skipped' },
    }),
  )
  assert.equal(skipCode, 0)
  assert.match(collector.warnings[0] ?? '', /Every matched test was skipped/)

  const zeroCode = withEnvSync({}, () =>
    runVitest(['c.test.mts'], 'empty-scope', {
      env: { FAKE_MODE: 'no-tests' },
    }),
  )
  assert.equal(zeroCode, 0)
  assert.match(collector.warnings[1] ?? '', /0 test files matched/)

  const darkCode = withEnvSync({}, () =>
    runVitest(['dark.test.mts'], 'dark-scope', {
      env: { FAKE_MODE: 'no-tests' },
      namedTestFiles: ['test/dark.test.mts'],
    }),
  )
  assert.equal(darkCode, 1)
  assert.match(collector.logs.at(-1) ?? '', /NONE were collected/)
  assert.deepEqual(readFailingScopes(ledgerDir), [
    { key: 'dark.test.mts', label: 'dark-scope' },
  ])
})

test('runVitest handles non-zero failures, interrupted codes, signals, and ETIMEDOUT', t => {
  const { rootVitestConfig, runVitestScript } = makeFakeRepo(t)
  const collector = createCollector()
  const ledgerDir = path.dirname(rootVitestConfig)
  const runVitest = createVitestRunner({
    log: collector.log,
    rerunHint: 'pnpm test scope',
    rootVitestConfig,
    runVitestScript,
    stdio: 'pipe',
    useShell: false,
    warn: collector.warn,
  })

  const failCode = withEnvSync({ CI: undefined, VOWEN_LANE: undefined }, () =>
    runVitest(['fail.test.mts'], 'fail-scope', { env: { FAKE_MODE: 'fail' } }),
  )
  assert.equal(failCode, 1)
  assert.equal(collector.logs.at(-1), 'Tests failed')
  assert.equal(readFailingScopes(ledgerDir).length, 1)

  const code137 = runVitest(['s137.test.mts'], 's137', {
    env: { FAKE_MODE: 'exit-137' },
  })
  assert.equal(code137, 137)
  assert.equal(
    collector.logs.at(-1),
    'Test execution was interrupted; no test verdict was recorded.',
  )

  const code143 = runVitest(['s143.test.mts'], 's143', {
    env: { FAKE_MODE: 'exit-143' },
  })
  assert.equal(code143, 143)

  const sigCode = runVitest(['sig.test.mts'], 'sig', {
    env: { FAKE_MODE: 'signal' },
  })
  assert.equal(sigCode, 128 + os.constants.signals.SIGTERM)

  const timedOutRunner = createVitestRunner({
    capacityBudget: () => ({
      baseMs: 100,
      effectiveMs: 80,
      multiplier: 1,
      reason: 'ac',
      refused: false,
    }),
    log: collector.log,
    rerunHint: 'pnpm test slow',
    rootVitestConfig,
    runVitestScript,
    stdio: 'pipe',
    useShell: false,
    warn: collector.warn,
  })
  const timeoutCode = timedOutRunner(['slow.test.mts'], 'slow', {
    env: { FAKE_MODE: 'timeout' },
  })
  assert.equal(timeoutCode, 1)
  assert.ok(
    collector.logs.some(line => line.includes('Tests OVER BUDGET: slow')),
  )
  assert.equal(collector.logs.at(-1), 'Tests failed')
  assert.ok(
    readFileSync(failingTestsPath(ledgerDir), 'utf8').includes('slow.test.mts'),
  )
})

test('runVitest logs All tests passed only when isAgent() is false', t => {
  const { repoRoot, rootVitestConfig, runVitestScript } = makeFakeRepo(t)
  const hookPath = path.join(repoRoot, 'agent-hook.mjs')
  const driverPath = path.join(repoRoot, 'driver.mts')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/env/agents.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function isAgent() {
            return process.env.TEST_IS_AGENT === '1'
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  writeFileSync(
    driverPath,
    `import { createVitestRunner } from ${JSON.stringify(RUN_AND_REPORT_PATH)}
const logs = []
const runVitest = createVitestRunner({
  log: msg => logs.push(msg),
  rerunHint: 'pnpm test',
  rootVitestConfig: ${JSON.stringify(rootVitestConfig)},
  runVitestScript: ${JSON.stringify(runVitestScript)},
  stdio: 'pipe',
  useShell: false,
  warn: msg => logs.push('WARN:' + msg),
})
const codeNoSummary = runVitest(['x.test.mts'], 'x', { env: { FAKE_MODE: 'no-summary' } })
const codePass = runVitest(['y.test.mts'], 'y', { env: { FAKE_MODE: 'pass' } })
process.stdout.write(JSON.stringify({ codeNoSummary, codePass, logs }))
`,
  )

  const humanRun = spawnSync(
    process.execPath,
    ['--import', hookPath, driverPath],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_IS_AGENT: '0' },
    },
  )
  assert.equal(humanRun.status, 0)
  assert.deepEqual(JSON.parse(humanRun.stdout), {
    codeNoSummary: 0,
    codePass: 0,
    logs: ['All tests passed', 'All tests passed'],
  })

  const agentRun = spawnSync(
    process.execPath,
    ['--import', hookPath, driverPath],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_IS_AGENT: '1' },
    },
  )
  assert.equal(agentRun.status, 0)
  assert.deepEqual(JSON.parse(agentRun.stdout), {
    codeNoSummary: 0,
    codePass: 0,
    logs: [],
  })
})
