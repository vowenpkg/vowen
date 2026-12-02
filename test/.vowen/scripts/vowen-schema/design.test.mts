import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  ContrastCheckSchema,
  ContrastFileSchema,
  ContrastSchema,
  DesignSchema,
} from '../../../../.vowen/scripts/vowen-schema/design.mts'

describe('Design schemas', () => {
  it('validates ContrastCheckSchema', () => {
    assert.equal(
      Value.Check(ContrastCheckSchema, {
        selector: '.btn',
        bg: '#ffffff',
      }),
      true,
    )
    assert.equal(
      Value.Check(ContrastCheckSchema, {
        selector: '.btn',
        bg: '#ffffff',
        minRatio: 7,
        label: 'Primary button',
      }),
      true,
    )
    assert.equal(
      Value.Check(ContrastCheckSchema, {
        selector: '.btn',
        bg: '#ffffff',
        extra: 1,
      }),
      false,
    )
  })

  it('validates ContrastFileSchema, ContrastSchema, and DesignSchema', () => {
    const file = {
      path: 'src/styles.css',
      checks: [{ selector: '.text', bg: '#000000' }],
    }
    assert.equal(Value.Check(ContrastFileSchema, file), true)
    assert.equal(
      Value.Check(ContrastFileSchema, { ...file, extra: true }),
      false,
    )

    const contrast = { files: [file] }
    assert.equal(Value.Check(ContrastSchema, contrast), true)
    assert.equal(
      Value.Check(ContrastSchema, { ...contrast, extra: true }),
      false,
    )

    assert.equal(Value.Check(DesignSchema, {}), true)
    assert.equal(Value.Check(DesignSchema, { contrast }), true)
    assert.equal(Value.Check(DesignSchema, { extra: true }), false)
  })
})
