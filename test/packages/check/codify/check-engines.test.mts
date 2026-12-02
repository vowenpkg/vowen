import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEngines,
  checkEnginesManifest,
  isNodeEngineRangeSafe,
  runCheckEnginesCli,
} from '../../../../packages/check/codify/check-engines.mts'

test('isNodeEngineRangeSafe enforces post-eMudhra Node.js security floors', () => {
  assert.equal(isNodeEngineRangeSafe('>=26.12.1'), true)
  assert.equal(isNodeEngineRangeSafe('^22.23.4 || ^24.22.1 || >=26.12.1'), true)
  assert.equal(isNodeEngineRangeSafe('>=27'), true)
  assert.equal(isNodeEngineRangeSafe('>=22.23.4 <23 || >=26.12.1'), true)

  assert.equal(isNodeEngineRangeSafe('>=26'), false)
  assert.equal(isNodeEngineRangeSafe('>=26.12.0'), false)
  assert.equal(isNodeEngineRangeSafe('>=22.6'), false)
  assert.equal(isNodeEngineRangeSafe('>=22.23.4'), false)
  assert.equal(
    isNodeEngineRangeSafe('^22.23.3 || ^24.22.1 || >=26.12.1'),
    false,
  )
  assert.equal(isNodeEngineRangeSafe('^20.19.0'), false)
  assert.equal(isNodeEngineRangeSafe(''), false)
})

test('checkEnginesManifest validates engines, security floors, and devEngines constraints', () => {
  const ok = checkEnginesManifest(
    {
      engines: { node: '>=26.12.1', pnpm: '>=12.25.1' },
      devEngines: {
        packageManager: [
          { name: 'pnpm', version: '>=12.25.1', onFail: 'error' },
        ],
      },
    },
    { requireNodeEngine: true },
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.checkedEngines, 3)

  const missingNode = checkEnginesManifest({}, { requireNodeEngine: true })
  assert.deepEqual(
    missingNode.violations.map(v => v.rule),
    ['missing-node-engine'],
  )

  const belowFloor = checkEnginesManifest({ engines: { node: '>=26' } })
  assert.deepEqual(
    belowFloor.violations.map(v => v.rule),
    ['node-engine-below-security-floor'],
  )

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

test('checkEngines runs on temp fixtures, workspace packages, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-engines-'))
  try {
    assert.equal(checkEngines(root).ok, true)
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: { node: '>=26.12.1' } }),
    )
    mkdirSync(path.join(root, 'packages/demo'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/demo/package.json'),
      JSON.stringify({
        name: '@demo/pkg',
        engines: { node: '^22.23.4 || ^24.22.1 || >=26.12.1' },
      }),
    )
    assert.equal(runCheckEnginesCli([], root), 0)
    assert.equal(runCheckEnginesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/demo/package.json'),
      JSON.stringify({ name: '@demo/pkg' }),
    )
    assert.equal(runCheckEnginesCli([], root), 1)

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
    ['packages/check/codify/check-engines.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkEngines()
  assert.equal(live.ok, true)
  assert.ok(live.checkedEngines >= 18)
})
