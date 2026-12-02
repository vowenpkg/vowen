import { describe, expect, it } from 'vitest'

import { parseNpmSpecifier, stringify } from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/package/url.mts'

describe('local package URL helpers', () => {
  it('separates scoped names from versions', () => {
    expect(parseNpmSpecifier('@scope/package@^1.2.3')).toEqual({
      namespace: '@scope',
      name: 'package',
      version: '^1.2.3',
    })
  })

  it('retains unscoped names without versions', () => {
    expect(parseNpmSpecifier('package')).toEqual({ name: 'package' })
  })

  it('emits canonical escaped scoped npm PURLs', () => {
    expect(
      stringify({
        type: 'npm',
        namespace: '@scope',
        name: 'package',
        version: '1.2.3',
      }),
    ).toBe('pkg:npm/%40scope/package@1.2.3')
  })
})
