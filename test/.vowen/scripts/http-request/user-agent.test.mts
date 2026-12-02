import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  buildUserAgent,
  chainUserAgents,
  getSocketCallerUserAgent,
  sanitizeUserAgent,
} from '../../../../.vowen/scripts/http-request/user-agent.mts'

test('sanitizeUserAgent returns empty string for nullish, empty, or control-only inputs', () => {
  assert.equal(sanitizeUserAgent(undefined), '')
  assert.equal(sanitizeUserAgent(''), '')
  assert.equal(sanitizeUserAgent('   \t\r\n  '), '')
  assert.equal(sanitizeUserAgent('\x00\x1f\x7f\x80\x9f'), '')
})

test('sanitizeUserAgent strips control chars, collapses whitespace, and caps length at 256', () => {
  assert.equal(
    sanitizeUserAgent('  foo/1.0\r\nX-Injected: 1\tbar\x7fbaz\x9fqux  '),
    'foo/1.0 X-Injected: 1 bar baz qux',
  )

  const exact256 = 'a'.repeat(256)
  assert.equal(sanitizeUserAgent(exact256), exact256)

  const over256WithSpaceAtBoundary = `${'a'.repeat(255)} bbbbb`
  const sanitized = sanitizeUserAgent(over256WithSpaceAtBoundary)
  assert.equal(sanitized.length, 255)
  assert.equal(sanitized, 'a'.repeat(255))

  const over256 = 'x'.repeat(300)
  assert.equal(sanitizeUserAgent(over256).length, 256)
})

test('chainUserAgents filters empties and collapses consecutive duplicates', () => {
  assert.equal(chainUserAgents([]), '')
  assert.equal(chainUserAgents([undefined, '', '  \r\n ']), '')
  assert.equal(
    chainUserAgents(['a/1', 'a/1', undefined, 'b/2', 'b/2', 'a/1']),
    'a/1 b/2 a/1',
  )
})

test('buildUserAgent formats scoped and unscoped packages with optional caller', () => {
  const suffix = `node/${process.version} ${process.platform}/${process.arch}`

  assert.equal(
    buildUserAgent({ name: '@vowen/utilities', version: '6.0.0' }),
    `vowen-utilities/6.0.0 ${suffix}`,
  )

  assert.equal(
    buildUserAgent(
      { name: 'sdxgen', version: '0.5.0' },
      'embedded-by-foo/1\r\n',
    ),
    `sdxgen/0.5.0 ${suffix} embedded-by-foo/1`,
  )

  assert.equal(
    buildUserAgent({ name: 'sdxgen', version: '0.5.0' }, '   '),
    `sdxgen/0.5.0 ${suffix}`,
  )
})

test('getSocketCallerUserAgent caches base UA and reads SOCKET_CALLER_USER_AGENT dynamically', t => {
  const prevCaller = process.env['SOCKET_CALLER_USER_AGENT']
  const prevName = process.env['INLINED_LIB_NAME']
  const prevVersion = process.env['INLINED_LIB_VERSION']
  t.after(() => {
    if (prevCaller === undefined) {
      delete process.env['SOCKET_CALLER_USER_AGENT']
    } else {
      process.env['SOCKET_CALLER_USER_AGENT'] = prevCaller
    }
    if (prevName === undefined) {
      delete process.env['INLINED_LIB_NAME']
    } else {
      process.env['INLINED_LIB_NAME'] = prevName
    }
    if (prevVersion === undefined) {
      delete process.env['INLINED_LIB_VERSION']
    } else {
      process.env['INLINED_LIB_VERSION'] = prevVersion
    }
  })

  delete process.env['INLINED_LIB_NAME']
  delete process.env['INLINED_LIB_VERSION']
  delete process.env['SOCKET_CALLER_USER_AGENT']

  const baseUa = getSocketCallerUserAgent()
  const suffix = `node/${process.version} ${process.platform}/${process.arch}`
  assert.equal(baseUa, `socketsecurity-lib/0.0.0 ${suffix}`)

  process.env['SOCKET_CALLER_USER_AGENT'] = 'sdxgen/0.5.0'
  assert.equal(getSocketCallerUserAgent(), `${baseUa} sdxgen/0.5.0`)

  process.env['SOCKET_CALLER_USER_AGENT'] = '   \r\n  '
  assert.equal(getSocketCallerUserAgent(), baseUa)

  process.env['SOCKET_CALLER_USER_AGENT'] = 'cli/1.0\r\nEvil: header'
  assert.equal(getSocketCallerUserAgent(), `${baseUa} cli/1.0 Evil: header`)
})
