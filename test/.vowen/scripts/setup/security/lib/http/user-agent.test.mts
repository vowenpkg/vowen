import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  VOWEN_UTILITIES_NAME,
  VOWEN_UTILITIES_VERSION,
} from '../../../../../../../packages/pasta/src/constants/socket.mts'
import { withEnvSync } from '../../../../../../../packages/pasta/src/env/rewire.mts'
import {
  buildUserAgent,
  chainUserAgents,
  getSocketCallerUserAgent,
  sanitizeUserAgent,
} from '../../../../../../../.vowen/scripts/setup/security/lib/http/user-agent.mts'

const EXPECTED_ENV_SEGMENT = `node/${process.version} ${process.platform}/${process.arch}`
const EXPECTED_LIB_BASE = `vowen-utilities/${VOWEN_UTILITIES_VERSION} ${EXPECTED_ENV_SEGMENT}`

describe('user-agent.mts', () => {
  it('sanitizeUserAgent strips control characters, collapses whitespace, trims, and caps length', () => {
    assert.equal(sanitizeUserAgent(undefined), '')
    assert.equal(sanitizeUserAgent(''), '')
    assert.equal(sanitizeUserAgent('   \t\r\n  '), '')
    assert.equal(sanitizeUserAgent('\x00\x01\x1f\x7f\x80\x9f'), '')

    assert.equal(
      sanitizeUserAgent('  foo/1.0\r\nX-Injected: bad\t\tbar\x7f\x85baz  '),
      'foo/1.0 X-Injected: bad bar baz',
    )
    assert.equal(sanitizeUserAgent('café/1.0'), 'café/1.0')

    const exact = 'a'.repeat(256)
    assert.equal(sanitizeUserAgent(exact), exact)

    // Slicing at 256 leaves a trailing space that gets trimmed.
    const paddedAtBoundary = `${'a'.repeat(255)} bbb`
    assert.equal(sanitizeUserAgent(paddedAtBoundary), 'a'.repeat(255))

    const overMax = 'b'.repeat(300)
    assert.equal(sanitizeUserAgent(overMax), 'b'.repeat(256))
  })

  it('chainUserAgents sanitizes fragments, drops blanks, and collapses adjacent duplicates', () => {
    assert.equal(chainUserAgents([]), '')
    assert.equal(chainUserAgents([undefined, '', '  \r\n  ']), '')
    assert.equal(
      chainUserAgents([
        'vowen-purl-guard/0.1.0',
        'vowen-purl-guard/0.1.0',
        undefined,
        '  vlt/1.2.3\n',
        'vlt/1.2.3',
        'vowen-purl-guard/0.1.0',
      ]),
      'vowen-purl-guard/0.1.0 vlt/1.2.3 vowen-purl-guard/0.1.0',
    )
  })

  it('buildUserAgent formats scoped and unscoped package slugs with optional caller', () => {
    assert.equal(
      buildUserAgent({ name: 'sdxgen', version: '0.5.0' }),
      `sdxgen/0.5.0 ${EXPECTED_ENV_SEGMENT}`,
    )
    assert.equal(
      buildUserAgent({ name: VOWEN_UTILITIES_NAME, version: '6.0.0' }),
      `vowen-utilities/6.0.0 ${EXPECTED_ENV_SEGMENT}`,
    )
    assert.equal(
      buildUserAgent(
        { name: 'sdxgen', version: '0.5.0' },
        'embedded-by-foo/1.0\r\n',
      ),
      `sdxgen/0.5.0 ${EXPECTED_ENV_SEGMENT} embedded-by-foo/1.0`,
    )
    assert.equal(
      buildUserAgent({ name: 'sdxgen', version: '0.5.0' }, '  \r\n  '),
      `sdxgen/0.5.0 ${EXPECTED_ENV_SEGMENT}`,
    )
  })

  it('getSocketCallerUserAgent caches base UA and reads SOCKET_CALLER_USER_AGENT dynamically', t => {
    const previous = process.env['SOCKET_CALLER_USER_AGENT']
    t.after(() => {
      if (previous === undefined) {
        delete process.env['SOCKET_CALLER_USER_AGENT']
      } else {
        process.env['SOCKET_CALLER_USER_AGENT'] = previous
      }
    })

    delete process.env['SOCKET_CALLER_USER_AGENT']
    assert.equal(getSocketCallerUserAgent(), EXPECTED_LIB_BASE)

    process.env['SOCKET_CALLER_USER_AGENT'] = 'sdxgen/0.5.0\r\n'
    assert.equal(
      getSocketCallerUserAgent(),
      `${EXPECTED_LIB_BASE} sdxgen/0.5.0`,
    )

    process.env['SOCKET_CALLER_USER_AGENT'] = '   \t\n  '
    assert.equal(getSocketCallerUserAgent(), EXPECTED_LIB_BASE)

    withEnvSync({ SOCKET_CALLER_USER_AGENT: 'vlt/2.0.0' }, () => {
      assert.equal(getSocketCallerUserAgent(), `${EXPECTED_LIB_BASE} vlt/2.0.0`)
    })
  })
})
