import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ParsedVersion } from '../../../../.vowen/scripts/versions/types.mts'

describe('versions/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod = await import('../../../../.vowen/scripts/versions/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible ParsedVersion contract shapes', () => {
    const parsed: ParsedVersion = {
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', 1],
      build: ['20260101', 'sha'],
    }

    assert.equal(parsed.major, 1)
    assert.equal(parsed.minor, 2)
    assert.equal(parsed.patch, 3)
    assert.deepEqual(parsed.prerelease, ['beta', 1])
    assert.deepEqual(parsed.build, ['20260101', 'sha'])
  })
})
