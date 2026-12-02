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

import {
  buildSteps,
  computeForwardedArgs,
  ensureCheckCommandMetadata,
  isAdvisoryCheck,
  isForwardedArg,
  renderTimingSummary,
  resolveConcurrency,
  run,
  runPool,
  treeMutationDelta,
} from '../../../.vowen/scripts/check.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const CHECK_PATH = path.join(REPO_ROOT, '.vowen/scripts/check.mts')

function createCheckCliHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-cli-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const logPath = path.join(dir, 'events.jsonl')
  const gitCounterPath = path.join(dir, 'git-count.txt')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/checks/categories.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function log(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function parseCheckCategory(args) {
            const flag = args.find(arg => arg.startsWith('--category='))
            return flag ? flag.slice('--category='.length) : undefined
          }
          export function buildCategorySteps(category) {
            log({ kind: 'buildCategorySteps', category })
            return [
              async () => ({ label: 'cat:' + category, ms: 4, ok: true, output: '' }),
            ]
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/checks/steps.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function log(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export async function run(cmd, cmdArgs) {
            log({ kind: 'run', cmd, cmdArgs })
            return {
              label: cmdArgs[0] ?? cmd,
              ms: 5,
              ok: true,
              output: '',
            }
          }
          export function buildSteps(forwardedArgs) {
            log({ kind: 'buildSteps', forwardedArgs })
            const scenario = process.env.TEST_SCENARIO ?? 'all-pass'
            if (scenario === 'all-pass') {
              return [
                async () => ({ label: 'ok-step', ms: 12, ok: true, output: 'ok\\\\n' }),
                async () => ({ label: 'skip-rel', ms: 0, ok: true, output: '', skipped: true }),
                async () => ({
                  label: 'skip-adv',
                  ms: 0,
                  ok: true,
                  output: '',
                  skipped: true,
                  advisorySkipped: true,
                }),
                Object.assign(
                  async () => ({ label: 'ex-ok', ms: 3, ok: true, output: '' }),
                  { exclusive: true },
                ),
              ]
            }
            if (scenario === 'mixed-failures') {
              return [
                async () => ({ label: 'fail-main', ms: 10, ok: false, output: 'bad-no-nl' }),
                Object.assign(
                  async () => ({ label: 'fail-adv', ms: 7, ok: false, output: 'adv\\\\n' }),
                  { advisory: true },
                ),
                Object.assign(
                  async () => ({ label: 'ex-fail', ms: 4, ok: false, output: 'ex-bad\\\\n' }),
                  { exclusive: true },
                ),
                Object.assign(
                  async () => ({ label: 'ex-adv-fail', ms: 6, ok: false, output: 'ex-adv\\\\n' }),
                  { advisory: true, exclusive: true },
                ),
              ]
            }
            if (scenario === 'fix-mode') {
              return [
                Object.assign(
                  async () => {
                    log({ kind: 'fixStep', id: 'adv-fail' })
                    return { label: 'fix-adv', ms: 2, ok: false, output: 'adv-fix\\\\n' }
                  },
                  { advisory: true },
                ),
                async () => {
                  log({ kind: 'fixStep', id: 'ok' })
                  return { label: 'fix-ok', ms: 2, ok: true, output: 'fixed-no-nl' }
                },
                async () => {
                  log({ kind: 'fixStep', id: 'hard-fail' })
                  return { label: 'fix-fail', ms: 2, ok: false, output: 'fix-err\\\\n' }
                },
                async () => {
                  log({ kind: 'fixStep', id: 'after-fail' })
                  return { label: 'fix-after', ms: 2, ok: true, output: '' }
                },
              ]
            }
            return []
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/checks/repo.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function discoverRepoChecks() {
            const raw = process.env.TEST_REPO_CHECKS
            return raw ? JSON.parse(raw) : []
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/git/exec.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { readFileSync, writeFileSync } from 'node:fs'
          export function gitSync() {
            const counterPath = process.env.TEST_GIT_COUNTER
            const count = Number(readFileSync(counterPath, 'utf8') || '0')
            writeFileSync(counterPath, String(count + 1))
            if (count === 0) {
              const status = Number(process.env.TEST_GIT_BEFORE_STATUS ?? '0')
              const stdout = process.env.TEST_GIT_BEFORE_UNDEF === '1'
                ? undefined
                : (process.env.TEST_GIT_BEFORE_OUT ?? '')
              return { status, stdout }
            }
            const status = Number(process.env.TEST_GIT_AFTER_STATUS ?? '0')
            return { status, stdout: process.env.TEST_GIT_AFTER_OUT ?? '' }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/env/ci.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function isCI() {
            return process.env.TEST_IS_CI === '1'
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/debug/output.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function debugNs(ns, ...args) {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'debugNs', ns, args }) + '\\\\n',
            )
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/script-output.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info: msg => process.stdout.write(msg + '\\\\n'),
              log: msg => process.stdout.write(msg + '\\\\n'),
              warn: msg => process.stderr.write(msg + '\\\\n'),
              error: msg => process.stderr.write(msg + '\\\\n'),
              fail: msg => process.stderr.write(msg + '\\\\n'),
              write: chunk => process.stdout.write(chunk),
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/env/rewire.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function getEnvValue(key) {
            return process.env[key]
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runCli = (
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    writeFileSync(logPath, '')
    writeFileSync(gitCounterPath, '0')
    const baseEnv = { ...process.env }
    delete baseEnv['NODE_COMPILE_CACHE']
    delete baseEnv['VOWEN_CHECK_RELEASE']
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, CHECK_PATH, ...args],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: {
          ...baseEnv,
          TEST_GIT_COUNTER: gitCounterPath,
          TEST_LOG_PATH: logPath,
          ...envOverrides,
        },
      },
    )
    const content = readFileSync(logPath, 'utf8').trim()
    const events = content
      ? content
          .split('\n')
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
    return {
      events,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { runCli }
}

test('treeMutationDelta computes only new porcelain entries across line endings', () => {
  assert.deepEqual(
    treeMutationDelta(
      ' M a.mts\r\n?? b.mts\r\n',
      ' M a.mts\n?? b.mts\n M c.mts\n\n?? d.mts\r\n',
    ),
    [' M c.mts', '?? d.mts'],
  )
  assert.deepEqual(treeMutationDelta(' M a.mts\n', ' M a.mts\n'), [])
})

test('isForwardedArg and computeForwardedArgs filter lint-forwarded CLI flags', () => {
  assert.equal(isForwardedArg('--fix'), true)
  assert.equal(isForwardedArg('--quiet'), true)
  assert.equal(isForwardedArg('--all'), true)
  assert.equal(isForwardedArg('--staged'), true)
  assert.equal(isForwardedArg('--changed'), true)
  assert.equal(isForwardedArg('--modified'), true)
  assert.equal(isForwardedArg('--range=HEAD~1..HEAD'), true)
  assert.equal(isForwardedArg('src/file.mts'), true)
  assert.equal(isForwardedArg('--release'), false)
  assert.equal(isForwardedArg('--category=deps'), false)

  assert.deepEqual(
    computeForwardedArgs([
      '--release',
      '--all',
      '--fix',
      '--category=quality',
      '--range=a..b',
      'foo.mts',
    ]),
    ['--all', '--fix', '--range=a..b', 'foo.mts'],
  )
})

test('resolveConcurrency respects positive env override and bounds core fallback', () => {
  assert.equal(resolveConcurrency('3', 8), 3)
  assert.equal(resolveConcurrency('0', 1), 1)
  assert.equal(resolveConcurrency('-2', 2), 2)
  assert.equal(resolveConcurrency('invalid', 3), 2)
  assert.equal(resolveConcurrency(undefined, 8), 4)
  assert.equal(resolveConcurrency(undefined, 5), 4)
})

test('ensureCheckCommandMetadata handles absent generator, zero exit, and non-zero exit', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'check-meta-test-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  await ensureCheckCommandMetadata({ repoRoot: tmpDir })

  const genDir = path.join(tmpDir, 'scripts/repo/gen')
  mkdirSync(genDir, { recursive: true })
  const genFile = path.join(genDir, 'command-groups.mts')

  writeFileSync(
    genFile,
    `import { writeFileSync } from 'node:fs'
import path from 'node:path'
export function writeGeneratedCommandGroups(options) {
  writeFileSync(path.join(options.root, 'seen-root.txt'), options.root)
  return 0
}
`,
  )
  await ensureCheckCommandMetadata({ repoRoot: tmpDir })
  assert.equal(readFileSync(path.join(tmpDir, 'seen-root.txt'), 'utf8'), tmpDir)

  const failDir = mkdtempSync(path.join(os.tmpdir(), 'check-meta-fail-'))
  t.after(() => rmSync(failDir, { force: true, recursive: true }))
  mkdirSync(path.join(failDir, 'scripts/repo/gen'), { recursive: true })
  writeFileSync(
    path.join(failDir, 'scripts/repo/gen/command-groups.mts'),
    'export function writeGeneratedCommandGroups() { return 2 }\n',
  )
  await assert.rejects(
    ensureCheckCommandMetadata({ repoRoot: failDir }),
    /Command metadata generation failed\..*Saw exit 2/u,
  )
})

test('renderTimingSummary sorts timings slowest-first and sums subprocess ms', () => {
  const summary = renderTimingSummary([
    { label: 'fast.mts', ms: 120.4 },
    { label: 'slow.mts', ms: 1500.6 },
  ])
  assert.equal(
    summary,
    [
      '[check] per-check wall time (slowest first):',
      '    1501ms slow.mts',
      '     120ms fast.mts',
      '[check] 2 check(s), 1.6s of subprocess time',
    ].join('\n'),
  )
})

test('isAdvisoryCheck checks advisory flag and runPool bounds concurrency', async () => {
  const plainStep = async () => ({ label: 'a', ms: 0, ok: true, output: '' })
  const advisory = Object.assign(
    async () => ({ label: 'b', ms: 0, ok: true, output: '' }),
    { advisory: true },
  )
  assert.equal(isAdvisoryCheck(plainStep), false)
  assert.equal(isAdvisoryCheck(advisory), true)

  await runPool([], 3, async () => {
    assert.fail('empty pool should not invoke worker')
  })

  let inFlight = 0
  let maxInFlight = 0
  const seen: number[] = []
  await runPool([1, 2, 3, 4, 5], 2, async item => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise(resolve => setTimeout(resolve, 5))
    seen.push(item)
    inFlight -= 1
  })
  assert.equal(maxInFlight <= 2, true)
  assert.deepEqual(
    seen.toSorted((a, b) => a - b),
    [1, 2, 3, 4, 5],
  )
  assert.equal(typeof buildSteps, 'function')
  assert.equal(typeof run, 'function')
})

test('CLI supports --describe and --help without running checks', t => {
  const { runCli } = createCheckCliHarness(t)

  const described = runCli(['--describe'])
  assert.equal(described.status, 0)
  assert.match(described.stdout, /unified vowen correctness/u)
  assert.equal(described.events.length, 0)

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0)
  assert.match(helped.stdout, /Usage: pnpm run check/u)
  assert.equal(helped.events.length, 0)
})

test('CLI interactive read-only pool handles passing, skipped, and repo checks', t => {
  const { runCli } = createCheckCliHarness(t)
  const res = runCli(['--all'], {
    TEST_GIT_BEFORE_UNDEF: '1',
    TEST_REPO_CHECKS: JSON.stringify([
      'scripts/repo/check/github-settings-are-conformant.mts',
      'scripts/repo/check/dogfood-is-current.mts',
      'scripts/repo/check/scripts-have-unit-tests.mts',
      'scripts/repo/check/custom-check.mts',
    ]),
    TEST_SCENARIO: 'all-pass',
  })

  assert.equal(res.status, 0)
  assert.match(res.stdout, /ok\n/u)
  assert.match(res.stdout, /1 downstream advisory check\(s\) skipped in CI/u)
  assert.match(
    res.stdout,
    /3 release\/CI-only check\(s\) skipped on the interactive tier/u,
  )
  assert.equal(
    res.events.some(
      e =>
        e['kind'] === 'run' &&
        Array.isArray(e['cmdArgs']) &&
        e['cmdArgs'][0] === 'scripts/repo/check/custom-check.mts',
    ),
    true,
  )
  assert.equal(
    res.events.some(
      e =>
        e['kind'] === 'debugNs' &&
        Array.isArray(e['args']) &&
        typeof e['args'][0] === 'string' &&
        e['args'][0].includes('checks passed'),
    ),
    true,
  )
})

test('CLI release/CI mode reports regular, exclusive, advisory failures and tree mutations', t => {
  const { runCli } = createCheckCliHarness(t)
  const res = runCli(['--release'], {
    NODE_COMPILE_CACHE: '/tmp/existing-cache',
    TEST_GIT_AFTER_OUT: ' M clean.mts\n M mutated.mts\n',
    TEST_GIT_BEFORE_OUT: ' M clean.mts\n',
    TEST_IS_CI: '1',
    TEST_REPO_CHECKS: JSON.stringify([
      'scripts/repo/check/github-settings-are-conformant.mts',
      'scripts/repo/check/dogfood-is-current.mts',
    ]),
    TEST_SCENARIO: 'mixed-failures',
  })

  assert.equal(res.status, 1)
  assert.match(res.stdout, /bad-no-nl\n/u)
  assert.match(res.stderr, /\[check\] 2 check\(s\) failed: fail-main, ex-fail/u)
  assert.match(
    res.stdout,
    /\[check\] 2 advisory check\(s\) need attention: fail-adv, ex-adv-fail/u,
  )
  assert.match(res.stderr, /mutated the working tree/u)
  assert.match(res.stderr, /M mutated\.mts/u)
  assert.equal(
    res.events.some(
      e =>
        e['kind'] === 'run' &&
        Array.isArray(e['cmdArgs']) &&
        e['cmdArgs'][0] === 'scripts/repo/check/dogfood-is-current.mts',
    ),
    true,
  )
  assert.equal(
    res.events.some(
      e =>
        e['kind'] === 'run' &&
        Array.isArray(e['cmdArgs']) &&
        e['cmdArgs'][0] ===
          'scripts/repo/check/github-settings-are-conformant.mts',
    ),
    false,
  )
})

test('CLI --fix mode runs steps serially and stops on first non-advisory failure', t => {
  const { runCli } = createCheckCliHarness(t)
  const res = runCli(['--fix'], {
    TEST_SCENARIO: 'fix-mode',
  })

  assert.equal(res.status, 1)
  assert.match(res.stdout, /adv-fix\nfixed-no-nl\nfix-err\n/u)
  const fixSteps = res.events
    .filter(e => e['kind'] === 'fixStep')
    .map(e => e['id'])
  assert.deepEqual(fixSteps, ['adv-fail', 'ok', 'hard-fail'])
})

test('CLI handles --category selection and unavailable git status gracefully', t => {
  const { runCli } = createCheckCliHarness(t)

  const nonGit = runCli(['--category=deps'], {
    TEST_GIT_BEFORE_STATUS: '128',
  })
  assert.equal(nonGit.status, 0)
  assert.equal(
    nonGit.events.some(
      e => e['kind'] === 'buildCategorySteps' && e['category'] === 'deps',
    ),
    true,
  )

  const afterUnavailable = runCli(['--category=quality'], {
    TEST_GIT_AFTER_STATUS: '128',
    TEST_GIT_BEFORE_STATUS: '0',
    TEST_GIT_BEFORE_OUT: ' M clean.mts\n',
  })
  assert.equal(afterUnavailable.status, 0)
})
