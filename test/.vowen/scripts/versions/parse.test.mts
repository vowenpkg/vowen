import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  coerceVersion,
  getMajorVersion,
  getMinorVersion,
  getPatchVersion,
  isValidVersion,
  parseVersion,
} from '../../../../.vowen/scripts/versions/parse.mts'

describe('versions/parse', () => {
  it('coerces version strings and returns undefined when uncoercible', () => {
    assert.equal(coerceVersion('v1.2'), '1.2.0')
    assert.equal(coerceVersion('42'), '42.0.0')
    assert.equal(coerceVersion('1.2.3-beta.1'), '1.2.3')
    assert.equal(coerceVersion('not-a-version'), undefined)
  })

  it('extracts major, minor, and patch numbers or undefined for invalid versions', () => {
    assert.equal(getMajorVersion('3.4.5'), 3)
    assert.equal(getMinorVersion('3.4.5'), 4)
    assert.equal(getPatchVersion('3.4.5'), 5)

    assert.equal(getMajorVersion('invalid'), undefined)
    assert.equal(getMinorVersion('invalid'), undefined)
    assert.equal(getPatchVersion('invalid'), undefined)
  })

  it('validates semver strings', () => {
    assert.equal(isValidVersion('1.2.3'), true)
    assert.equal(isValidVersion('v1.2.3-alpha.1+build.7'), true)
    assert.equal(isValidVersion('1.2'), false)
    assert.equal(isValidVersion('invalid'), false)
  })

  it('parses full version details and returns undefined when invalid', () => {
    assert.deepEqual(parseVersion('1.2.3'), {
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: [],
      build: [],
    })

    assert.deepEqual(parseVersion('v2.3.4-alpha.1+exp.sha.5114f85'), {
      major: 2,
      minor: 3,
      patch: 4,
      prerelease: ['alpha', 1],
      build: ['exp', 'sha', '5114f85'],
    })

    assert.equal(parseVersion('not-a-version'), undefined)
  })
})
