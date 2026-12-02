import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEngines,
  checkEnginesManifest,
  runCheckEnginesCli,
} from '../../../../packages/check/code-is-law/check-engines.mts'

test('checkEnginesManifest validates engines and devEngines constraints', () => {
  const ok = checkEnginesManifest({
    engines: { node: '>=26', pnpm: '>=12' },
    devEngines: {
      packageManager: [
        { name: 'pnpm', version: '>=12', onFail: 'error' },
      ],
    },
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.checkedEngines, 3)

  const bad = checkEnginesManifest({
    engines: { node: '*', pnpm: '', badType: 123 },
    devEngines: {
      runtime: { name: '', version: 42, onFail: 'ignore' },
      packageManager: [
        'invalid-string',
        { name: 'pnpm', version: '*', onFail: 'ignore' },
      ],
    },
  })
  assert.deepEqual(
    bad.violations.map(v => v.rule),
    [
      'wildcard-engine-range',
      'wildcard-engine-range',
      'wildcard-engine-range',
      'invalid-dev-engine-entry',
      'dev-engine-onfail-ignore',
      'invalid-dev-engine-entry',
      'invalid-dev-engine-entry',
      'dev-engine-onfail-ignore',
    ],
  )
})

test('checkEngines runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-engines-'))
  try {
    assert.equal(checkEngines(root).ok, true)
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: { node: '>=26' } }),
    )
    assert.equal(runCheckEnginesCli([], root), 0)
    assert.equal(runCheckEnginesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: { node: 'latest' } }),
    )
    assert.equal(runCheckEnginesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-engines.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkEngines()
  assert.equal(live.ok, true)
  assert.ok(live.checkedEngines > 0)
})
