import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BROWSER_JEV_POLICY_VERSION,
  DEFAULT_BROWSER_JEV_POLICY,
  validateBrowserJevPolicy,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/policy.mts'
import type { BrowserJevPolicy } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

test('BROWSER_JEV_POLICY_VERSION and DEFAULT_BROWSER_JEV_POLICY expose frozen defaults', () => {
  assert.equal(BROWSER_JEV_POLICY_VERSION, '1')
  assert.equal(Object.isFrozen(DEFAULT_BROWSER_JEV_POLICY), true)
  assert.deepEqual(DEFAULT_BROWSER_JEV_POLICY, {
    confidenceThreshold: 0.8,
    marginThreshold: 0.25,
    maxElements: 64,
    maxObservationAgeMs: 5000,
    maxObservationBytes: 32_768,
    maxObservationMs: 2000,
    maxStringCharacters: 160,
    maxTextCharacters: 2000,
    mode: 'off',
  })
})

test('validateBrowserJevPolicy accepts valid policies including boundary values and returns a frozen copy', () => {
  const input: BrowserJevPolicy = {
    confidenceThreshold: 0,
    marginThreshold: 1,
    maxElements: 1,
    maxObservationAgeMs: 1,
    maxObservationBytes: 1,
    maxObservationMs: 1,
    maxStringCharacters: 1,
    maxTextCharacters: 1,
    mode: 'advisory',
  }
  const validated = validateBrowserJevPolicy(input)
  assert.notEqual(validated, input)
  assert.equal(Object.isFrozen(validated), true)
  assert.deepEqual(validated, input)
  assert.deepEqual(
    validateBrowserJevPolicy(DEFAULT_BROWSER_JEV_POLICY),
    DEFAULT_BROWSER_JEV_POLICY,
  )
})

test('validateBrowserJevPolicy rejects invalid probability thresholds', () => {
  for (const field of ['confidenceThreshold', 'marginThreshold'] as const) {
    for (const badValue of [
      -0.01,
      1.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      assert.throws(
        () =>
          validateBrowserJevPolicy({
            ...DEFAULT_BROWSER_JEV_POLICY,
            [field]: badValue,
          }),
        new RegExp(`Where: ${field}\\.`),
      )
    }
  }
})

test('validateBrowserJevPolicy rejects non-positive or non-integer limits', () => {
  const integerFields = [
    'maxElements',
    'maxObservationBytes',
    'maxObservationAgeMs',
    'maxObservationMs',
    'maxStringCharacters',
    'maxTextCharacters',
  ] as const

  for (const field of integerFields) {
    for (const badValue of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          validateBrowserJevPolicy({
            ...DEFAULT_BROWSER_JEV_POLICY,
            [field]: badValue,
          }),
        new RegExp(`Where: ${field}\\.`),
      )
    }
  }
})
