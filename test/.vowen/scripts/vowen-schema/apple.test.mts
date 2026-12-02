import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  AppleSchema,
  DeveloperIdProfileSchema,
} from '../../../../.vowen/scripts/vowen-schema/apple.mts'

describe('DeveloperIdProfileSchema', () => {
  it('accepts a valid bundleIdentifier without keychainAccessGroupSuffixes', () => {
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.MyApp-1',
      }),
      true,
    )
  })

  it('accepts valid keychainAccessGroupSuffixes', () => {
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.app',
        keychainAccessGroupSuffixes: ['com.example.shared', 'org.example.key'],
      }),
      true,
    )
  })

  it('rejects invalid bundleIdentifier formats', () => {
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, { bundleIdentifier: 'single' }),
      false,
    )
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, { bundleIdentifier: '-bad.app' }),
      false,
    )
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: `${'a'.repeat(250)}.com`,
      }),
      false,
    )
  })

  it('rejects invalid keychainAccessGroupSuffixes and unknown properties', () => {
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.app',
        keychainAccessGroupSuffixes: [],
      }),
      false,
    )
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.app',
        keychainAccessGroupSuffixes: ['com.example.a', 'com.example.a'],
      }),
      false,
    )
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.app',
        keychainAccessGroupSuffixes: ['invalid'],
      }),
      false,
    )
    assert.equal(
      Value.Check(DeveloperIdProfileSchema, {
        bundleIdentifier: 'com.example.app',
        extra: true,
      }),
      false,
    )
  })
})

describe('AppleSchema', () => {
  it('accepts empty object and valid developerIdProfile', () => {
    assert.equal(Value.Check(AppleSchema, {}), true)
    assert.equal(
      Value.Check(AppleSchema, {
        developerIdProfile: {
          bundleIdentifier: 'com.example.app',
        },
      }),
      true,
    )
  })

  it('rejects unknown properties on AppleSchema', () => {
    assert.equal(Value.Check(AppleSchema, { unknown: 1 }), false)
  })
})
