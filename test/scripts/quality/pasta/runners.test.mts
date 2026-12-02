import assert from 'node:assert/strict'
import os from 'node:os'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test(
  'strict utility runners and the audit runner complete with their reports',
  { skip: Boolean(process.env.VOWEN_NATIVE_OBSERVER_DIR) },
  () => {
    const root = fileURLToPath(new URL('../../../..', import.meta.url))
    const tools = [
      {
        script: 'scripts/quality/pasta/run.mts',
        report: 'docs/audit/utilities-strict-results.json',
      },
      {
        script: 'scripts/quality/pasta/contracts.mts',
        report: 'docs/audit/extra-strict-results.json',
      },
      {
        script: 'scripts/audit/run-pasta.mts',
        report: 'docs/audit/utilities-results.json',
      },
    ]
    const vitest =
      process.env.VOWEN_VITEST_DIR || path.join(root, 'node_modules/vitest')
    for (const tool of tools) {
      const result = spawnSync(
        process.execPath,
        [path.join(root, tool.script), '--strict'],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 300_000,
          env: {
            ...process.env,
            VOWEN_VITEST_DIR: vitest,
            VOWEN_ROLLDOWN_MODULE:
              process.env.VOWEN_ROLLDOWN_MODULE ||
              path.join(root, 'node_modules/rolldown/dist/index.mjs'),
          },
        },
      )
      assert.equal(
        result.status,
        0,
        `${tool.script}\n${result.stdout}${result.stderr}`,
      )
      const report = path.join(root, tool.report)
      assert.ok(existsSync(report), `${tool.script} did not write its report`)
      const contents = JSON.parse(readFileSync(report, 'utf8'))
      assert.equal(contents.numFailedTests, 0, tool.script)
    }
  },
)

test('utility coverage runners reject invalid worker counts and missing Vitest', () => {
  const root = fileURLToPath(new URL('../../../..', import.meta.url))
  for (const script of [
    'scripts/quality/pasta/run.mts',
    'scripts/quality/pasta/contracts.mts',
  ]) {
    const executable = path.join(root, script)
    const invalidWorkers = spawnSync(process.execPath, [executable], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_WORKERS: '5' },
    })
    assert.notEqual(invalidWorkers.status, 0, script)
    assert.match(invalidWorkers.stderr, /VOWEN_TEST_WORKERS must be an integer/)

    const missingVitest = spawnSync(process.execPath, [executable], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VOWEN_VITEST_DIR: '' },
    })
    assert.notEqual(missingVitest.status, 0, script)
    assert.match(missingVitest.stderr, /Set VOWEN_VITEST_DIR/)
  }
})

test('utility runners report a failing Vitest process', t => {
  const root = fileURLToPath(new URL('../../../..', import.meta.url))
  const fakeVitest = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-failing-vitest-'),
  )
  t.after(() => rmSync(fakeVitest, { recursive: true, force: true }))
  writeFileSync(path.join(fakeVitest, 'package.json'), '{"type":"module"}')
  symlinkSync(
    path.join(root, 'node_modules'),
    path.join(fakeVitest, 'node_modules'),
  )
  writeFileSync(path.join(fakeVitest, 'vitest.mjs'), 'process.exitCode = 7\n')

  for (const [script, expected] of [
    ['scripts/quality/pasta/run.mts', /Upstream tests failed \(status 7/],
    [
      'scripts/quality/pasta/contracts.mts',
      /Extra tests failed \(status 7/,
    ],
  ]) {
    const result = spawnSync(process.execPath, [path.join(root, script)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, VOWEN_VITEST_DIR: fakeVitest },
    })
    assert.notEqual(result.status, 0, script)
    assert.match(result.stderr, expected, script)
  }
})
