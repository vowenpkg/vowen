import assert from 'node:assert/strict'
import test from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { NAPI_TARGETS } from '../../../../.vowen/scripts/util/napi-targets.mts'
import { NapiSchema } from '../../../../.vowen/scripts/vowen-schema/napi.mts'

test('NapiSchema accepts minimal and full valid configurations', () => {
  assert.equal(
    Value.Check(NapiSchema, {
      platforms: [NAPI_TARGETS[0]],
    }),
    true,
  )

  assert.equal(
    Value.Check(NapiSchema, {
      artifactFiles: {
        'addon.node': 'npm/{target}/addon.node',
        'Mod_1+2-a.node': 'dist/{platformId}/mod.node',
      },
      buildScript: 'scripts/repo/native/build-addon.mts',
      platforms: [...NAPI_TARGETS],
      runners: {
        'darwin-x64': 'macos-15-intel',
      },
    }),
    true,
  )
})

test('NapiSchema rejects invalid platforms, artifactFiles, buildScript, and extra fields', () => {
  assert.equal(Value.Check(NapiSchema, {}), false)
  assert.equal(Value.Check(NapiSchema, { platforms: [] }), false)
  assert.equal(Value.Check(NapiSchema, { platforms: ['linux-x64'] }), false)
  assert.equal(
    Value.Check(NapiSchema, {
      artifactFiles: {},
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      artifactFiles: { '.hidden.node': 'out.node' },
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      artifactFiles: { 'addon.so': 'out.so' },
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      artifactFiles: { 'addon.node': '' },
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      buildScript: 'scripts/build.mts',
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      buildScript: 'scripts/repo/build.ts',
      platforms: ['darwin-arm64'],
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      platforms: ['darwin-arm64'],
      runners: { 'darwin-arm64': 123 },
    }),
    false,
  )
  assert.equal(
    Value.Check(NapiSchema, {
      extra: 'nope',
      platforms: ['darwin-arm64'],
    }),
    false,
  )
})
