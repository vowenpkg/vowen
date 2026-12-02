import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BALANCER_BASE_URL,
  BALANCER_PORT,
  CLAUDE_SHIM_PORT,
  CLAUDE_SHIM_URL,
  CODEX_SHIM_PORT,
  CODEX_SHIM_URL,
  ODAI_DEFAULT_URL,
  ODAI_PORT,
  PROBE_LOOPBACK_TIMEOUT_MS,
  PROBE_REMOTE_TIMEOUT_MS,
  SHIM_PROBE_TIMEOUT_MS,
  SHIM_SPAWN_WAIT_BUDGET_MS,
  SPAWN_POLL_INTERVAL_MS,
  SPAWN_WAIT_BUDGET_MS,
} from '../../../../.vowen/scripts/balancer/vowen-ports.mts'

test('exports distinct fixed loopback ports and matching URLs', () => {
  const ports = [BALANCER_PORT, ODAI_PORT, CODEX_SHIM_PORT, CLAUDE_SHIM_PORT]
  assert.equal(new Set(ports).size, ports.length)
  assert.equal(BALANCER_PORT, 7778)
  assert.equal(ODAI_PORT, 8080)
  assert.equal(CODEX_SHIM_PORT, 8081)
  assert.equal(CLAUDE_SHIM_PORT, 8082)

  assert.equal(BALANCER_BASE_URL, 'http://127.0.0.1:7778')
  assert.equal(ODAI_DEFAULT_URL, 'http://127.0.0.1:8080')
  assert.equal(CODEX_SHIM_URL, 'http://127.0.0.1:8081')
  assert.equal(CLAUDE_SHIM_URL, 'http://127.0.0.1:8082')
})

test('exports positive probe and spawn timing constants', () => {
  assert.equal(PROBE_LOOPBACK_TIMEOUT_MS, 750)
  assert.equal(PROBE_REMOTE_TIMEOUT_MS, 250)
  assert.equal(SPAWN_WAIT_BUDGET_MS, 2000)
  assert.equal(SHIM_SPAWN_WAIT_BUDGET_MS, 300)
  assert.equal(SHIM_PROBE_TIMEOUT_MS, 75)
  assert.equal(SPAWN_POLL_INTERVAL_MS, 100)
})
