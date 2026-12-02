import { describe, expect, it } from 'vitest'

import {
  gte,
  parseVersion,
  pluralize,
  safeDeleteSync,
} from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/runtime-util.mts'

describe('Vowen runtime utilities', () => {
  it('parses semver prerelease and build identifiers', () => {
    expect(parseVersion('v1.2.3-beta.1+build.5')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', 1],
      build: ['build', '5'],
    })
    expect(parseVersion('1.2.3-alpha..beta')).toBeUndefined()
  })

  it('compares prereleases using semver precedence', () => {
    expect(gte('1.0.0-beta.2', '1.0.0-beta.1')).toBe(true)
    expect(gte('1.0.0-beta.1', '1.0.0')).toBe(false)
  })

  it('pluralizes with a form dictionary', () => {
    expect(
      pluralize('child', {
        count: 3,
        forms: { singular: 'child', plural: 'children' },
      }),
    ).toBe('children')
  })

  it('refuses deletion of an empty target', () => {
    expect(() => safeDeleteSync('')).toThrow('Refusing to delete')
  })
})
