import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import {
  debugNs,
  getDefaultLogger,
  isDebugNs,
  spawnSync,
} from '../../template/base/universal/.git-hooks/_shared/runtime.mts'

test('uses string output by default and supports raw buffers', () => {
  const text = spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'])
  const bytes = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("ok")'],
    {
      stdioString: false,
    },
  )

  assert.equal(text.stdout, 'ok')
  assert.deepEqual(bytes.stdout, Buffer.from('ok'))
})

test('returns one logger instance and preserves formatted hook output', () => {
  const logger = getDefaultLogger()
  const originalError = console.error
  const originalLog = console.log
  const errors: unknown[][] = []
  const logs: unknown[][] = []

  console.error = (...args) => errors.push(args)
  console.log = (...args) => logs.push(args)
  try {
    assert.equal(getDefaultLogger(), logger)
    logger.fail('Push blocked: %s', 'validation')
    logger.substep('Run: %s', 'pnpm test')
  } finally {
    console.error = originalError
    console.log = originalLog
  }

  assert.deepEqual(errors, [['✖ Push blocked: validation']])
  assert.deepEqual(logs, [['  Run: pnpm test']])
})

test('gates debug output by DEBUG namespace', () => {
  const previousDebug = process.env['DEBUG']
  const originalError = console.error
  const errors: unknown[][] = []
  console.error = (...args) => errors.push(args)

  try {
    process.env['DEBUG'] = 'other'
    assert.equal(isDebugNs('hooks'), false)
    debugNs('hooks', 'hidden')
    assert.deepEqual(errors, [])

    process.env['DEBUG'] = 'hooks'
    assert.equal(isDebugNs('hooks'), true)
    debugNs('hooks', 'Checking %s', 'commit')
    assert.deepEqual(errors, [['hooks Checking commit']])

    process.env['DEBUG'] = '*'
    getDefaultLogger().debug('Checking %s', 'commit')
    assert.deepEqual(errors, [['hooks Checking commit'], ['Checking commit']])
  } finally {
    if (previousDebug === undefined) {
      delete process.env['DEBUG']
    } else {
      process.env['DEBUG'] = previousDebug
    }
    console.error = originalError
  }
})
