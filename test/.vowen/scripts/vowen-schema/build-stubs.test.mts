import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { BuildStubsSchema } from '../../../../.vowen/scripts/vowen-schema/build-stubs.mts'

describe('BuildStubsSchema', () => {
  it('accepts empty config, keepExposed, and unexposed', () => {
    assert.equal(Value.Check(BuildStubsSchema, {}), true)
    assert.equal(
      Value.Check(BuildStubsSchema, {
        keepExposed: [
          {
            leaf: 'process/spawn/retry/node',
            reason: 'Waiting on consumer adoption',
          },
        ],
        unexposed: {
          leaves: ['unused/leaf'],
          scannedRoster: ['vowen', 'other-repo'],
        },
      }),
      true,
    )
  })

  it('rejects missing required fields and additional properties', () => {
    assert.equal(
      Value.Check(BuildStubsSchema, {
        keepExposed: [{ leaf: 'a' }],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildStubsSchema, {
        keepExposed: [{ leaf: 'a', reason: 'r', extra: 1 }],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildStubsSchema, {
        unexposed: { leaves: ['a'] },
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildStubsSchema, {
        unexposed: { leaves: ['a'], scannedRoster: ['r'], extra: true },
      }),
      false,
    )
    assert.equal(Value.Check(BuildStubsSchema, { extra: true }), false)
  })
})
