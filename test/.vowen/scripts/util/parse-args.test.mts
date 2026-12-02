import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  getPositionalArgs,
  hasFlag,
  parseArgs,
} from '../../../../.vowen/scripts/util/parse-args.mts'

function mockProcessArgv(t: test.TestContext, argv: string[]): void {
  const original = process.argv
  process.argv = argv
  t.after(() => {
    process.argv = original
  })
}

test('getPositionalArgs extracts leading positionals until first flag', t => {
  mockProcessArgv(t, ['node', 'script.mts', 'one', 'two', '--flag', 'three'])
  assert.deepEqual(getPositionalArgs(), ['one', 'two'])
  assert.deepEqual(getPositionalArgs(3), ['two'])

  mockProcessArgv(t, ['node', 'script.mts', '-v', 'one'])
  assert.deepEqual(getPositionalArgs(), [])

  mockProcessArgv(t, ['node', 'script.mts'])
  assert.deepEqual(getPositionalArgs(), [])
})

test('hasFlag detects long and short flags in provided or process argv', t => {
  assert.equal(hasFlag('verbose', ['node', 'script.mts', '--verbose']), true)
  assert.equal(hasFlag('verbose', ['node', 'script.mts', '-v']), true)
  assert.equal(hasFlag('verbose', ['node', 'script.mts', '--quiet']), false)

  mockProcessArgv(t, ['node', 'script.mts', '--dry-run'])
  assert.equal(hasFlag('dry-run'), true)
  assert.equal(hasFlag('missing'), false)
})

test('parseArgs parses values and positionals with defaults and custom options', t => {
  mockProcessArgv(t, ['node', 'script.mts', 'target', '--watch'])
  const defaultResult = parseArgs()
  assert.deepEqual(defaultResult.positionals, ['target'])
  assert.deepEqual({ ...defaultResult.values }, { watch: true })

  const customResult = parseArgs({
    args: ['build', '--name', 'vowen', '--force'],
    options: {
      force: { short: 'f', type: 'boolean' },
      name: { type: 'string' },
    },
  })
  assert.deepEqual(customResult.positionals, ['build'])
  assert.deepEqual({ ...customResult.values }, { force: true, name: 'vowen' })
})

test('parseArgs handles parse errors in non-strict and strict modes', () => {
  const nonStrictFallback = parseArgs({
    allowPositionals: false,
    args: ['positional', '--known', '1'],
    options: {
      known: { type: 'string' },
    },
    strict: false,
  })
  assert.deepEqual(nonStrictFallback, {
    positionals: ['positional', '1'],
    values: {},
  })

  assert.throws(
    () =>
      parseArgs({
        args: ['--unknown'],
        options: {},
        strict: true,
      }),
    /Unknown option/,
  )
})
