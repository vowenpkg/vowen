import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  debugNs,
  errorMessage,
  getDefaultLogger,
  isDebugNs,
  joinAnd,
  normalizePath,
  safeDeleteSync,
  spawnSync,
} from '../../../../../../template/base/universal/.git-hooks/_shared/runtime.mts'

test('normalizePath is re-exported and normalizes separators', () => {
  assert.equal(normalizePath('a\\b/../c'), 'a/c')
})

test('spawnSync defaults encoding based on stdioString and respects explicit encoding', () => {
  const utf8Result = spawnSync(process.execPath, [
    '-e',
    'process.stdout.write("ok")',
  ])
  assert.equal(utf8Result.status, 0)
  assert.equal(utf8Result.stdout, 'ok')

  const bufferResult = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("ok")'],
    { stdioString: false },
  )
  assert.equal(bufferResult.status, 0)
  assert.equal(Buffer.isBuffer(bufferResult.stdout), true)
  assert.equal(bufferResult.stdout.toString('utf8'), 'ok')

  const explicitResult = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("ok")'],
    { encoding: 'latin1', stdioString: false },
  )
  assert.equal(explicitResult.status, 0)
  assert.equal(explicitResult.stdout, 'ok')
})

test('errorMessage handles Error instances, nullish values, empty strings, plain objects, and primitives', () => {
  assert.equal(errorMessage(new Error('bad input')), 'bad input')
  assert.equal(errorMessage(new Error('')), 'Unknown error')
  assert.equal(errorMessage(null), 'Unknown error')
  assert.equal(errorMessage(undefined), 'Unknown error')
  assert.equal(errorMessage(''), 'Unknown error')
  assert.equal(errorMessage({}), 'Unknown error')
  assert.equal(errorMessage('plain failure'), 'plain failure')
  assert.equal(errorMessage(42), '42')
})

test('isDebugNs and debugNs respect DEBUG namespaces', t => {
  const previousDebug = process.env['DEBUG']
  t.after(() => {
    if (previousDebug === undefined) {
      delete process.env['DEBUG']
    } else {
      process.env['DEBUG'] = previousDebug
    }
  })

  const errors: string[] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  })

  delete process.env['DEBUG']
  assert.equal(isDebugNs('hooks'), false)
  debugNs('hooks', 'hidden %s', 'msg')
  assert.equal(errors.length, 0)

  process.env['DEBUG'] = 'alpha,hooks beta'
  assert.equal(isDebugNs('hooks'), true)
  assert.equal(isDebugNs('beta'), true)
  assert.equal(isDebugNs('gamma'), false)
  assert.equal(isDebugNs(undefined), false)
  debugNs('hooks', 'visible %d', 7)
  assert.deepEqual(errors, ['hooks visible 7'])

  process.env['DEBUG'] = '*'
  assert.equal(isDebugNs(undefined), true)
  assert.equal(isDebugNs('anything'), true)
})

test('getDefaultLogger formats messages across all log methods', t => {
  const previousDebug = process.env['DEBUG']
  t.after(() => {
    if (previousDebug === undefined) {
      delete process.env['DEBUG']
    } else {
      process.env['DEBUG'] = previousDebug
    }
  })

  const errCalls: unknown[][] = []
  const logCalls: unknown[][] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    errCalls.push(args)
  })
  t.mock.method(console, 'log', (...args: unknown[]) => {
    logCalls.push(args)
  })

  const logger = getDefaultLogger()
  delete process.env['DEBUG']
  logger.debug('suppressed')
  assert.equal(errCalls.length, 0)

  process.env['DEBUG'] = '*'
  logger.debug('dbg %s', 'one')
  logger.error('err', 1)
  logger.fail('failed %s', 'step')
  logger.info('info %d', 2)
  logger.success('done %s', 'ok')
  logger.warn('careful %s', 'now')
  logger.substep('sub %s', 'item')

  assert.deepEqual(errCalls, [
    ['dbg one'],
    ['err', 1],
    ['✖ failed step'],
    ['ℹ info 2'],
    ['✔ done ok'],
    ['⚠ careful now'],
  ])
  assert.deepEqual(logCalls, [['  sub item']])
})

test('safeDeleteSync removes directories recursively', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-runtime-del-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const nested = path.join(root, 'nested')
  mkdirSync(nested, { recursive: true })
  writeFileSync(path.join(nested, 'file.txt'), 'hello')

  safeDeleteSync(nested)
  assert.equal(existsSync(nested), false)
})

test('joinAnd formats English conjunction lists', () => {
  assert.equal(joinAnd([]), '')
  assert.equal(joinAnd(['alpha']), 'alpha')
  assert.equal(joinAnd(['alpha', 'beta']), 'alpha and beta')
  assert.equal(joinAnd(['alpha', 'beta', 'gamma']), 'alpha, beta, and gamma')
})
