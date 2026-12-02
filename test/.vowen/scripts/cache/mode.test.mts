import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CACHE_SAVE_SKIPPED,
  cacheModeSkipReason,
  resolveCacheMode,
} from '../../../../.vowen/scripts/cache/mode.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

test('CACHE_SAVE_SKIPPED sentinel is -1', () => {
  assert.equal(CACHE_SAVE_SKIPPED, -1)
})

test('resolveCacheMode allows restore and save when ACTIONS_CACHE_MODE is unset or empty', () => {
  for (const value of [undefined, '']) {
    withEnvSync({ ACTIONS_CACHE_MODE: value }, () => {
      assert.deepEqual(resolveCacheMode('restore'), {
        allowed: true,
        mode: undefined,
      })
      assert.deepEqual(resolveCacheMode('save'), {
        allowed: true,
        mode: undefined,
      })
    })
  }
})

test('resolveCacheMode enforces read, write, write-only, and none modes', () => {
  const cases = [
    { mode: 'read', restore: true, save: false },
    { mode: 'write', restore: true, save: true },
    { mode: 'write-only', restore: false, save: true },
    { mode: 'none', restore: false, save: false },
  ] as const

  for (const entry of cases) {
    withEnvSync({ ACTIONS_CACHE_MODE: entry.mode }, () => {
      assert.deepEqual(resolveCacheMode('restore'), {
        allowed: entry.restore,
        mode: entry.mode,
      })
      assert.deepEqual(resolveCacheMode('save'), {
        allowed: entry.save,
        mode: entry.mode,
      })
    })
  }
})

test('resolveCacheMode throws on unsupported ACTIONS_CACHE_MODE values', () => {
  withEnvSync({ ACTIONS_CACHE_MODE: 'read-only' }, () => {
    assert.throws(
      () => resolveCacheMode('restore'),
      /Invalid GitHub Actions cache mode\./,
    )
    assert.throws(
      () => resolveCacheMode('save'),
      /Saw: "read-only"; wanted read, write, write-only, or none\./,
    )
  })
})

test('cacheModeSkipReason returns undefined when allowed, reason when denied, and message on invalid mode', () => {
  withEnvSync({ ACTIONS_CACHE_MODE: undefined }, () => {
    assert.equal(cacheModeSkipReason('restore'), undefined)
    assert.equal(cacheModeSkipReason('save'), undefined)
  })

  withEnvSync({ ACTIONS_CACHE_MODE: 'read' }, () => {
    assert.equal(cacheModeSkipReason('restore'), undefined)
    assert.equal(cacheModeSkipReason('save'), "cache mode 'read' denies writes")
  })

  withEnvSync({ ACTIONS_CACHE_MODE: 'write-only' }, () => {
    assert.equal(
      cacheModeSkipReason('restore'),
      "cache mode 'write-only' denies reads",
    )
    assert.equal(cacheModeSkipReason('save'), undefined)
  })

  withEnvSync({ ACTIONS_CACHE_MODE: 'none' }, () => {
    assert.equal(
      cacheModeSkipReason('restore'),
      "cache mode 'none' denies reads",
    )
    assert.equal(cacheModeSkipReason('save'), "cache mode 'none' denies writes")
  })

  withEnvSync({ ACTIONS_CACHE_MODE: 'bogus' }, () => {
    assert.match(
      cacheModeSkipReason('restore') ?? '',
      /Invalid GitHub Actions cache mode/,
    )
    assert.match(
      cacheModeSkipReason('save') ?? '',
      /Invalid GitHub Actions cache mode/,
    )
  })
})
