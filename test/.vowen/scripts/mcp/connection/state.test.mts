import assert from 'node:assert/strict'
import test from 'node:test'

import {
  codexMcpState,
  mcpProcessState,
  nativeMcpState,
} from '../../../../../.vowen/scripts/mcp/connection/state.mts'

test('mcpProcessState maps non-completed outcomes and returns undefined on completed', () => {
  assert.equal(
    mcpProcessState({ outcome: 'completed', code: 0, stdout: '' }),
    undefined,
  )
  assert.equal(
    mcpProcessState({ outcome: 'unavailable', stdout: '' }),
    'client-unavailable',
  )
  assert.equal(
    mcpProcessState({ outcome: 'output-limit', stdout: '' }),
    'failed',
  )
  assert.equal(
    mcpProcessState({ outcome: 'timed-out', stdout: '' }),
    'timed-out',
  )
  assert.equal(
    mcpProcessState({ outcome: 'cancelled', stdout: '' }),
    'cancelled',
  )
  assert.equal(mcpProcessState({ outcome: 'failed', stdout: '' }), 'failed')
})

test('codexMcpState parses codex mcp list --json output across all edge cases', () => {
  assert.equal(codexMcpState('not-json', 'vowen-linear'), 'failed')
  assert.equal(codexMcpState(JSON.stringify({}), 'vowen-linear'), 'failed')
  assert.equal(codexMcpState(JSON.stringify(null), 'vowen-linear'), 'failed')

  assert.equal(
    codexMcpState(
      JSON.stringify([null, 'str', { name: 'other' }]),
      'vowen-linear',
    ),
    'not-configured',
  )
  assert.equal(
    codexMcpState(
      JSON.stringify([
        { name: 'vowen-linear', enabled: false, auth_status: 'o_auth' },
      ]),
      'vowen-linear',
    ),
    'not-configured',
  )
  assert.equal(
    codexMcpState(
      JSON.stringify([
        { name: 'vowen-linear', enabled: true, auth_status: 'o_auth' },
      ]),
      'vowen-linear',
    ),
    'credential-present',
  )
  assert.equal(
    codexMcpState(
      JSON.stringify([{ name: 'vowen-linear', auth_status: 'not_logged_in' }]),
      'vowen-linear',
    ),
    'authentication-required',
  )
  assert.equal(
    codexMcpState(
      JSON.stringify([{ name: 'vowen-linear', auth_status: 'bearer_token' }]),
      'vowen-linear',
    ),
    'configured',
  )
  assert.equal(
    codexMcpState(JSON.stringify([{ name: 'vowen-linear' }]), 'vowen-linear'),
    'configured',
  )
})

test('nativeMcpState handles standalone Status lines, multi-line records, and single-line lists', () => {
  // Standalone Status: line.
  assert.equal(
    nativeMcpState('  Status: ✓ Connected  \n', 'vowen-linear'),
    'connected',
  )
  assert.equal(nativeMcpState('Status:', 'vowen-linear'), 'configured')

  // Multi-line block matching selected server record.
  const blockOutput = [
    'vowen-notion:',
    '  Scope: Project config',
    '  Status: ! Needs authentication',
    'vowen-linear:',
    '  Scope: Local config',
    '  Type: http',
    '  Status: ✓ Connected',
  ].join('\n')
  assert.equal(nativeMcpState(blockOutput, 'vowen-linear'), 'connected')
  assert.equal(
    nativeMcpState(blockOutput, 'vowen-notion'),
    'authentication-required',
  )
  assert.equal(nativeMcpState(blockOutput, 'missing-server'), 'not-configured')

  // Single-line entries with status icons and trailing colons.
  assert.equal(
    nativeMcpState('vowen-linear:  ⏸ Pending approval', 'vowen-linear'),
    'approval-required',
  )
  assert.equal(
    nativeMcpState('✗ vowen-linear  Failed to start', 'vowen-linear'),
    'failed',
  )
  assert.equal(
    nativeMcpState('vowen-linear  Connection error: reset', 'vowen-linear'),
    'failed',
  )
  assert.equal(
    nativeMcpState('○ vowen-linear  Disabled by user', 'vowen-linear'),
    'not-configured',
  )
  assert.equal(
    nativeMcpState('vowen-linear  Ready (http)', 'vowen-linear'),
    'configured',
  )
  assert.equal(nativeMcpState('vowen-linear', 'vowen-linear'), 'not-configured')
})
