import assert from 'node:assert/strict'
import test from 'node:test'

import {
  npmAuthUsage,
  parseNpmAuthArgs,
} from '../../../../../.vowen/scripts/npm/auth/arguments.mts'

test('npmAuthUsage describes credential precedence and supported options', () => {
  const usage = npmAuthUsage()
  assert.match(usage, /^Usage: npm-auth \[--browser-id <id>\]/m)
  assert.match(usage, /VOWEN_NPM_1PASSWORD_REF/)
  assert.match(usage, /--browser-id\s+select a browser/)
  assert.match(usage, /Auth-gated operations:/)
})

test('parseNpmAuthArgs handles empty and passthrough arguments', () => {
  assert.deepEqual(parseNpmAuthArgs([]), {
    browserId: undefined,
    argv: [],
  })

  assert.deepEqual(parseNpmAuthArgs(['publish', '--tag', 'next']), {
    browserId: undefined,
    argv: ['publish', '--tag', 'next'],
  })
})

test('parseNpmAuthArgs extracts --browser-id in space and equals forms', () => {
  assert.deepEqual(parseNpmAuthArgs(['--browser-id', 'chrome-main', 'login']), {
    browserId: 'chrome-main',
    argv: ['login'],
  })

  assert.deepEqual(
    parseNpmAuthArgs(['status', '--browser-id=chrome-alt', '--json']),
    {
      browserId: 'chrome-alt',
      argv: ['status', '--json'],
    },
  )
})

test('parseNpmAuthArgs rejects missing, flag-like, blank, and duplicate --browser-id values', () => {
  assert.throws(
    () => parseNpmAuthArgs(['--browser-id']),
    /npm:auth --browser-id requires one non-empty browser ID\./,
  )

  assert.throws(
    () => parseNpmAuthArgs(['--browser-id', '--dry-run']),
    /npm:auth --browser-id requires one non-empty browser ID\./,
  )

  assert.throws(
    () => parseNpmAuthArgs(['--browser-id', '']),
    /npm:auth --browser-id requires one non-empty browser ID\./,
  )

  assert.throws(
    () => parseNpmAuthArgs(['--browser-id', '   ']),
    /npm:auth accepts one non-empty --browser-id value\./,
  )

  assert.throws(
    () => parseNpmAuthArgs(['--browser-id=']),
    /npm:auth accepts one non-empty --browser-id value\./,
  )

  assert.throws(
    () => parseNpmAuthArgs(['--browser-id', 'one', '--browser-id=two']),
    /npm:auth accepts one non-empty --browser-id value\./,
  )
})
