import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkJestConfig,
  checkJestConfigText,
  runCheckJestConfigCli,
} from '../../../../packages/check/code-is-law/check-jest-config.mts'

test('checkJestConfigText catches forceExit, testTimeout: 0, catch-all coveragePathIgnorePatterns, and TLS bypass', () => {
  const clean = [
    '// forceExit: true',
    'export default { testTimeout: 10000, coveragePathIgnorePatterns: ["/node_modules/"] }',
  ].join('\n')
  assert.deepEqual(checkJestConfigText('jest.config.ts', clean), [])

  const bad = [
    'export default {',
    '  forceExit: true,',
    '  testTimeout: 0,',
    '  coveragePathIgnorePatterns: [".*"],',
    '  globals: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkJestConfigText('jest.config.ts', bad).map(v => v.rule),
    [
      'jest-force-exit',
      'jest-zero-timeout',
      'jest-catch-all-coverage-ignore',
      'jest-tls-disabled',
    ],
  )
})

test('checkJestConfig scans jest.config.* and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jest-'))
  try {
    assert.equal(checkJestConfig(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'jest.config.json'),
      JSON.stringify({ testTimeout: 5000 }),
    )
    assert.equal(runCheckJestConfigCli([], root), 0)
    assert.equal(runCheckJestConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'jest.config.json'),
      JSON.stringify({ forceExit: true }),
    )
    assert.equal(runCheckJestConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkJestConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-jest-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
