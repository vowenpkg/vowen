import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseKeychainDiagnosticLog,
  runKeychainDiagnostic,
} from '../../../../../.vowen/scripts/auth/keychain/diagnostics.mts'
import type { KeychainDiagnosticRuntime } from '../../../../../.vowen/scripts/auth/keychain/diagnostics.mts'

test('parseKeychainDiagnosticLog rejects oversized, invalid, or non-object log payloads', () => {
  const oversized = `[${'"a"'.repeat(22_000)}]`
  assert.ok(Buffer.byteLength(oversized, 'utf8') > 64 * 1024)
  assert.equal(parseKeychainDiagnosticLog(oversized), 'unavailable')
  assert.equal(parseKeychainDiagnosticLog('{not-json'), 'unavailable')
  assert.equal(parseKeychainDiagnosticLog('{"entries":[]}'), 'unavailable')
  assert.equal(parseKeychainDiagnosticLog('[123]'), 'unavailable')
  assert.equal(parseKeychainDiagnosticLog('[null]'), 'unavailable')
  assert.equal(parseKeychainDiagnosticLog('[[]]'), 'unavailable')
})

test('parseKeychainDiagnosticLog detects authorization denials for security and securityd only', () => {
  assert.equal(parseKeychainDiagnosticLog('[]'), 'no-recent-denial')

  assert.equal(
    parseKeychainDiagnosticLog(
      JSON.stringify([
        {
          processImagePath: '/usr/bin/security',
          eventMessage: 'CSSMERR_DL_OPERATION_AUTH_DENIED',
        },
      ]),
    ),
    'authorization-denied',
  )

  assert.equal(
    parseKeychainDiagnosticLog(
      JSON.stringify([
        {
          processImagePath: String.raw`C:\System\securityd`,
          eventMessage:
            'failed with CSSMERR_CSP_OPERATION_AUTH_DENIED due to INTEGRITY check',
        },
      ]),
    ),
    'authorization-denied',
  )

  assert.equal(
    parseKeychainDiagnosticLog(
      JSON.stringify([
        {
          processImagePath: '/usr/bin/security',
          eventMessage: 'CSSMERR_CSP_OPERATION_AUTH_DENIED without keyword',
        },
        {
          processImagePath: '/usr/bin/other',
          eventMessage: 'CSSMERR_DL_OPERATION_AUTH_DENIED',
        },
        {
          processImagePath: 42,
          eventMessage: 'CSSMERR_DL_OPERATION_AUTH_DENIED',
        },
        {
          processImagePath: '/usr/bin/securityd',
          eventMessage: 99,
        },
      ]),
    ),
    'no-recent-denial',
  )
})

test('runKeychainDiagnostic handles unsupported platforms, command failures, oversized output, and valid logs', () => {
  const unsupported = runKeychainDiagnostic({
    platform: 'linux',
    run: () => {
      throw new Error('should not execute')
    },
  })
  assert.deepEqual(unsupported, {
    status: 'unsupported',
    lookbackMinutes: 5,
    evidenceScope: 'system-logs',
    attribution: 'unknown',
    credentialValuesRead: false,
  })

  let capturedArgs: string[] | undefined
  let capturedCommand: string | undefined
  let capturedOptions:
    | Parameters<KeychainDiagnosticRuntime['run']>[2]
    | undefined
  const denied = runKeychainDiagnostic({
    platform: 'darwin',
    run: (command, args, options) => {
      capturedCommand = command
      capturedArgs = args
      capturedOptions = options
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            processImagePath: '/usr/libexec/securityd',
            eventMessage: 'CSSMERR_DL_OPERATION_AUTH_DENIED',
          },
        ]),
      }
    },
  })
  assert.equal(capturedCommand, '/usr/bin/log')
  assert.deepEqual(capturedOptions, {
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 5000,
    maxBuffer: 64 * 1024,
  })
  assert.equal(capturedArgs?.[0], 'show')
  assert.equal(capturedArgs?.[1], '--last')
  assert.equal(capturedArgs?.[2], '5m')
  assert.equal(denied.status, 'authorization-denied')

  assert.equal(
    runKeychainDiagnostic({
      platform: 'darwin',
      run: () => ({ status: 0, error: new Error('timed out'), stdout: '[]' }),
    }).status,
    'unavailable',
  )

  assert.equal(
    runKeychainDiagnostic({
      platform: 'darwin',
      run: () => ({ status: 1, stdout: '[]' }),
    }).status,
    'unavailable',
  )

  assert.equal(
    runKeychainDiagnostic({
      platform: 'darwin',
      run: () => ({ status: 0, stdout: undefined }),
    }).status,
    'unavailable',
  )

  assert.equal(
    runKeychainDiagnostic({
      platform: 'darwin',
      run: () => ({ status: 0, stdout: 'x'.repeat(64 * 1024 + 1) }),
    }).status,
    'unavailable',
  )

  assert.equal(
    runKeychainDiagnostic({
      platform: 'darwin',
      run: () => {
        throw new Error('spawn failed')
      },
    }).status,
    'unavailable',
  )

  const fallback = runKeychainDiagnostic()
  assert.equal(fallback.lookbackMinutes, 5)
  assert.equal(fallback.evidenceScope, 'system-logs')
  assert.equal(fallback.attribution, 'unknown')
  assert.equal(fallback.credentialValuesRead, false)
  assert.ok(
    fallback.status === 'unsupported' ||
      fallback.status === 'unavailable' ||
      fallback.status === 'no-recent-denial' ||
      fallback.status === 'authorization-denied',
  )
})
