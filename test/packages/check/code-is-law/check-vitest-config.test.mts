import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkVitestConfig,
  checkVitestConfigText,
  runCheckVitestConfigCli,
} from '../../../../packages/check/code-is-law/check-vitest-config.mts'

test('checkVitestConfigText catches unsafe Vitest settings and ignores comments', () => {
  const clean = [
    '// isolate: false',
    '/* allowOnly: true */',
    '* testTimeout: 0',
    'export default { test: { isolate: true, testTimeout: 10_000, coverage: { reportOnFailure: true } } }',
  ].join('\n')
  assert.deepEqual(checkVitestConfigText('vitest.config.mts', clean), [])

  const bad = [
    'export default {',
    '  dangerouslyIgnoreUnhandledErrors: true,',
    '  allowOnly: true,',
    '  isolate: false,',
    '  reportOnFailure: false,',
    '  enabled: false,',
    '  testTimeout: 0,',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkVitestConfigText('vitest.config.mts', bad).map(v => v.rule),
    [
      'vitest-ignore-unhandled-errors',
      'vitest-allow-only',
      'vitest-isolate-disabled',
      'vitest-report-on-failure-disabled',
      'vitest-coverage-disabled',
      'vitest-zero-timeout',
    ],
  )
})

test('checkVitestConfig runs on fixtures, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-vitest-'))
  try {
    assert.equal(checkVitestConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/vitest.unit.config.mts'),
      'export default { test: { isolate: true } }\n',
    )
    assert.equal(runCheckVitestConfigCli([], root), 0)
    assert.equal(runCheckVitestConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'vitest.config.mts'),
      'export default { test: { allowOnly: true } }\n',
    )
    assert.equal(runCheckVitestConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkVitestConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-vitest-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
