import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { CapabilitiesSchema } from '../../../../.vowen/scripts/vowen-schema/capabilities.mts'

describe('CapabilitiesSchema', () => {
  it('accepts empty object and all supported capabilities', () => {
    assert.equal(Value.Check(CapabilitiesSchema, {}), true)
    assert.equal(
      Value.Check(CapabilitiesSchema, {
        cargo: ['.'],
        cpp: ['native/cpp'],
        go: ['cmd/tool'],
        swift: ['macos/App'],
      }),
      true,
    )
  })

  it('rejects non-string array items and unknown capabilities', () => {
    assert.equal(Value.Check(CapabilitiesSchema, { cargo: [123] }), false)
    assert.equal(Value.Check(CapabilitiesSchema, { rust: ['.'] }), false)
  })
})
