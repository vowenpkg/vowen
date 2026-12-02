import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  patchDirectoryForPackage,
  patchReferenceHasOwner,
} from '../../../../.vowen/scripts/patches/ownership.mts'

describe('patchDirectoryForPackage', () => {
  it('returns patches/vowen for tracked unscoped packages', () => {
    assert.equal(patchDirectoryForPackage('vitest'), 'patches/vowen')
    assert.equal(patchDirectoryForPackage('minimatch'), 'patches/vowen')
  })

  it('returns patches/vowen for tracked scoped packages', () => {
    assert.equal(patchDirectoryForPackage('@polka/url'), 'patches/vowen')
  })

  it('returns patches/repo for untracked or prefix-similar packages', () => {
    assert.equal(patchDirectoryForPackage('lodash'), 'patches/repo')
    assert.equal(patchDirectoryForPackage('@scope/pkg'), 'patches/repo')
    assert.equal(patchDirectoryForPackage('vite'), 'patches/repo')
    assert.equal(patchDirectoryForPackage('vitest-extra'), 'patches/repo')
  })
})

describe('patchReferenceHasOwner', () => {
  it('accepts matching patches/vowen path for tracked unscoped and scoped specs', () => {
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/vowen/vitest@5.0.0.patch',
        spec: 'vitest@5.0.0',
      }),
      true,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/vowen/@polka__url@1.0.0-next.29.patch',
        spec: '@polka/url@1.0.0-next.29',
      }),
      true,
    )
  })

  it('normalizes separators and dot segments before checking ownership', () => {
    assert.equal(
      patchReferenceHasOwner({
        patchPath: './patches\\vowen\\vitest@5.0.0.patch',
        spec: 'vitest@5.0.0',
      }),
      true,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches\\repo\\lodash@4.17.21.patch',
        spec: 'lodash@4.17.21',
      }),
      true,
    )
  })

  it('rejects tracked packages pointing to mismatched version or patches/repo', () => {
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/vowen/vitest@5.0.3.patch',
        spec: 'vitest@5.0.0',
      }),
      false,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/repo/vitest@5.0.0.patch',
        spec: 'vitest@5.0.0',
      }),
      false,
    )
  })

  it('accepts patches/repo paths and rejects non-repo paths for untracked specs', () => {
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/repo/@scope__pkg@1.2.3.patch',
        spec: '@scope/pkg@1.2.3',
      }),
      true,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/vowen/lodash@4.17.21.patch',
        spec: 'lodash@4.17.21',
      }),
      false,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: 'patches/repo/',
        spec: 'lodash@4.17.21',
      }),
      false,
    )
    assert.equal(
      patchReferenceHasOwner({
        patchPath: '../patches/repo/lodash@4.17.21.patch',
        spec: 'lodash@4.17.21',
      }),
      false,
    )
  })

  it('rejects paths whose normalized form differs from path.posix.normalize', () => {
    assert.equal(
      patchReferenceHasOwner({
        patchPath: '//server/share/patches/repo/lodash@4.17.21.patch',
        spec: 'lodash@4.17.21',
      }),
      false,
    )
  })
})
