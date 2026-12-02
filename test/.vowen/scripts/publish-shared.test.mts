import assert from 'node:assert/strict'
import test from 'node:test'

import * as publishShared from '../../../.vowen/scripts/publish-shared.mts'
import * as npmRegistry from '../../../.vowen/scripts/registry/npm/registry.mts'
import * as registryShared from '../../../.vowen/scripts/registry/shared.mts'

test('publish-shared re-exports all npm registry and shared registry helpers', () => {
  const publishEntries = new Map(Object.entries(publishShared))
  for (const [key, value] of Object.entries(npmRegistry)) {
    assert.equal(publishEntries.get(key), value)
  }
  for (const [key, value] of Object.entries(registryShared)) {
    assert.equal(publishEntries.get(key), value)
  }

  assert.equal(publishShared.cacheBustedRead, npmRegistry.cacheBustedRead)
  assert.equal(
    publishShared.fetchLatestPublishedVersionChecked,
    npmRegistry.fetchLatestPublishedVersionChecked,
  )
  assert.equal(
    publishShared.formatApproveHandoff,
    registryShared.formatApproveHandoff,
  )
  assert.equal(publishShared.runCapture, registryShared.runCapture)
  assert.equal(publishShared.logger, registryShared.logger)
  assert.equal(publishShared.rootPath, registryShared.rootPath)

  const read = publishShared.cacheBustedRead(
    'https://registry.npmjs.org/@vowen/example',
    'application/vnd.npm.install-v1+json',
    'fixed-nonce',
  )
  assert.equal(
    read.url,
    'https://registry.npmjs.org/@vowen/example?_cb=fixed-nonce',
  )
  assert.deepEqual(read.headers, {
    accept: 'application/vnd.npm.install-v1+json',
    'cache-control': 'no-cache',
    pragma: 'no-cache',
  })

  assert.deepEqual(
    publishShared.formatApproveHandoff(
      'pnpm stage approve',
      'Owns pkg.',
      '/tmp/example-repo',
    ),
    ['Next: cd /tmp/example-repo && pnpm stage approve', 'Owns pkg.'],
  )
})
