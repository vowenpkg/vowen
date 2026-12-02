import assert from 'node:assert/strict'
import test from 'node:test'
import { baseVowenAggregateThresholds } from '../../.config/vitest.coverage.vowen.config.mts'

test('Vowen enforces at least 99% across every coverage metric', () => {
  assert.deepEqual(baseVowenAggregateThresholds, {
    branches: 99,
    functions: 99,
    lines: 99,
    statements: 99,
  })
})
