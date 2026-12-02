import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasRuntimeProfiling,
  RUNTIME_PROFILING_MARKERS,
} from '../../../../../.vowen/scripts/test/runtime/profiling.mts'

describe('hasRuntimeProfiling', () => {
  test('detects all known runtime profiling markers', () => {
    assert.ok(RUNTIME_PROFILING_MARKERS.length > 0)
    for (const marker of RUNTIME_PROFILING_MARKERS) {
      assert.equal(hasRuntimeProfiling([marker]), true)
      assert.equal(hasRuntimeProfiling(['--other', `/tmp/${marker}=1`]), true)
    }
  })

  test('returns false for empty or non-profiling inputs', () => {
    assert.equal(hasRuntimeProfiling([]), false)
    assert.equal(
      hasRuntimeProfiling(['--experimental-strip-types', '--test', 'foo.mts']),
      false,
    )
  })
})
