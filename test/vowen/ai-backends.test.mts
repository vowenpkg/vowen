import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BACKENDS,
  resolveBackendForRole,
} from '../../template/base/universal/scripts/vowen/ai/backends.mts'

test('backend registry builds the established provider arguments', () => {
  const keys = [
    'CLAUDE_MODEL',
    'CLAUDE_EFFORT',
    'CODEX_MODEL',
    'CODEX_REASONING',
    'KIMI_MODEL',
    'OPENCODE_MODEL',
  ] as const
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  try {
    process.env['CLAUDE_MODEL'] = 'claude-opus-5'
    process.env['CLAUDE_EFFORT'] = 'max'
    process.env['CODEX_MODEL'] = 'gpt-custom'
    process.env['CODEX_REASONING'] = 'high'
    process.env['KIMI_MODEL'] = 'kimi-custom'
    process.env['OPENCODE_MODEL'] = 'provider/custom'

    assert.deepEqual(BACKENDS.claude.run('', '').argv, [
      '--print',
      '--model',
      'claude-opus-5',
      '--effort',
      'max',
      '--permission-mode',
      'dontAsk',
    ])
    assert.deepEqual(BACKENDS.codex.run('', 'result.txt').argv, [
      'exec',
      '--model',
      'gpt-custom',
      '-c',
      'model_reasoning_effort=high',
      '--full-auto',
      '--ephemeral',
      '-o',
      'result.txt',
      '-',
    ])
    assert.deepEqual(BACKENDS.kimi.run('', '').argv, [
      'chat',
      '--model',
      'kimi-custom',
      '--no-stream',
    ])
    assert.deepEqual(BACKENDS.opencode.run('', '').argv, [
      'run',
      '--model',
      'provider/custom',
    ])
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = original[key]
      }
    }
  }
})

test('backend registry omits effort flags for adaptive Claude models', () => {
  const model = process.env['CLAUDE_MODEL']
  try {
    process.env['CLAUDE_MODEL'] = 'claude-fable-5'
    assert.deepEqual(BACKENDS.claude.run('', '').argv, [
      '--print',
      '--model',
      'claude-fable-5',
      '--permission-mode',
      'dontAsk',
    ])
  } finally {
    if (model === undefined) {
      delete process.env['CLAUDE_MODEL']
    } else {
      process.env['CLAUDE_MODEL'] = model
    }
  }
})

test('backend resolver selects hybrid backends only by explicit override', () => {
  assert.deepEqual(
    resolveBackendForRole({
      available: new Set(['claude', 'opencode']),
      preferenceOrder: ['opencode', 'claude'],
    }),
    { backend: 'claude', reason: 'preference' },
  )
  assert.deepEqual(
    resolveBackendForRole({
      available: new Set(['claude', 'opencode']),
      override: 'opencode',
      preferenceOrder: ['claude'],
    }),
    { backend: 'opencode', reason: 'override' },
  )
})
