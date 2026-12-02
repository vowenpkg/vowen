import assert from 'node:assert/strict'
import test from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { GhcrSchema } from '../../../../.vowen/scripts/vowen-schema/ghcr.mts'

test('GhcrSchema accepts minimal and complete valid configurations', () => {
  assert.equal(
    Value.Check(GhcrSchema, { registry: 'ghcr.io/example-org' }),
    true,
  )
  assert.equal(
    Value.Check(GhcrSchema, {
      enabled: true,
      registry: 'ghcr.io/0org-name',
      visibility: 'private',
    }),
    true,
  )
  assert.equal(
    Value.Check(GhcrSchema, {
      enabled: false,
      registry: 'ghcr.io/a',
      visibility: 'public',
    }),
    true,
  )
})

test('GhcrSchema rejects invalid registry, visibility, enabled, and extra properties', () => {
  assert.equal(Value.Check(GhcrSchema, {}), false)
  assert.equal(Value.Check(GhcrSchema, { registry: 'docker.io/org' }), false)
  assert.equal(
    Value.Check(GhcrSchema, { registry: 'ghcr.io/ExampleOrg' }),
    false,
  )
  assert.equal(Value.Check(GhcrSchema, { registry: 'ghcr.io/-org' }), false)
  assert.equal(Value.Check(GhcrSchema, { registry: 'ghcr.io/org/' }), false)
  assert.equal(
    Value.Check(GhcrSchema, {
      registry: 'ghcr.io/example-org',
      visibility: 'internal',
    }),
    false,
  )
  assert.equal(
    Value.Check(GhcrSchema, {
      enabled: 'true',
      registry: 'ghcr.io/example-org',
    }),
    false,
  )
  assert.equal(
    Value.Check(GhcrSchema, {
      extra: true,
      registry: 'ghcr.io/example-org',
    }),
    false,
  )
})
