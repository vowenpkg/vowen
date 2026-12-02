import assert from 'node:assert/strict'
import * as realFs from 'node:fs'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { withEnv, withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import {
  safeDelete as realSafeDelete,
  safeDeleteSync as realSafeDeleteSync,
} from '../../../../.vowen/scripts/fs/safe.mts'

interface CaptureCall {
  command: string
  args: string[]
  cwd: string
  options: Record<string, unknown>
}

interface CaptureResult {
  code: number
  stdout: string
  stderr: string
}

interface LogCall {
  level: 'fail' | 'info' | 'warn'
  message: string
}

interface NotarizeMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    command: string,
    args: string[],
    cwd: string,
    options: Record<string, unknown>,
  ) => Promise<CaptureResult> | CaptureResult
  chmodSyncImpl: typeof realFs.chmodSync
  logs: LogCall[]
  mkdtempAsyncImpl: typeof realFs.promises.mkdtemp
  mkdtempSyncImpl: typeof realFs.mkdtempSync
  realFs: typeof realFs
  safeDeleteCalls: unknown[]
  safeDeleteImpl: typeof realSafeDelete
  safeDeleteSyncCalls: unknown[]
  safeDeleteSyncImpl: typeof realSafeDeleteSync
  writeFileSyncImpl: typeof realFs.writeFileSync
}

const MOCK_KEY = Symbol.for('vowen.test.appleNotarizeMocks')
const VALID_SUBMISSION_ID = '11111111-2222-4333-8444-555555555555'

const mockState: NotarizeMockState = {
  captureCalls: [],
  captureHandler: async () => ({ code: 0, stdout: '', stderr: '' }),
  chmodSyncImpl: realFs.chmodSync,
  logs: [],
  mkdtempAsyncImpl: realFs.promises.mkdtemp,
  mkdtempSyncImpl: realFs.mkdtempSync,
  realFs,
  safeDeleteCalls: [],
  safeDeleteImpl: realSafeDelete,
  safeDeleteSyncCalls: [],
  safeDeleteSyncImpl: realSafeDeleteSync,
  writeFileSyncImpl: realFs.writeFileSync,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:notarize-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleNotarizeMocks')]
          export function chmodSync(...args) {
            return state.chmodSyncImpl(...args)
          }
          export function mkdtempSync(...args) {
            return state.mkdtempSyncImpl(...args)
          }
          export function writeFileSync(...args) {
            return state.writeFileSyncImpl(...args)
          }
          export const promises = {
            ...state.realFs.promises,
            mkdtemp: (...args) => state.mkdtempAsyncImpl(...args),
          }
        `,
      }
    }
    if (url === 'mock:notarize-safe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleNotarizeMocks')]
          export async function safeDelete(target, options) {
            state.safeDeleteCalls.push(target)
            return await state.safeDeleteImpl(target, options)
          }
          export function safeDeleteSync(target, options) {
            state.safeDeleteSyncCalls.push(target)
            return state.safeDeleteSyncImpl(target, options)
          }
        `,
      }
    }
    if (url === 'mock:notarize-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleNotarizeMocks')]
          export function getDefaultLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:notarize-capture') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleNotarizeMocks')]
          export async function captureAppleCommand(command, args, cwd, options = {}) {
            state.captureCalls.push({ command, args, cwd, options })
            return await state.captureHandler(command, args, cwd, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/apple/notarize.mts')) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:notarize-fs' }
      }
      if (specifier === '../fs/safe.mts') {
        return { shortCircuit: true, url: 'mock:notarize-safe' }
      }
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:notarize-logger' }
      }
      if (specifier === '../registry/apple/capture.mts') {
        return { shortCircuit: true, url: 'mock:notarize-capture' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  hasNotarizeCredentialsInEnv,
  isNotarytoolSubmitResult,
  notarizeMachO,
  readNotarizeCredentialsFromEnv,
  selectNotarytoolArgs,
} = await import('../../../../.vowen/scripts/apple/notarize.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.captureCalls.length = 0
  mockState.captureHandler = async () => ({ code: 0, stdout: '', stderr: '' })
  mockState.chmodSyncImpl = realFs.chmodSync
  mockState.logs.length = 0
  mockState.mkdtempAsyncImpl = realFs.promises.mkdtemp
  mockState.mkdtempSyncImpl = realFs.mkdtempSync
  mockState.safeDeleteCalls.length = 0
  mockState.safeDeleteImpl = realSafeDelete
  mockState.safeDeleteSyncCalls.length = 0
  mockState.safeDeleteSyncImpl = realSafeDeleteSync
  mockState.writeFileSyncImpl = realFs.writeFileSync
}

function withPlatform<T>(
  platform: NodeJS.Platform,
  fn: () => T | Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: original.enumerable,
    value: platform,
    writable: true,
  })
  return Promise.resolve(fn()).finally(() => {
    Object.defineProperty(process, 'platform', original)
  })
}

const EMPTY_CREDENTIAL_ENV = {
  APPLE_APP_SPECIFIC_PASSWORD: undefined,
  APPLE_ASC_ISSUER_ID: undefined,
  APPLE_ASC_KEY_ID: undefined,
  APPLE_ASC_KEY_P8_B64: undefined,
  APPLE_ID: undefined,
  APPLE_TEAM_ID: undefined,
}

test('isNotarytoolSubmitResult checks object shape for id or status', () => {
  assert.equal(isNotarytoolSubmitResult(null), false)
  assert.equal(isNotarytoolSubmitResult('Accepted'), false)
  assert.equal(isNotarytoolSubmitResult({}), false)
  assert.equal(isNotarytoolSubmitResult({ id: VALID_SUBMISSION_ID }), true)
  assert.equal(isNotarytoolSubmitResult({ status: 'Accepted' }), true)
  assert.equal(
    isNotarytoolSubmitResult({ id: VALID_SUBMISSION_ID, status: 'Accepted' }),
    true,
  )
})

test('selectNotarytoolArgs formats App Store Connect and Apple ID arguments', () => {
  assert.deepEqual(
    selectNotarytoolArgs('/tmp/app.zip', {
      issuerId: 'issuer-123',
      keyId: 'KEY123',
      keyPath: '/tmp/AuthKey.p8',
    }),
    [
      'notarytool',
      'submit',
      '/tmp/app.zip',
      '--key',
      '/tmp/AuthKey.p8',
      '--key-id',
      'KEY123',
      '--issuer',
      'issuer-123',
      '--wait',
      '--output-format',
      'json',
    ],
  )

  assert.deepEqual(
    selectNotarytoolArgs('/tmp/app.zip', {
      appleId: 'dev@example.com',
      password: 'app-password',
      teamId: 'TEAM123456',
    }),
    [
      'notarytool',
      'submit',
      '/tmp/app.zip',
      '--apple-id',
      'dev@example.com',
      '--password',
      'app-password',
      '--team-id',
      'TEAM123456',
      '--wait',
      '--output-format',
      'json',
    ],
  )
})

test('hasNotarizeCredentialsInEnv and readNotarizeCredentialsFromEnv handle ASC, Apple ID, precedence, and incomplete sets', t => {
  resetMocks()

  const emptyResult = withEnvSync(EMPTY_CREDENTIAL_ENV, () => {
    assert.equal(hasNotarizeCredentialsInEnv(), false)
    return readNotarizeCredentialsFromEnv()
  })
  assert.equal(emptyResult, undefined)

  const partialResult = withEnvSync(
    {
      ...EMPTY_CREDENTIAL_ENV,
      APPLE_ASC_KEY_ID: 'KEY123',
      APPLE_ASC_ISSUER_ID: '   ',
      APPLE_ASC_KEY_P8_B64: Buffer.from('key').toString('base64'),
      APPLE_ID: 'dev@example.com',
      APPLE_TEAM_ID: 'TEAM123456',
    },
    () => {
      assert.equal(hasNotarizeCredentialsInEnv(), false)
      return readNotarizeCredentialsFromEnv()
    },
  )
  assert.equal(partialResult, undefined)

  const appleIdCreds = withEnvSync(
    {
      ...EMPTY_CREDENTIAL_ENV,
      APPLE_ID: '  dev@example.com  ',
      APPLE_APP_SPECIFIC_PASSWORD: '  pass-word  ',
      APPLE_TEAM_ID: '  TEAM123456  ',
    },
    () => {
      assert.equal(hasNotarizeCredentialsInEnv(), true)
      return readNotarizeCredentialsFromEnv()
    },
  )
  assert.deepEqual(appleIdCreds, {
    appleId: 'dev@example.com',
    password: '  pass-word  ',
    teamId: 'TEAM123456',
  })

  const keyPayload =
    '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----'
  const ascCreds = withEnvSync(
    {
      ...EMPTY_CREDENTIAL_ENV,
      APPLE_ASC_KEY_ID: '  KEY123  ',
      APPLE_ASC_ISSUER_ID: '  ISSUER456  ',
      APPLE_ASC_KEY_P8_B64: `  ${Buffer.from(keyPayload).toString('base64')}  `,
      APPLE_ID: 'dev@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'pw',
      APPLE_TEAM_ID: 'TEAM123456',
    },
    () => {
      assert.equal(hasNotarizeCredentialsInEnv(), true)
      return readNotarizeCredentialsFromEnv()
    },
  )
  assert.ok(ascCreds && 'keyPath' in ascCreds)
  t.after(() =>
    rmSync(path.dirname(ascCreds.keyPath), { recursive: true, force: true }),
  )
  assert.equal(ascCreds.keyId, 'KEY123')
  assert.equal(ascCreds.issuerId, 'ISSUER456')
  assert.equal(realFs.readFileSync(ascCreds.keyPath, 'utf8'), keyPayload)
  assert.equal(statSync(ascCreds.keyPath).mode & 0o777, 0o600)
})

test('readNotarizeCredentialsFromEnv cleans up temp key dir and throws on write/chmod failure', t => {
  resetMocks()

  const createdDirs: string[] = []
  mockState.mkdtempSyncImpl = prefix => {
    const dir = realFs.mkdtempSync(prefix)
    createdDirs.push(dir)
    return dir
  }
  t.after(() => {
    for (const dir of createdDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  mockState.writeFileSyncImpl = () => {
    throw new Error('disk full')
  }
  assert.throws(
    () =>
      withEnvSync(
        {
          ...EMPTY_CREDENTIAL_ENV,
          APPLE_ASC_KEY_ID: 'KEY123',
          APPLE_ASC_ISSUER_ID: 'ISSUER456',
          APPLE_ASC_KEY_P8_B64: Buffer.from('key').toString('base64'),
        },
        () => readNotarizeCredentialsFromEnv(),
      ),
    /Cannot prepare temporary Apple notarization credentials\./u,
  )
  assert.equal(mockState.safeDeleteSyncCalls.length, 1)

  resetMocks()
  mockState.mkdtempSyncImpl = prefix => {
    const dir = realFs.mkdtempSync(prefix)
    createdDirs.push(dir)
    return dir
  }
  mockState.chmodSyncImpl = () => {
    throw new Error('chmod denied')
  }
  mockState.safeDeleteSyncImpl = () => {
    throw new Error('cleanup denied')
  }
  assert.throws(
    () =>
      withEnvSync(
        {
          ...EMPTY_CREDENTIAL_ENV,
          APPLE_ASC_KEY_ID: 'KEY123',
          APPLE_ASC_ISSUER_ID: 'ISSUER456',
          APPLE_ASC_KEY_P8_B64: Buffer.from('key').toString('base64'),
        },
        () => readNotarizeCredentialsFromEnv(),
      ),
    /Cannot prepare temporary Apple notarization credentials\./u,
  )
  assert.equal(mockState.safeDeleteSyncCalls.length, 1)
})

test('notarizeMachO returns false on non-darwin or when credentials are absent', async () => {
  resetMocks()

  const nonDarwin = await withPlatform('linux', () =>
    notarizeMachO('/tmp/fake-bin', {
      appleId: 'dev@example.com',
      password: 'pw',
      teamId: 'TEAM123456',
    }),
  )
  assert.equal(nonDarwin, false)
  assert.equal(mockState.captureCalls.length, 0)

  const missingCreds = await withPlatform('darwin', () =>
    withEnv(EMPTY_CREDENTIAL_ENV, () => notarizeMachO('/tmp/fake-bin')),
  )
  assert.equal(missingCreds, false)
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message:
        'Notarization skipped: Apple notarization credentials are not complete.',
    },
  ])
})

test('notarizeMachO throws notarization failure if reading env credentials fails', async () => {
  resetMocks()
  mockState.mkdtempSyncImpl = () => {
    throw new Error('tmpdir unavailable')
  }

  await assert.rejects(
    () =>
      withPlatform('darwin', () =>
        withEnv(
          {
            ...EMPTY_CREDENTIAL_ENV,
            APPLE_ASC_KEY_ID: 'KEY123',
            APPLE_ASC_ISSUER_ID: 'ISSUER456',
            APPLE_ASC_KEY_P8_B64: Buffer.from('key').toString('base64'),
          },
          () => notarizeMachO('/tmp/fake-bin'),
        ),
      ),
    /Apple notarization failed\./u,
  )
})

test('notarizeMachO zips, submits via xcrun, cleans owned ASC key dir, and returns receipt', async t => {
  resetMocks()
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'notarize-test-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const binaryPath = path.join(workDir, 'my-tool')
  writeFileSync(binaryPath, 'binary')

  mockState.captureHandler = async command => {
    if (command === 'ditto') {
      return { code: 0, stdout: '', stderr: '' }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ id: VALID_SUBMISSION_ID, status: 'Accepted' }),
      stderr: '',
    }
  }

  const receipt = await withPlatform('darwin', () =>
    withEnv(
      {
        ...EMPTY_CREDENTIAL_ENV,
        APPLE_ASC_KEY_ID: 'KEY123',
        APPLE_ASC_ISSUER_ID: 'ISSUER456',
        APPLE_ASC_KEY_P8_B64: Buffer.from('secret-p8').toString('base64'),
      },
      () => notarizeMachO(binaryPath),
    ),
  )

  assert.deepEqual(receipt, {
    submissionId: VALID_SUBMISSION_ID,
    status: 'Accepted',
  })
  assert.equal(mockState.captureCalls.length, 2)
  assert.equal(mockState.captureCalls[0]?.command, 'ditto')
  assert.equal(mockState.captureCalls[0]?.args[0], '-c')
  assert.equal(mockState.captureCalls[0]?.args[1], '-k')
  assert.equal(mockState.captureCalls[0]?.args[2], binaryPath)
  assert.match(mockState.captureCalls[0]!.args[3]!, /my-tool\.zip$/u)
  assert.equal(mockState.captureCalls[1]?.command, 'xcrun')
  assert.equal(mockState.captureCalls[1]?.args[0], 'notarytool')
  // Both zipDir and owned ASC keyDir should be cleaned up.
  assert.equal(mockState.safeDeleteCalls.length, 2)
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message: `Notarization accepted (submission ${VALID_SUBMISSION_ID})`,
    },
  ])
})

test('notarizeMachO does not delete caller-supplied ASC key dir or Apple ID dirs', async () => {
  resetMocks()
  mockState.captureHandler = async command =>
    command === 'ditto'
      ? { code: 0, stdout: '', stderr: '' }
      : {
          code: 0,
          stdout: JSON.stringify({
            id: VALID_SUBMISSION_ID,
            status: 'Accepted',
          }),
          stderr: '',
        }

  const explicitReceipt = await withPlatform('darwin', () =>
    notarizeMachO('/tmp/my-tool', {
      issuerId: 'ISSUER',
      keyId: 'KEY',
      keyPath: '/tmp/caller-owned/AuthKey.p8',
    }),
  )
  assert.deepEqual(explicitReceipt, {
    submissionId: VALID_SUBMISSION_ID,
    status: 'Accepted',
  })
  assert.equal(mockState.safeDeleteCalls.length, 1)

  resetMocks()
  mockState.captureHandler = async command =>
    command === 'ditto'
      ? { code: 0, stdout: '', stderr: '' }
      : {
          code: 0,
          stdout: JSON.stringify({
            id: VALID_SUBMISSION_ID,
            status: 'Accepted',
          }),
          stderr: '',
        }

  const appleIdReceipt = await withPlatform('darwin', () =>
    withEnv(
      {
        ...EMPTY_CREDENTIAL_ENV,
        APPLE_ID: 'dev@example.com',
        APPLE_APP_SPECIFIC_PASSWORD: 'pw',
        APPLE_TEAM_ID: 'TEAM123456',
      },
      () => notarizeMachO('/tmp/my-tool'),
    ),
  )
  assert.deepEqual(appleIdReceipt, {
    submissionId: VALID_SUBMISSION_ID,
    status: 'Accepted',
  })
  assert.equal(mockState.safeDeleteCalls.length, 1)
})

test('notarizeMachO throws notarization failure on mkdtemp, ditto, xcrun, JSON, and receipt validation errors', async () => {
  const credentials = {
    appleId: 'dev@example.com',
    password: 'pw',
    teamId: 'TEAM123456',
  }

  // mkdtemp failure before zipDir is set
  resetMocks()
  mockState.mkdtempAsyncImpl = async () => {
    throw new Error('mkdtemp failed')
  }
  await assert.rejects(
    () => withPlatform('darwin', () => notarizeMachO('/tmp/tool', credentials)),
    /Apple notarization failed\./u,
  )
  assert.equal(mockState.safeDeleteCalls.length, 0)

  // ditto failure
  resetMocks()
  mockState.captureHandler = async () => ({
    code: 1,
    stdout: '',
    stderr: 'ditto err',
  })
  await assert.rejects(
    () => withPlatform('darwin', () => notarizeMachO('/tmp/tool', credentials)),
    /Apple notarization failed\./u,
  )
  assert.equal(mockState.safeDeleteCalls.length, 1)

  // xcrun failure
  resetMocks()
  mockState.captureHandler = async command =>
    command === 'ditto'
      ? { code: 0, stdout: '', stderr: '' }
      : { code: 1, stdout: '', stderr: 'xcrun err' }
  await assert.rejects(
    () => withPlatform('darwin', () => notarizeMachO('/tmp/tool', credentials)),
    /Apple notarization failed\./u,
  )

  const invalidPayloads = [
    'not-json',
    JSON.stringify({}),
    JSON.stringify({ id: VALID_SUBMISSION_ID, status: 'Invalid' }),
    JSON.stringify({ id: 123, status: 'Accepted' }),
    JSON.stringify({ id: 'not-a-uuid', status: 'Accepted' }),
  ]

  for (const payload of invalidPayloads) {
    resetMocks()
    mockState.captureHandler = async command =>
      command === 'ditto'
        ? { code: 0, stdout: '', stderr: '' }
        : { code: 0, stdout: payload, stderr: '' }
    await assert.rejects(
      () =>
        withPlatform('darwin', () => notarizeMachO('/tmp/tool', credentials)),
      /Apple notarization failed\./u,
    )
  }
})

test('notarizeMachO throws cleanup error if removing temporary files fails', async () => {
  resetMocks()
  mockState.captureHandler = async command =>
    command === 'ditto'
      ? { code: 0, stdout: '', stderr: '' }
      : {
          code: 0,
          stdout: JSON.stringify({
            id: VALID_SUBMISSION_ID,
            status: 'Accepted',
          }),
          stderr: '',
        }

  const dirsToClean: string[] = []
  mockState.safeDeleteImpl = async target => {
    dirsToClean.push(String(target))
    throw new Error('EACCES')
  }

  await assert.rejects(
    () =>
      withPlatform('darwin', () =>
        withEnv(
          {
            ...EMPTY_CREDENTIAL_ENV,
            APPLE_ASC_KEY_ID: 'KEY123',
            APPLE_ASC_ISSUER_ID: 'ISSUER456',
            APPLE_ASC_KEY_P8_B64: Buffer.from('key').toString('base64'),
          },
          () => notarizeMachO('/tmp/tool'),
        ),
      ),
    /Cannot remove temporary Apple notarization files\./u,
  )

  assert.equal(dirsToClean.length, 2)
  for (const dir of dirsToClean) {
    rmSync(dir, { recursive: true, force: true })
  }
})
