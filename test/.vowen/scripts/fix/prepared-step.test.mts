import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { prepareFixStepExecution } from '../../../../.vowen/scripts/fix/prepared-step.mts'
import type {
  FixContext,
  FixStep,
} from '../../../../.vowen/scripts/fix/plan.mts'

function makeContext(root: string): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: [],
    jsOnly: false,
    noAi: false,
    repoOnly: false,
    root,
    scope: 'modified',
  }
}

test('prepareFixStepExecution plans writes, snapshots non-dirty files, and executes step', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prepared-step-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(path.join(dir, 'clean.ts'), 'clean\n')
  writeFileSync(path.join(dir, 'dirty.ts'), 'dirty\n')

  const step: FixStep = {
    id: 'gen:files',
    phase: 'generate',
    prepareWrites: () => ['clean.ts', 'dirty.ts', 'missing.ts'],
    run: () => 0,
  }
  const failures: string[] = []
  let executedWrites: readonly string[] | undefined

  const outcome = await prepareFixStepExecution({
    context: makeContext(dir),
    dirty: new Set(['dirty.ts']),
    errorExitCode: () => 2,
    execute: async (_ctx, preparedStep) => {
      executedWrites = preparedStep.writes
      return { exitCode: 0, infrastructureFailure: false }
    },
    fail: message => failures.push(message),
    step,
  })

  assert.deepEqual(failures, [])
  assert.deepEqual(executedWrites, ['clean.ts', 'dirty.ts', 'missing.ts'])
  assert.deepEqual(outcome.result, {
    exitCode: 0,
    infrastructureFailure: false,
  })
  assert.equal(outcome.before.has('dirty.ts'), false)
  assert.equal(typeof outcome.before.get('clean.ts'), 'string')
  assert.equal(outcome.before.get('missing.ts'), undefined)
  assert.deepEqual(outcome.step.writes, ['clean.ts', 'dirty.ts', 'missing.ts'])
})

test('prepareFixStepExecution fails soft when planning or execution throws', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prepared-step-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const step: FixStep = {
    id: 'gen:broken',
    phase: 'generate',
    prepareWrites: () => ['../outside.ts'],
    run: () => 0,
  }
  const failures: string[] = []

  const outcome = await prepareFixStepExecution({
    context: makeContext(dir),
    dirty: new Set(),
    errorExitCode: () => 7,
    execute: async () => ({ exitCode: 0, infrastructureFailure: false }),
    fail: message => failures.push(message),
    step,
  })

  assert.equal(outcome.before.size, 0)
  assert.equal(outcome.step, step)
  assert.deepEqual(outcome.result, {
    exitCode: 7,
    infrastructureFailure: true,
  })
  assert.equal(failures.length, 1)
  assert.match(
    failures[0]!,
    /Repair write planning failed\. Where: gen:broken\./,
  )
})
