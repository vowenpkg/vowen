import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NPM_MIRROR_REGISTRY,
  NPM_MIRROR_REGISTRY_URL,
  NPM_PUBLISH_REGISTRY,
  NPM_REGISTRY,
  NPM_REGISTRY_URL,
} from '../../../../.vowen/scripts/constants/npm-registry.mts'

test('npm registry constants distinguish canonical registry from read-only mirror', () => {
  assert.equal(NPM_REGISTRY_URL, 'https://registry.npmjs.org')
  assert.equal(NPM_REGISTRY, 'https://registry.npmjs.org/')
  assert.equal(NPM_MIRROR_REGISTRY_URL, 'https://registry.vlt.io/upstream/npm')
  assert.equal(NPM_MIRROR_REGISTRY, 'https://registry.vlt.io/upstream/npm/')
  assert.equal(NPM_PUBLISH_REGISTRY, NPM_REGISTRY)
})
