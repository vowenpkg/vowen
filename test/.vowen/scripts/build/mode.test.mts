import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveBuildMode } from '../../../../.vowen/scripts/build/mode.mts'

test('resolveBuildMode selects explicit flags and defaultMode fallback', () => {
  assert.equal(resolveBuildMode(['--debug']), 'debug')
  assert.equal(resolveBuildMode(['--dev']), 'dev')
  assert.equal(resolveBuildMode(['--prod']), 'prod')
  assert.equal(resolveBuildMode(['--dev', '--debug']), 'debug')
  assert.equal(resolveBuildMode([]), 'dev')
  assert.equal(resolveBuildMode([], { defaultMode: 'prod' }), 'prod')
  assert.equal(resolveBuildMode([], { defaultMode: undefined }), 'dev')
})

test('resolveBuildMode rejects conflicting production and development flags', () => {
  assert.throws(() => resolveBuildMode(['--prod', '--dev']), {
    message: /Conflicting build modes/,
  })
  assert.throws(() => resolveBuildMode(['--prod', '--debug']), {
    message: /Conflicting build modes/,
  })
})
