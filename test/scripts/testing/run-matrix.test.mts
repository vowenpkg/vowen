import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MATRIX_STATES,
  buildMatrixPlan,
  main,
  runTestMatrix,
  scriptMeta,
} from '../../../scripts/testing/run-matrix.mts'

test('run-matrix scriptMeta declares describe, help, json, intents, and replaces', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(scriptMeta.intents?.length)
  assert.ok(scriptMeta.replaces?.length)
})

test('buildMatrixPlan plans current + mise .node-version and deduplicates matching versions', () => {
  const distinct = buildMatrixPlan('v26.12.0', '27.0.0-alpha.0.4.0')
  assert.equal(distinct.length, 2)
  assert.equal(distinct[0]?.deduplicated, false)
  assert.equal(distinct[1]?.deduplicated, false)
  assert.deepEqual(distinct[1]?.command, [
    'mise',
    'exec',
    'node@27.0.0-alpha.0.4.0',
    '--',
    'pnpm',
    'test',
  ])

  const same = buildMatrixPlan('v27.0.0-alpha.0.4.0', '27.0.0-alpha.0.4.0')
  assert.equal(same[1]?.deduplicated, true)
})

test('runTestMatrix handles dry-run, deduplicated pass, and failing target', () => {
  const dry = runTestMatrix(
    { dryRun: true },
    {
      currentNode: 'v26.12.0',
      readNodeVersion: () => '27.0.0-alpha.0.4.0',
      exec: () => {
        throw new Error('must not exec in dry-run')
      },
    },
  )
  assert.equal(dry.ok, true)
  assert.equal(dry.state, MATRIX_STATES.DRY_RUN)

  const ran: string[] = []
  const pass = runTestMatrix(
    { dryRun: false },
    {
      currentNode: 'v26.12.0',
      readNodeVersion: () => '26.12.0',
      exec: (cmd, args) => {
        ran.push(`${cmd} ${args.join(' ')}`)
        return 0
      },
    },
  )
  assert.equal(pass.ok, true)
  assert.equal(pass.state, MATRIX_STATES.PASSED)
  assert.deepEqual(ran, ['pnpm test'])

  const fail = runTestMatrix(
    { dryRun: false },
    {
      currentNode: 'v26.12.0',
      readNodeVersion: () => '27.0.0-alpha.0.4.0',
      exec: cmd => (cmd === 'mise' ? 1 : 0),
    },
  )
  assert.equal(fail.ok, false)
  assert.equal(fail.state, MATRIX_STATES.FAILED)
  assert.equal(main(['--dry-run', '--json'], process.cwd()), 0)
})
