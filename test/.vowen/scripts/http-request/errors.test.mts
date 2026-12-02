import assert from 'node:assert/strict'
import test from 'node:test'

import { enrichErrorMessage } from '../../../../.vowen/scripts/http-request/errors.mts'

function makeErrnoError(code?: string): NodeJS.ErrnoException {
  const err = new Error('network error') as NodeJS.ErrnoException
  if (code !== undefined) {
    err.code = code
  }
  return err
}

test('enrichErrorMessage formats known network error codes with guidance', () => {
  const cases: Array<[string, string[]]> = [
    [
      'ECONNREFUSED',
      [
        'GET request failed: https://example.test/api',
        'Connection refused. Server is unreachable.',
        'Network connectivity and firewall settings.',
      ],
    ],
    [
      'ENOTFOUND',
      [
        'DNS lookup failed. Cannot resolve hostname.',
        'Internet connection and DNS settings.',
      ],
    ],
    [
      'ETIMEDOUT',
      [
        'Connection timed out. Network or server issue.',
        'Check network connectivity and retry.',
      ],
    ],
    [
      'ECONNRESET',
      [
        'Connection reset by server. Possible network interruption.',
        'Retry the request.',
      ],
    ],
    [
      'EPIPE',
      [
        'Broken pipe. Server closed connection unexpectedly.',
        'Authentication credentials and permissions.',
      ],
    ],
    [
      'CERT_HAS_EXPIRED',
      [
        'SSL/TLS certificate error.',
        'System time and date are correct.',
        'Update CA certificates on your system.',
      ],
    ],
    [
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      [
        'SSL/TLS certificate error.',
        'System time and date are correct.',
        'Update CA certificates on your system.',
      ],
    ],
  ]

  for (const [code, expectedSnippets] of cases) {
    const message = enrichErrorMessage(
      'https://example.test/api',
      'GET',
      makeErrnoError(code),
    )
    for (const snippet of expectedSnippets) {
      assert.ok(
        message.includes(snippet),
        `Expected ${code} message to include "${snippet}", got:\n${message}`,
      )
    }
  }
})

test('enrichErrorMessage handles unknown codes and missing error code', () => {
  const withCode = enrichErrorMessage(
    'https://example.test/upload',
    'POST',
    makeErrnoError('EAI_AGAIN'),
  )
  assert.equal(
    withCode,
    'POST request failed: https://example.test/upload\n→ Error code: EAI_AGAIN',
  )

  const withoutCode = enrichErrorMessage(
    'https://example.test/item',
    'DELETE',
    makeErrnoError(undefined),
  )
  assert.equal(withoutCode, 'DELETE request failed: https://example.test/item')

  const emptyCode = enrichErrorMessage(
    'https://example.test/item',
    'PUT',
    makeErrnoError(''),
  )
  assert.equal(emptyCode, 'PUT request failed: https://example.test/item')
})
