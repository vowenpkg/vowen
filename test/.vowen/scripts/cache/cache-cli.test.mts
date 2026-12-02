import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  appendGithubOutputLines,
  composeRestoreOutputLines,
  expandFlagValues,
  isExactKeyMatch,
  logCacheCliError,
  logCacheCliLine,
  parseCacheCliArgs,
} from '../../../../.vowen/scripts/cache/cache-cli.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

test('logCacheCliLine and logCacheCliError forward messages to the default logger', t => {
  const logger = getDefaultLogger()
  const logged: unknown[][] = []
  const errored: unknown[][] = []
  t.mock.method(logger, 'log', (...args: unknown[]) => {
    logged.push(args)
    return logger
  })
  t.mock.method(logger, 'error', (...args: unknown[]) => {
    errored.push(args)
    return logger
  })

  logCacheCliLine('cache restored')
  logCacheCliError('cache failed')

  assert.deepEqual(logged, [['cache restored']])
  assert.deepEqual(errored, [['cache failed']])
})

test('expandFlagValues splits lines, trims entries, and drops empty lines', () => {
  assert.deepEqual(expandFlagValues([]), [])
  assert.deepEqual(
    expandFlagValues(['  /tmp/a \r\n\n  /tmp/b\t\n   \n/tmp/c  ']),
    ['/tmp/a', '/tmp/b', '/tmp/c'],
  )
  assert.deepEqual(expandFlagValues(['one', '  ', 'two\nthree']), [
    'one',
    'two',
    'three',
  ])
})

test('parseCacheCliArgs parses restore and save flags and rejects invalid invocations', () => {
  assert.deepEqual(
    parseCacheCliArgs(
      [
        '--path',
        ' .pnpm-store \n dist ',
        '--path',
        'target',
        '--key',
        '  vowen-linux-abc  ',
        '--restore-key',
        'vowen-linux-\r\nvowen-',
        '--fail-on-miss',
      ],
      { allowRestoreKeys: true, command: 'restore' },
    ),
    {
      args: {
        key: 'vowen-linux-abc',
        paths: ['.pnpm-store', 'dist', 'target'],
        restoreKeys: ['vowen-linux-', 'vowen-'],
      },
    },
  )

  assert.deepEqual(
    parseCacheCliArgs(['--path', 'cache', '--key', 'save-key'], {
      allowRestoreKeys: false,
      command: 'save',
    }),
    {
      args: {
        key: 'save-key',
        paths: ['cache'],
        restoreKeys: [],
      },
    },
  )

  const unknownRestore = parseCacheCliArgs(['--unknown'], {
    allowRestoreKeys: true,
    command: 'restore',
  })
  assert.match(unknownRestore.usageError ?? '', /Unrecognized arguments/)
  assert.match(
    unknownRestore.usageError ?? '',
    /\[--restore-key <prefix>\]\.\.\./,
  )

  const failOnMissSave = parseCacheCliArgs(
    ['--path', 'cache', '--key', 'k', '--fail-on-miss'],
    { allowRestoreKeys: false, command: 'save' },
  )
  assert.match(failOnMissSave.usageError ?? '', /Unrecognized arguments/)
  assert.doesNotMatch(
    failOnMissSave.usageError ?? '',
    /\[--restore-key <prefix>\]/,
  )

  const positional = parseCacheCliArgs(
    ['extra', '--path', 'cache', '--key', 'k'],
    {
      allowRestoreKeys: true,
      command: 'restore',
    },
  )
  assert.match(positional.usageError ?? '', /Unrecognized arguments/)

  const missingPath = parseCacheCliArgs(['--key', 'k'], {
    allowRestoreKeys: true,
    command: 'restore',
  })
  assert.match(missingPath.usageError ?? '', /No cache paths given/)

  const blankKey = parseCacheCliArgs(['--path', 'cache', '--key', '   '], {
    allowRestoreKeys: true,
    command: 'restore',
  })
  assert.match(blankKey.usageError ?? '', /No cache key given/)

  const missingKey = parseCacheCliArgs(['--path', 'cache'], {
    allowRestoreKeys: false,
    command: 'save',
  })
  assert.match(missingKey.usageError ?? '', /No cache key given/)

  const restoreKeyOnSave = parseCacheCliArgs(
    ['--path', 'cache', '--key', 'k', '--restore-key', 'k-'],
    { allowRestoreKeys: false, command: 'save' },
  )
  assert.match(
    restoreKeyOnSave.usageError ?? '',
    /--restore-key is a restore-only flag/,
  )
})

test('isExactKeyMatch and composeRestoreOutputLines format hit, partial, and miss outputs', () => {
  assert.equal(isExactKeyMatch('Cache-Key', undefined), false)
  assert.equal(isExactKeyMatch('Cache-Key', 'cache-key'), true)
  assert.equal(isExactKeyMatch('Cache-Key', 'cache-'), false)

  assert.deepEqual(composeRestoreOutputLines('Cache-Key', 'cache-key'), [
    'cache-primary-key=Cache-Key',
    'cache-matched-key=cache-key',
    'cache-hit=true',
  ])
  assert.deepEqual(composeRestoreOutputLines('Cache-Key', 'cache-'), [
    'cache-primary-key=Cache-Key',
    'cache-matched-key=cache-',
    'cache-hit=false',
  ])
  assert.deepEqual(composeRestoreOutputLines('Cache-Key', undefined), [
    'cache-primary-key=Cache-Key',
    'cache-matched-key=',
    'cache-hit=false',
  ])
})

test('appendGithubOutputLines writes lines only when GITHUB_OUTPUT is configured', t => {
  const calls: Array<{ data: string; file: string }> = []
  appendGithubOutputLines(['a=1'], {
    appendFile: (file, data) => calls.push({ data, file }),
    env: {},
  })
  assert.deepEqual(calls, [])

  appendGithubOutputLines(['a=1', 'b=2'], {
    appendFile: (file, data) => calls.push({ data, file }),
    env: { GITHUB_OUTPUT: '/tmp/gh-out' },
  })
  assert.deepEqual(calls, [
    { data: 'a=1\n', file: '/tmp/gh-out' },
    { data: 'b=2\n', file: '/tmp/gh-out' },
  ])

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-cli-'))
  const outFile = path.join(dir, 'github-output.txt')
  const prev = process.env['GITHUB_OUTPUT']
  t.after(() => {
    if (prev === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prev
    }
    rmSync(dir, { recursive: true, force: true })
  })

  delete process.env['GITHUB_OUTPUT']
  appendGithubOutputLines(['ignored=true'])

  process.env['GITHUB_OUTPUT'] = outFile
  appendGithubOutputLines(['cache-hit=true', 'cache-matched-key=k'])
  assert.equal(
    readFileSync(outFile, 'utf8'),
    'cache-hit=true\ncache-matched-key=k\n',
  )
})
