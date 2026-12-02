import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  filterVersions,
  maxVersion,
  minVersion,
  satisfiesVersion,
} from '../../../../.vowen/scripts/versions/range.mts'

describe('versions/range', () => {
  it('filters versions matching a semver range', () => {
    const versions = ['0.9.0', '1.0.0', '1.2.3', '2.0.0', '1.5.0-alpha.1']
    assert.deepEqual(filterVersions(versions, '^1.0.0'), ['1.0.0', '1.2.3'])
    assert.deepEqual(filterVersions(versions, '>=3.0.0'), [])
    assert.deepEqual(filterVersions([], '*'), [])
  })

  it('finds max and min versions including prereleases or undefined when none match', () => {
    assert.equal(
      maxVersion(['1.0.0', '1.5.0', '2.0.0-alpha.1']),
      '2.0.0-alpha.1',
    )
    assert.equal(maxVersion(['1.0.0', '2.1.0', '1.9.0']), '2.1.0')
    assert.equal(maxVersion([]), undefined)
    assert.equal(maxVersion(['invalid']), undefined)

    assert.equal(
      minVersion(['1.0.0', '1.0.0-alpha.1', '2.0.0']),
      '1.0.0-alpha.1',
    )
    assert.equal(minVersion(['2.0.0', '1.2.0', '3.0.0']), '1.2.0')
    assert.equal(minVersion([]), undefined)
    assert.equal(minVersion(['invalid']), undefined)
  })

  it('checks whether a version satisfies a range', () => {
    assert.equal(satisfiesVersion('1.2.3', '^1.0.0'), true)
    assert.equal(satisfiesVersion('2.0.0', '^1.0.0'), false)
    assert.equal(satisfiesVersion('invalid', '*'), false)
  })
})
