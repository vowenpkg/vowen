import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  checkExplicitStateMachines,
  checkExplicitStateMachineSource,
  isExplicitStateMachineTarget,
  runCheckExplicitStateMachinesCli,
} from '../../../../packages/check/codify/check-explicit-state-machines.mts'
import { withRepoFileIndex } from '../../../../packages/check/codify/shared.mts'

test('checkExplicitStateMachineSource flags implicit lifecycle booleans and unguarded handoffs', () => {
  const implicit = checkExplicitStateMachineSource(
    '.vowen/scripts/npm/example.mts',
    'let cleanupStarted = false\nlet cleanupCompleted = false\n',
  )
  assert.deepEqual(
    implicit.map(v => v.rule),
    ['implicit-lifecycle-booleans'],
  )

  const browseTaskBad = checkExplicitStateMachineSource(
    '.vowen/scripts/browser/browse/task.mts',
    'export function start() {}',
  )
  assert.deepEqual(
    browseTaskBad.map(v => v.rule),
    ['unguarded-duplicate-handoff'],
  )

  const unguarded = checkExplicitStateMachineSource(
    '.vowen/scripts/registry/npm/npm-browse-identity.mts',
    'await task.handoff("verify")',
  )
  assert.deepEqual(
    unguarded.map(v => v.rule),
    ['unguarded-duplicate-handoff'],
  )

  assert.equal(isExplicitStateMachineTarget('src/a.mts'), true)
  assert.equal(isExplicitStateMachineTarget('src/a.test.mts'), false)
  assert.equal(isExplicitStateMachineTarget('packages/foo/a.mts'), false)

  assert.equal(checkExplicitStateMachines().ok, true)
})

test('checkExplicitStateMachines uses scoped index buckets and CLI reports pass/fail/json', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-esm-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, '.vowen/scripts/npm'), { recursive: true })
  mkdirSync(path.join(root, 'packages/other'), { recursive: true })
  writeFileSync(path.join(root, 'src/clean.mts'), 'export const x = 1\n')
  writeFileSync(
    path.join(root, 'packages/other/ignored.mts'),
    'let aStarted = false\nlet aCompleted = false\n',
  )

  withRepoFileIndex(root, () => {
    const okSummary = checkExplicitStateMachines(root)
    assert.equal(okSummary.ok, true)
    assert.equal(okSummary.checkedFiles, 1)
    assert.equal(runCheckExplicitStateMachinesCli([], root), 0)
    assert.equal(runCheckExplicitStateMachinesCli(['--json'], root), 0)
  })

  writeFileSync(
    path.join(root, '.vowen/scripts/npm/bad.mts'),
    'let runStarted = false\nlet runFinished = false\n',
  )
  withRepoFileIndex(root, () => {
    const failSummary = checkExplicitStateMachines(root)
    assert.equal(failSummary.ok, false)
    assert.equal(failSummary.checkedFiles, 2)
    assert.equal(failSummary.violations[0]?.rule, 'implicit-lifecycle-booleans')
    assert.equal(runCheckExplicitStateMachinesCli([], root), 1)
  })
})
