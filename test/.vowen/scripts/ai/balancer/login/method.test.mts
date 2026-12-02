import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LOGIN_METHOD_CAPABILITIES,
  resolveLoginMethod,
} from '../../../../../../.vowen/scripts/ai/balancer/login/method.mts'

test('LOGIN_METHOD_CAPABILITIES defines expected capability kinds and priorities', () => {
  assert.deepEqual(LOGIN_METHOD_CAPABILITIES['chatgpt-browser'], {
    kind: 'oauth',
    priority: 0,
  })
  assert.deepEqual(LOGIN_METHOD_CAPABILITIES.key, {
    kind: 'key',
    priority: 4,
  })
})

test('resolveLoginMethod returns requestedMethod when supported by provider and capabilities', () => {
  assert.equal(
    resolveLoginMethod(['key', 'device', 'browser'], {
      requestedMethod: 'browser',
    }),
    'browser',
  )
  assert.equal(
    resolveLoginMethod(['chatgpt-headless'], {
      requestedMethod: 'chatgpt-headless',
    }),
    'chatgpt-headless',
  )
})

test('resolveLoginMethod throws when requestedMethod is unsupported or not in capabilities', () => {
  assert.throws(
    () =>
      resolveLoginMethod(['key', 'device'], {
        requestedMethod: 'browser',
      }),
    /Unsupported login method for this provider\./,
  )
  assert.throws(
    () =>
      resolveLoginMethod(['toString', 'key'], {
        requestedMethod: 'toString',
      }),
    /Unsupported login method for this provider\./,
  )
  assert.throws(
    () =>
      resolveLoginMethod(['custom-method'], {
        requestedMethod: 'custom-method',
      }),
    /Unsupported login method for this provider\./,
  )
})

test('resolveLoginMethod selects lowest-priority capability when no method is requested', () => {
  assert.equal(
    resolveLoginMethod(['key', 'browser', 'device', 'chatgpt-headless']),
    'chatgpt-headless',
  )
  assert.equal(
    resolveLoginMethod(['chatgpt-browser', 'key', 'device']),
    'chatgpt-browser',
  )
  assert.equal(resolveLoginMethod(['key']), 'key')
})

test('resolveLoginMethod throws when methods list is empty or contains an unknown method', () => {
  assert.throws(
    () => resolveLoginMethod([]),
    /Unsupported login method for this provider\./,
  )
  assert.throws(
    () => resolveLoginMethod(['chatgpt-browser', 'unknown']),
    /Unsupported login method for this provider\./,
  )
  assert.throws(
    () => resolveLoginMethod(['constructor']),
    /Unsupported login method for this provider\./,
  )
})
