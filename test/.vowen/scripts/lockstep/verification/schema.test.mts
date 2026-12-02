import assert from 'node:assert/strict'
import test from 'node:test'
import { Value } from '@sinclair/typebox/value'

import {
  isLockstepAdapterResult,
  lockstepAdapterPassed,
  LockstepVerificationSchema,
} from '../../../../../.vowen/scripts/lockstep/verification/schema.mts'
import type { LockstepAdapterResult } from '../../../../../.vowen/scripts/lockstep/verification/schema.mts'

test('LockstepVerificationSchema accepts valid configurations and rejects invalid ones', () => {
  assert.equal(
    Value.Check(LockstepVerificationSchema, {
      inputs: ['package.json', 'scripts/verify.mts'],
      script: 'scripts/adapter.mts',
    }),
    true,
  )

  assert.equal(
    Value.Check(LockstepVerificationSchema, {
      inputs: ['src/feature.mts'],
      script: 'scripts/adapter.mts',
      timeout_seconds: 120,
    }),
    true,
  )

  const invalidCases: unknown[] = [
    { inputs: ['src/a.mts'], script: '/abs/script.mts' },
    { inputs: ['src/a.mts'], script: '../escape.mts' },
    { inputs: ['src/a.mts'], script: 'scripts\\adapter.mts' },
    { inputs: ['src/a.mts'], script: 'scripts/bad\0.mts' },
    { inputs: ['src/a.mts'], script: '' },
    { inputs: [], script: 'scripts/adapter.mts' },
    { inputs: ['dup.mts', 'dup.mts'], script: 'scripts/adapter.mts' },
    {
      inputs: Array.from({ length: 65 }, (_, index) => `file-${index}.mts`),
      script: 'scripts/adapter.mts',
    },
    {
      inputs: ['src/a.mts'],
      script: 'scripts/adapter.mts',
      timeout_seconds: 0,
    },
    {
      inputs: ['src/a.mts'],
      script: 'scripts/adapter.mts',
      timeout_seconds: 3601,
    },
    {
      inputs: ['src/a.mts'],
      script: 'scripts/adapter.mts',
      timeout_seconds: 1.5,
    },
    {
      extra: true,
      inputs: ['src/a.mts'],
      script: 'scripts/adapter.mts',
    },
  ]

  for (const candidate of invalidCases) {
    assert.equal(Value.Check(LockstepVerificationSchema, candidate), false)
  }
})

test('isLockstepAdapterResult validates adapter result structure', () => {
  const valid: LockstepAdapterResult = {
    features: [
      { evidence: ['test/a.test.mts'], id: 'feat-a', status: 'passed' },
      { evidence: [], id: 'feat-b', status: 'failed' },
      { evidence: ['reason'], id: 'feat-c', status: 'unknown' },
    ],
    status: 'passed',
    unmappedChanges: ['README.md'],
  }
  assert.equal(isLockstepAdapterResult(valid), true)
  assert.equal(
    isLockstepAdapterResult({
      features: [],
      status: 'unknown',
      unmappedChanges: [],
    }),
    true,
  )

  const invalidValues: unknown[] = [
    null,
    undefined,
    'passed',
    123,
    {},
    { features: [], status: 'invalid', unmappedChanges: [] },
    { features: [], status: 'passed', unmappedChanges: 'not-array' },
    { features: [], status: 'passed', unmappedChanges: [42] },
    { features: 'not-array', status: 'passed', unmappedChanges: [] },
    { features: [null], status: 'passed', unmappedChanges: [] },
    { features: ['bad'], status: 'passed', unmappedChanges: [] },
    {
      features: [{ evidence: ['ok'], id: 123, status: 'passed' }],
      status: 'passed',
      unmappedChanges: [],
    },
    {
      features: [{ evidence: ['ok'], id: 'f', status: 'bogus' }],
      status: 'passed',
      unmappedChanges: [],
    },
    {
      features: [{ evidence: 'ok', id: 'f', status: 'passed' }],
      status: 'passed',
      unmappedChanges: [],
    },
    {
      features: [{ evidence: [123], id: 'f', status: 'passed' }],
      status: 'passed',
      unmappedChanges: [],
    },
  ]

  for (const candidate of invalidValues) {
    assert.equal(isLockstepAdapterResult(candidate), false)
  }
})

test('lockstepAdapterPassed requires passed status, mapped changes, and evidenced passed features', () => {
  const passing: LockstepAdapterResult = {
    features: [{ evidence: ['test.mts'], id: 'feat-1', status: 'passed' }],
    status: 'passed',
    unmappedChanges: [],
  }
  assert.equal(lockstepAdapterPassed(passing), true)

  assert.equal(lockstepAdapterPassed({ ...passing, status: 'failed' }), false)
  assert.equal(
    lockstepAdapterPassed({ ...passing, unmappedChanges: ['src/new.mts'] }),
    false,
  )
  assert.equal(lockstepAdapterPassed({ ...passing, features: [] }), false)
  assert.equal(
    lockstepAdapterPassed({
      ...passing,
      features: [{ evidence: ['test.mts'], id: 'feat-1', status: 'failed' }],
    }),
    false,
  )
  assert.equal(
    lockstepAdapterPassed({
      ...passing,
      features: [{ evidence: [], id: 'feat-1', status: 'passed' }],
    }),
    false,
  )
})
