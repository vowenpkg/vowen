import assert from 'node:assert/strict'
import test from 'node:test'

import { scanSuccessOutput } from '../../../../.vowen/scripts/checks/success-output.mts'

test('returns parse-error on invalid syntax', () => {
  assert.deepEqual(scanSuccessOutput('const ='), [
    { kind: 'parse-error', line: 1 },
  ])
})

test('ignores success calls when logger is not from getDefaultLogger', () => {
  const source = [
    "import { otherHelper } from './logger/default'",
    "import { getDefaultLogger } from './unrelated/module'",
    'const logger = otherHelper()',
    'const fallback = getDefaultLogger()',
    "logger.success('ignored')",
    'logger()',
    'fallback.info("ok")',
    "getDefaultLogger().success('not a variable identifier')",
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(source), [])
})

test('detects unguarded logger.success with exact, suffix, and aliased imports', () => {
  const source = [
    "import { getDefaultLogger } from 'logger/default'",
    "import { getDefaultLogger as makeLogger } from '../utils/logger/default.mts'",
    "import { something } from './logger/default.mts'",
    'const a = getDefaultLogger()',
    'const b = makeLogger()',
    'const c = something()',
    "a.success('first')",
    "b['success']('second')",
    "c.success('third')",
  ].join('\r\n')

  assert.deepEqual(scanSuccessOutput(source), [
    { kind: 'success-output', line: 7 },
    { kind: 'success-output', line: 8 },
  ])
})

test('respects !isAgent() and cond && !isAgent() guards, and flags agent-only branches', () => {
  const source = [
    "import { getDefaultLogger } from '../../../logger/default.mts'",
    "import { isAgent as runningAsAgent } from '../../../env/agents'",
    'const logger = getDefaultLogger()',
    'if (!runningAsAgent()) {',
    "  logger.success('human only')",
    '} else {',
    "  logger.success('agent branch')",
    '}',
    'if (runningAsAgent()) {',
    "  logger.success('explicit agent branch')",
    '} else {',
    "  logger.success('else human branch')",
    '}',
    'if (Boolean(1) && !runningAsAgent()) {',
    "  logger.success('guarded with logical and')",
    '}',
    'if (Boolean(1) || !runningAsAgent()) {',
    "  logger.success('logical or does not guarantee human')",
    '}',
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(source), [
    { kind: 'success-output', line: 7 },
    { kind: 'success-output', line: 10 },
    { kind: 'success-output', line: 18 },
  ])
})

test('resets human guard inside nested functions', () => {
  const source = [
    "import { getDefaultLogger } from './logger/default'",
    "import { isAgent } from './env/agents'",
    'const logger = getDefaultLogger()',
    'if (!isAgent()) {',
    '  const nested = () => {',
    "    logger.success('function may run later')",
    '  }',
    '  nested()',
    '}',
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(source), [
    { kind: 'success-output', line: 6 },
  ])
})

test('tracks lexical logger shadowing across blocks, declarations, and parameters', () => {
  const source = [
    "import { getDefaultLogger } from './logger/default'",
    'const logger = getDefaultLogger()',
    'const shadowed = getDefaultLogger()',
    'const plain = 123',
    '{',
    '  const logger = plain',
    "  logger.success('shadowed in block')",
    '}',
    'function fn(logger = plain, ...rest) {',
    "  logger.success('shadowed by default param')",
    '  return rest',
    '}',
    'function fnObj({ a: shadowed }) {',
    "  shadowed.success('shadowed by object pattern param')",
    '}',
    'function fnArr([, shadowed]) {',
    "  shadowed.success('shadowed by array pattern with hole')",
    '}',
    'const { shadowed: alias } = { shadowed: 1 }',
    "logger.success('outer logger still active')",
    'fn(); fnObj({ a: 1 }); fnArr([1, 2]); void alias',
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(source), [
    { kind: 'success-output', line: 20 },
  ])
})

test('disables isAgent guard if isAgent is shadowed by a variable', () => {
  const source = [
    "import { getDefaultLogger } from './logger/default'",
    "import { isAgent } from './env/agents'",
    'const logger = getDefaultLogger()',
    'function helper() {',
    '  const [isAgent] = [() => false]',
    '  return isAgent',
    '}',
    'if (!isAgent()) {',
    "  logger.success('guard invalidated by shadow')",
    '}',
    'helper()',
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(source), [
    { kind: 'success-output', line: 9 },
  ])
})

test('disables isAgent guard if isAgent is shadowed by a function parameter or catch binding', () => {
  const fnShadowSource = [
    "import { getDefaultLogger } from './logger/default'",
    "import { isAgent } from './env/agents'",
    'const logger = getDefaultLogger()',
    'function wrapper(...isAgent) {',
    '  return isAgent',
    '}',
    'if (!isAgent()) {',
    "  logger.success('guard invalidated by param shadow')",
    '}',
    'wrapper()',
  ].join('\n')

  const catchShadowSource = [
    "import { getDefaultLogger } from './logger/default'",
    "import { isAgent } from './env/agents'",
    'const logger = getDefaultLogger()',
    'try { throw new Error() } catch (isAgent) { void isAgent }',
    'try {} catch {}',
    'if (!isAgent()) {',
    "  logger.success('guard invalidated by catch shadow')",
    '}',
  ].join('\n')

  assert.deepEqual(scanSuccessOutput(fnShadowSource), [
    { kind: 'success-output', line: 8 },
  ])
  assert.deepEqual(scanSuccessOutput(catchShadowSource), [
    { kind: 'success-output', line: 7 },
  ])
})
