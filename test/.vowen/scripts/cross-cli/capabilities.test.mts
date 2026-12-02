import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ADAPTER_EVENTS,
  CODEX_CAPABILITIES,
  OPENCODE_CAPABILITIES,
  isAdapterEvent,
} from '../../../../.vowen/scripts/cross-cli/capabilities.mts'

test('ADAPTER_EVENTS and capability tables define expected events', () => {
  assert.deepEqual(ADAPTER_EVENTS, [
    'PostToolUse',
    'PreToolUse',
    'SessionStart',
    'Stop',
    'UserPromptSubmit',
  ])

  assert.deepEqual(
    CODEX_CAPABILITIES.map(entry => entry.event),
    [...ADAPTER_EVENTS],
  )
  assert.equal(
    CODEX_CAPABILITIES.every(entry => entry.support === 'released-source'),
    true,
  )

  assert.deepEqual(
    OPENCODE_CAPABILITIES.map(entry => entry.event),
    [...ADAPTER_EVENTS],
  )
  const opencodeStop = OPENCODE_CAPABILITIES.find(
    entry => entry.event === 'Stop',
  )
  assert.deepEqual(opencodeStop, {
    enforcement: 'advisory',
    event: 'Stop',
    support: 'unsupported',
  })
})

test('isAdapterEvent validates known adapter event names', () => {
  for (const event of ADAPTER_EVENTS) {
    assert.equal(isAdapterEvent(event), true)
  }

  for (const invalid of [
    '',
    'pretooluse',
    'Notification',
    null,
    undefined,
    42,
    {},
    ['PreToolUse'],
  ]) {
    assert.equal(isAdapterEvent(invalid), false)
  }
})
