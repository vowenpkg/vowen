import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  detectSpendHarness,
  parseSpendHarness,
} from '../../../../.vowen/scripts/spend/harness.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

test('detectSpendHarness returns explicit harness when provided', () => {
  assert.equal(
    detectSpendHarness({
      env: { CLAUDECODE: '1', CODEX_THREAD_ID: 't-1' },
      harness: 'unknown',
    }),
    'unknown',
  )
  assert.equal(detectSpendHarness({ env: {}, harness: 'claude' }), 'claude')
  assert.equal(detectSpendHarness({ env: {}, harness: 'codex' }), 'codex')
})

test('detectSpendHarness detects codex from environment variables', () => {
  assert.equal(
    detectSpendHarness({ env: { CODEX_THREAD_ID: 'thread-1' } }),
    'codex',
  )
  assert.equal(
    detectSpendHarness({ env: { CODEX_INTERNAL_ORIGINATOR: 'codex-cli' } }),
    'codex',
  )
})

test('detectSpendHarness detects claude from environment variables', () => {
  assert.equal(detectSpendHarness({ env: { CLAUDECODE: '1' } }), 'claude')
  assert.equal(
    detectSpendHarness({ env: { CLAUDE_CODE_ENTRYPOINT: 'cli' } }),
    'claude',
  )
  assert.equal(detectSpendHarness({ env: { CLAUDECODE: '0' } }), 'unknown')
})

test('detectSpendHarness defaults to process.env and unknown when unset', () => {
  withEnvSync(
    {
      CLAUDECODE: undefined,
      CLAUDE_CODE_ENTRYPOINT: undefined,
      CODEX_INTERNAL_ORIGINATOR: undefined,
      CODEX_THREAD_ID: undefined,
    },
    () => {
      assert.equal(detectSpendHarness(), 'unknown')
      process.env['CODEX_THREAD_ID'] = 't-proc'
      assert.equal(detectSpendHarness(), 'codex')
    },
  )
})

test('parseSpendHarness accepts valid values and undefined', () => {
  assert.equal(parseSpendHarness(undefined), undefined)
  assert.equal(parseSpendHarness('codex'), 'codex')
  assert.equal(parseSpendHarness('claude'), 'claude')
  assert.equal(parseSpendHarness('unknown'), 'unknown')
})

test('parseSpendHarness throws on invalid harness values', () => {
  for (const bad of ['', 'gemini', 42, null]) {
    assert.throws(() => parseSpendHarness(bad), {
      message:
        'Spend context is invalid. Where: --harness. Saw: unsupported harness; wanted codex, claude, or unknown. Fix: select the active harness.',
    })
  }
})
