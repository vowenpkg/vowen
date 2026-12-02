import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  advisoryReleaseStep,
  advisoryStep,
  buildSteps,
  exclusiveReleaseStep,
  exclusiveStep,
  localSettingsStep,
  releaseStep,
  resolveStepCommand,
  run,
  stepLabel,
} from '../../../../.vowen/scripts/checks/steps.mts'
import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const STEPS_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/checks/steps.mts'),
).href

function withClearedCi<T>(fn: () => Promise<T>): Promise<T> {
  const hadCi = Object.hasOwn(process.env, 'CI')
  const prevCi = process.env['CI']
  delete process.env['CI']
  return fn().finally(() => {
    if (hadCi) {
      process.env['CI'] = prevCi
    } else {
      delete process.env['CI']
    }
  })
}

function createTempScripts(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-steps-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const okScript = path.join(dir, 'ok-check.mts')
  const failScript = path.join(dir, 'fail-check.mts')
  const silentFailScript = path.join(dir, 'silent-fail.mts')

  writeFileSync(
    okScript,
    "process.stdout.write('ok-stdout\\n'); process.stderr.write('ok-stderr\\n');\n",
  )
  writeFileSync(
    failScript,
    "process.stdout.write('fail-out\\n'); process.stderr.write('fail-err\\n'); process.exit(1);\n",
  )
  writeFileSync(silentFailScript, 'process.exit(2);\n')

  return { dir, failScript, okScript, silentFailScript }
}

test('stepLabel picks basename of first .mts arg, first arg, or cmd', () => {
  assert.equal(
    stepLabel('node', ['--flag', '.vowen/scripts/check/alpha.mts', '--quiet']),
    'alpha.mts',
  )
  assert.equal(stepLabel('node', ['beta.mts']), 'beta.mts')
  assert.equal(stepLabel('pnpm', ['scripts/run-docs', '--check']), 'run-docs')
  assert.equal(stepLabel('pnpm', ['build']), 'build')
  assert.equal(stepLabel('pnpm', []), 'pnpm')
})

test('resolveStepCommand maps bare node to process.execPath and preserves other commands', () => {
  assert.equal(resolveStepCommand('node'), process.execPath)
  assert.equal(resolveStepCommand('pnpm'), 'pnpm')
})

test('exclusiveStep marks exclusive and uses default or custom runner', async t => {
  const { okScript } = createTempScripts(t)

  const calls: Array<{ cmd: string; cmdArgs: string[] }> = []
  const customStep = exclusiveStep(['custom.mts', '--strict'], {
    runner: async (cmd, cmdArgs) => {
      calls.push({ cmd, cmdArgs })
      return { label: 'custom.mts', ms: 1, ok: true, output: 'custom' }
    },
  })
  assert.equal(customStep.exclusive, true)
  assert.equal(customStep.advisory, undefined)
  const customResult = await customStep()
  assert.deepEqual(customResult, {
    label: 'custom.mts',
    ms: 1,
    ok: true,
    output: 'custom',
  })
  assert.deepEqual(calls, [
    { cmd: 'node', cmdArgs: ['custom.mts', '--strict'] },
  ])

  const defaultStep = exclusiveStep([okScript])
  assert.equal(defaultStep.exclusive, true)
  const defaultResult = await defaultStep()
  assert.equal(defaultResult.label, 'ok-check.mts')
  assert.equal(defaultResult.ok, true)
  assert.equal(defaultResult.output, 'ok-stdout\nok-stderr\n')
})

test('advisoryStep marks advisory and delegates to run', async t => {
  const { okScript } = createTempScripts(t)

  const step = advisoryStep([okScript])
  assert.equal(step.advisory, true)
  assert.equal(step.exclusive, undefined)

  const result = await step()
  assert.equal(result.label, 'ok-check.mts')
  assert.equal(result.ok, true)
  assert.equal(result.output, 'ok-stdout\nok-stderr\n')
  assert.equal(result.ms >= 0, true)
})

test('run captures stdout/stderr on success and formats failures cleanly', async t => {
  const { failScript, okScript, silentFailScript } = createTempScripts(t)

  const okRes = await run('node', [okScript])
  assert.equal(okRes.label, 'ok-check.mts')
  assert.equal(okRes.ok, true)
  assert.equal(okRes.output, 'ok-stdout\nok-stderr\n')
  assert.equal(okRes.ms >= 0, true)

  const failRes = await run('node', [failScript])
  assert.equal(failRes.label, 'fail-check.mts')
  assert.equal(failRes.ok, false)
  assert.equal(failRes.output, 'fail-out\nfail-err\n')

  const silentFailRes = await run('node', [silentFailScript])
  assert.equal(silentFailRes.label, 'silent-fail.mts')
  assert.equal(silentFailRes.ok, false)
  assert.match(silentFailRes.output, /Command failed/)

  const missingCmdRes = await run('vowen-nonexistent-binary-xyz', ['--help'])
  assert.equal(missingCmdRes.label, '--help')
  assert.equal(missingCmdRes.ok, false)
  assert.match(missingCmdRes.output, /ENOENT|spawn/)
})

test('run handles undefined stdout/stderr and non-Error rejections via child registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-steps-hooks-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/process/tls-child-env.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function withFilteredTlsChildEnv(fn) {
            return fn({})
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function spawn(_cmd, args) {
            const mode = args[0]
            if (mode === 'empty-ok') return undefined
            if (mode === 'empty-err-obj') throw {}
            if (mode === 'raw-string') throw 'raw-string-boom'
            return { stdout: 's', stderr: 'e' }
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
    runnerPath,
    `import assert from 'node:assert/strict'
const { run } = await import(${JSON.stringify(STEPS_URL)})

const r1 = await run('node', ['empty-ok'])
assert.equal(r1.ok, true)
assert.equal(r1.output, '')

const r2 = await run('node', ['empty-err-obj'])
assert.equal(r2.ok, false)
assert.equal(r2.output, 'Unknown error')

const r3 = await run('node', ['raw-string'])
assert.equal(r3.ok, false)
assert.equal(r3.output, 'raw-string-boom')
`,
  )

  const env = { ...process.env }
  delete env['NODE_COMPILE_CACHE']
  const res = spawnSync(process.execPath, ['--import', hookPath, runnerPath], {
    encoding: 'utf8',
    env,
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)
})

test('releaseStep skips when VOWEN_CHECK_RELEASE is unset and executes when set', async t => {
  const { okScript } = createTempScripts(t)
  const step = releaseStep([okScript])

  const skipped = await withEnv({ VOWEN_CHECK_RELEASE: undefined }, () =>
    step(),
  )
  assert.deepEqual(skipped, {
    label: 'ok-check.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const ran = await withEnv({ VOWEN_CHECK_RELEASE: '1' }, () => step())
  assert.equal(ran.label, 'ok-check.mts')
  assert.equal(ran.ok, true)
  assert.equal(ran.skipped, undefined)
  assert.equal(ran.output, 'ok-stdout\nok-stderr\n')
})

test('advisoryReleaseStep sets advisory, skips with advisorySkipped in CI, and delegates off CI', async t => {
  const { okScript } = createTempScripts(t)
  const step = advisoryReleaseStep([okScript])
  assert.equal(step.advisory, true)

  const ciResult = await withEnv({ CI: '1' }, () => step())
  assert.deepEqual(ciResult, {
    advisorySkipped: true,
    label: 'ok-check.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const nonCiSkipped = await withClearedCi(() =>
    withEnv({ VOWEN_CHECK_RELEASE: undefined }, () => step()),
  )
  assert.deepEqual(nonCiSkipped, {
    label: 'ok-check.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const nonCiRan = await withClearedCi(() =>
    withEnv({ VOWEN_CHECK_RELEASE: '1' }, () => step()),
  )
  assert.equal(nonCiRan.label, 'ok-check.mts')
  assert.equal(nonCiRan.ok, true)
  assert.equal(nonCiRan.skipped, undefined)
  assert.equal(nonCiRan.output, 'ok-stdout\nok-stderr\n')
})

test('exclusiveReleaseStep sets exclusive and delegates to releaseStep', async t => {
  const { okScript } = createTempScripts(t)
  const step = exclusiveReleaseStep([okScript])
  assert.equal(step.exclusive, true)

  const skipped = await withEnv({ VOWEN_CHECK_RELEASE: undefined }, () =>
    step(),
  )
  assert.equal(skipped.skipped, true)
  assert.equal(skipped.label, 'ok-check.mts')

  const ran = await withEnv({ VOWEN_CHECK_RELEASE: '1' }, () => step())
  assert.equal(ran.ok, true)
  assert.equal(ran.skipped, undefined)
})

test('localSettingsStep skips in CI and delegates to releaseStep off CI', async t => {
  const { okScript } = createTempScripts(t)
  const step = localSettingsStep([okScript])

  const ciResult = await withEnv({ CI: '1' }, () => step())
  assert.deepEqual(ciResult, {
    label: 'ok-check.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const nonCiSkipped = await withClearedCi(() =>
    withEnv({ VOWEN_CHECK_RELEASE: undefined }, () => step()),
  )
  assert.deepEqual(nonCiSkipped, {
    label: 'ok-check.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const nonCiRan = await withClearedCi(() =>
    withEnv({ VOWEN_CHECK_RELEASE: '1' }, () => step()),
  )
  assert.equal(nonCiRan.ok, true)
  assert.equal(nonCiRan.skipped, undefined)
  assert.equal(nonCiRan.output, 'ok-stdout\nok-stderr\n')
})

test('buildSteps assembles steps from hook/doc, path/supply-chain, and release/doc registries', () => {
  const steps = buildSteps(['--quiet'])
  assert.equal(Array.isArray(steps), true)
  assert.equal(steps.length > 0, true)
  for (const step of steps) {
    assert.equal(typeof step, 'function')
  }
})
