import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { CommandGroupsSchema } from '../../../../.vowen/scripts/vowen-schema/commands.mts'

describe('CommandGroupsSchema', () => {
  it('accepts valid command groups with and without requires', () => {
    assert.equal(Value.Check(CommandGroupsSchema, {}), true)
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        rust: {
          commands: {
            check: 'check:rust',
            fix: 'fix:rust',
            test: 'test:rust',
            update: 'update:rust',
          },
          tests: ['test/rust/smoke.test.mts', 'test/rust/unit.spec.js'],
          requires: ['cargo', 'cpp', 'go', 'swift'],
        },
        js: {
          commands: {
            check: 'check',
            fix: 'fix',
            test: 'test',
            update: 'update',
          },
          tests: ['test/index.test.ts'],
        },
      }),
      true,
    )
  })

  it('rejects invalid commands, test globs, requires, and extra fields', () => {
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        js: {
          commands: {
            check: 'BadCheck',
            fix: 'fix',
            test: 'test',
            update: 'update',
          },
          tests: ['test/a.test.mts'],
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        js: {
          commands: {
            check: 'check',
            fix: 'fix',
            test: 'test',
            update: 'update',
          },
          tests: [],
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        js: {
          commands: {
            check: 'check',
            fix: 'fix',
            test: 'test',
            update: 'update',
          },
          tests: ['src/not-a-test.ts'],
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        js: {
          commands: {
            check: 'check',
            fix: 'fix',
            test: 'test',
            update: 'update',
          },
          tests: ['test/a.test.mts'],
          requires: ['python'],
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(CommandGroupsSchema, {
        js: {
          commands: {
            check: 'check',
            fix: 'fix',
            test: 'test',
            update: 'update',
            extra: 'x',
          },
          tests: ['test/a.test.mts'],
        },
      }),
      false,
    )
  })
})
