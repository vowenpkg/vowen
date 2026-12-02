import assert from 'node:assert/strict'
import test from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  AiSchema,
  HooksSchema,
  LintSchema,
  LockstepSchema,
  ScriptsSchema,
  ViteSchema,
} from '../../../../.vowen/scripts/vowen-schema/tooling.mts'

test('AiSchema and HooksSchema validate booleans and hook variants', () => {
  assert.equal(Value.Check(AiSchema, {}), true)
  assert.equal(
    Value.Check(AiSchema, { localAssist: true, localAssistWorkflow: false }),
    true,
  )
  assert.equal(Value.Check(AiSchema, { localAssist: 'yes' }), false)

  assert.equal(Value.Check(HooksSchema, {}), true)
  assert.equal(
    Value.Check(HooksSchema, {
      enableCommitMsg: true,
      enablePreCommit: false,
      enablePrePush: true,
      preCommitVariant: 'lint-only',
    }),
    true,
  )
  assert.equal(
    Value.Check(HooksSchema, { preCommitVariant: 'lint-test' }),
    true,
  )
  assert.equal(
    Value.Check(HooksSchema, { preCommitVariant: 'test-only' }),
    false,
  )
})

test('ScriptsSchema validates commandGroups and script override arrays/maps', () => {
  assert.equal(Value.Check(ScriptsSchema, {}), true)
  assert.equal(
    Value.Check(ScriptsSchema, {
      bodyExempt: ['test'],
      commandGroups: {
        rust: {
          commands: {
            check: 'check:rust',
            fix: 'fix:rust',
            test: 'test:rust',
            update: 'update:rust',
          },
          requires: ['cargo'],
          tests: ['test/rust/core.test.mts'],
        },
      },
      optional: { 'cover:types': true },
      required: ['lint', 'test'],
    }),
    true,
  )

  assert.equal(
    Value.Check(ScriptsSchema, {
      commandGroups: {
        rust: {
          commands: {
            check: 'BAD',
            fix: 'fix:rust',
            test: 'test:rust',
            update: 'update:rust',
          },
          tests: ['test/rust/core.test.mts'],
        },
      },
    }),
    false,
  )
  assert.equal(
    Value.Check(ScriptsSchema, {
      optional: { lint: 'yes' },
    }),
    false,
  )
})

test('LintSchema, ViteSchema, and LockstepSchema validate tooling knobs', () => {
  assert.equal(Value.Check(LintSchema, {}), true)
  assert.equal(Value.Check(LintSchema, { profile: 'standard' }), true)
  assert.equal(Value.Check(LintSchema, { profile: 'rich' }), true)
  assert.equal(Value.Check(LintSchema, { profile: 'minimal' }), false)

  assert.equal(Value.Check(ViteSchema, {}), true)
  assert.equal(
    Value.Check(ViteSchema, { allowEsbuild: 'Used in e2e helper only.' }),
    true,
  )
  assert.equal(Value.Check(ViteSchema, { allowEsbuild: true }), false)

  assert.equal(Value.Check(LockstepSchema, {}), true)
  assert.equal(
    Value.Check(LockstepSchema, {
      extensions: ['.ts', '.mts'],
      roots: { Rust: ['crates/core'] },
      scan: ['src'],
    }),
    true,
  )
  assert.equal(Value.Check(LockstepSchema, { extra: true }), false)
})
