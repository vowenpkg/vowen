import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { CommandRunner } from '../../../../../.vowen/scripts/registry/apple/keychain-csr.mts'

interface MockCall {
  args: string[]
  cmd: string
  cwd: string
  options?: { input?: string | undefined; timeoutMs?: number | undefined }
}

interface KeychainCsrMockState {
  attended: boolean
  runCaptureCalls: MockCall[]
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  runPrivateCalls: MockCall[]
  runPrivateImpl: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: { input?: string | undefined; timeoutMs?: number | undefined },
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.keychainCsrMocks')

const mockState: KeychainCsrMockState = {
  attended: false,
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: '' }),
  runPrivateCalls: [],
  runPrivateImpl: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:keychain-csr-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.keychainCsrMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:keychain-csr-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.keychainCsrMocks')]
          export function isAttendedAppleSession() {
            return state.attended
          }
          export async function runApplePrivateCommand(cmd, args, cwd, options) {
            state.runPrivateCalls.push({ cmd, args, cwd, options })
            return state.runPrivateImpl(cmd, args, cwd, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/keychain-csr.mts',
      )
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:keychain-csr-shared' }
      }
      if (specifier === './util.mts') {
        return { shortCircuit: true, url: 'mock:keychain-csr-util' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CSR_KEY_ALGORITHM,
  CSR_KEY_BITS,
  buildCsrArgs,
  buildExportP12Args,
  buildFindIdentityArgs,
  buildGenPkeyArgs,
  buildImportCertArgs,
  buildImportKeyArgs,
  buildParseDerSubjectArgs,
  exportP12,
  findCodesigningIdentity,
  generateAndImportCsr,
  generateCsr,
  generatePrivateKey,
  importCertificate,
  importPrivateKey,
  keychainHasValidIdentity,
  parseDerSubjectOutput,
  readDerSubject,
  verifyDeveloperIdSubject,
} =
  await import('../../../../../.vowen/scripts/registry/apple/keychain-csr.mts')

function resetMockState(): void {
  mockState.attended = false
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })
  mockState.runPrivateCalls.length = 0
  mockState.runPrivateImpl = async () => ({ code: 0, stdout: '' })
}

test('exports expected CSR key constants and pure command arg builders', () => {
  assert.equal(CSR_KEY_ALGORITHM, 'RSA')
  assert.equal(CSR_KEY_BITS, 2048)

  assert.deepEqual(buildGenPkeyArgs('/tmp/dev.key'), [
    'genpkey',
    '-algorithm',
    'RSA',
    '-pkeyopt',
    'rsa_keygen_bits:2048',
    '-out',
    '/tmp/dev.key',
  ])

  assert.deepEqual(
    buildCsrArgs({ csrPath: '/tmp/dev.csr', keyPath: '/tmp/dev.key' }),
    [
      'req',
      '-new',
      '-key',
      '/tmp/dev.key',
      '-out',
      '/tmp/dev.csr',
      '-config',
      '/dev/stdin',
    ],
  )

  assert.deepEqual(buildImportKeyArgs({ keyPath: '/tmp/dev.key' }), [
    'import',
    '/tmp/dev.key',
    '-T',
    '/usr/bin/codesign',
  ])
  assert.deepEqual(
    buildImportKeyArgs({
      keyPath: '/tmp/dev.key',
      keychain: 'login.keychain-db',
    }),
    [
      'import',
      '/tmp/dev.key',
      '-T',
      '/usr/bin/codesign',
      '-k',
      'login.keychain-db',
    ],
  )

  assert.deepEqual(buildImportCertArgs({ certPath: '/tmp/dev.cer' }), [
    'import',
    '/tmp/dev.cer',
  ])
  assert.deepEqual(
    buildImportCertArgs({
      certPath: '/tmp/dev.cer',
      keychain: 'login.keychain-db',
    }),
    ['import', '/tmp/dev.cer', '-k', 'login.keychain-db'],
  )

  assert.deepEqual(buildFindIdentityArgs(), [
    'find-identity',
    '-v',
    '-p',
    'codesigning',
  ])

  assert.deepEqual(buildParseDerSubjectArgs('/tmp/dev.cer'), [
    'x509',
    '-inform',
    'der',
    '-in',
    '/tmp/dev.cer',
    '-noout',
    '-subject',
  ])

  assert.deepEqual(buildExportP12Args({ outputPath: '/tmp/out.p12' }), [
    'export',
    '-t',
    'identities',
    '-f',
    'pkcs12',
    '-o',
    '/tmp/out.p12',
  ])
})

test('keychainHasValidIdentity checks quoted label, trailing status, and valid identity count', () => {
  const label = 'Developer ID Application: Vowen Inc. (AB12+CD.34)'
  const validStdout = [
    `  1) AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555 "${label}"`,
    '     1 valid identities found',
  ].join('\n')
  assert.equal(keychainHasValidIdentity(validStdout, label), true)

  const revokedStdout = [
    `  1) AAAA1111 "${label}" (CSSMERR_TP_CERT_REVOKED)`,
    '     1 valid identities found',
  ].join('\n')
  assert.equal(keychainHasValidIdentity(revokedStdout, label), false)

  const zeroValidStdout = [
    `  1) AAAA1111 "${label}"`,
    '     0 valid identities found',
  ].join('\n')
  assert.equal(keychainHasValidIdentity(zeroValidStdout, label), false)

  assert.equal(keychainHasValidIdentity(`  1) AAAA "${label}"`, label), false)
  assert.equal(
    keychainHasValidIdentity('     1 valid identities found', label),
    false,
  )
})

test('parseDerSubjectOutput parses legacy slash-separated, modern comma-separated, and fallback lines', () => {
  assert.deepEqual(
    parseDerSubjectOutput(
      'subject=CN = Vowen Inc. Developer ID, OU = TEAM123456, O = Vowen Inc., C = US\n',
    ),
    {
      commonName: 'Vowen Inc. Developer ID',
      organizationalUnit: 'TEAM123456',
    },
  )

  assert.deepEqual(
    parseDerSubjectOutput(
      'issuer=...\nsubject= /CN=Vowen Inc. Developer ID/OU=TEAM123456/O=Vowen Inc./C=US',
    ),
    {
      commonName: 'Vowen Inc. Developer ID',
      organizationalUnit: 'TEAM123456',
    },
  )

  assert.deepEqual(
    parseDerSubjectOutput('CN=Vowen Inc. Developer ID, malformed, , OU=TEAM99'),
    {
      commonName: 'Vowen Inc. Developer ID',
      organizationalUnit: 'TEAM99',
    },
  )
})

test('verifyDeveloperIdSubject validates CN and OU against expected identity', () => {
  assert.deepEqual(
    verifyDeveloperIdSubject(
      {
        commonName: 'Vowen Inc. Developer ID',
        organizationalUnit: 'TEAM123456',
      },
      'TEAM123456',
    ),
    { ok: true },
  )

  assert.deepEqual(
    verifyDeveloperIdSubject(
      { commonName: 'Wrong CN', organizationalUnit: 'TEAM123456' },
      'TEAM123456',
    ),
    {
      ok: false,
      reason: 'certificate common name does not match the configured identity',
    },
  )

  assert.deepEqual(
    verifyDeveloperIdSubject(
      { commonName: 'Vowen Inc. Developer ID', organizationalUnit: 'OTHER123' },
      'TEAM123456',
    ),
    {
      ok: false,
      reason: 'certificate team does not match the configured team',
    },
  )
})

test('command executors invoke injected and default runners with expected argv', async () => {
  resetMockState()
  const injectedCalls: MockCall[] = []
  const fakeRun: CommandRunner = async (cmd, args, cwd, options) => {
    injectedCalls.push({ cmd, args, cwd, options })
    if (cmd === 'security' && args[0] === 'find-identity') {
      return {
        code: 0,
        stdout: '  1) ABC "Dev ID"\n     1 valid identities found',
      }
    }
    if (cmd === 'openssl' && args[0] === 'x509') {
      return {
        code: 0,
        stdout: 'subject=CN = Vowen Inc. Developer ID, OU = TEAM123456',
      }
    }
    return { code: 0, stdout: 'ok' }
  }

  await generatePrivateKey({
    cwd: '/work',
    keyPath: '/work/k.key',
    run: fakeRun,
  })
  await generateCsr({
    csrPath: '/work/r.csr',
    cwd: '/work',
    keyPath: '/work/k.key',
    run: fakeRun,
    subjectEmail: 'release@vowen.dev',
  })
  await importPrivateKey({
    cwd: '/work',
    keyPath: '/work/k.key',
    keychain: 'login.keychain-db',
    run: fakeRun,
  })
  await importCertificate({
    certPath: '/work/c.cer',
    cwd: '/work',
    keychain: 'login.keychain-db',
    run: fakeRun,
  })
  const foundInjected = await findCodesigningIdentity({
    cwd: '/work',
    label: 'Dev ID',
    run: fakeRun,
  })
  assert.deepEqual(foundInjected, {
    hasValidIdentity: true,
    stdout: '  1) ABC "Dev ID"\n     1 valid identities found',
  })
  const derInjected = await readDerSubject({
    certPath: '/work/c.cer',
    cwd: '/work',
    run: fakeRun,
  })
  assert.deepEqual(derInjected, {
    commonName: 'Vowen Inc. Developer ID',
    organizationalUnit: 'TEAM123456',
  })

  assert.equal(injectedCalls.length, 6)
  assert.equal(injectedCalls[1]?.cmd, 'openssl')
  assert.match(
    injectedCalls[1]?.options?.input ?? '',
    /emailAddress = release@vowen\.dev/,
  )

  mockState.runCaptureImpl = async (cmd, args) => {
    if (cmd === 'security' && args[0] === 'find-identity') {
      return {
        code: 1,
        stdout: '  1) ABC "Dev ID"\n     1 valid identities found',
      }
    }
    if (cmd === 'openssl' && args[0] === 'x509') {
      return {
        code: 0,
        stdout: 'subject= /CN=Vowen Inc. Developer ID/OU=TEAM654321',
      }
    }
    return { code: 0, stdout: '' }
  }

  await generatePrivateKey({ cwd: '/work', keyPath: '/work/k.key' })
  await generateCsr({
    csrPath: '/work/r.csr',
    cwd: '/work',
    keyPath: '/work/k.key',
    subjectEmail: 'release@vowen.dev',
  })
  await importPrivateKey({ cwd: '/work', keyPath: '/work/k.key' })
  await importCertificate({ certPath: '/work/c.cer', cwd: '/work' })
  const foundDefault = await findCodesigningIdentity({
    cwd: '/work',
    label: 'Dev ID',
  })
  assert.equal(foundDefault.hasValidIdentity, false)
  const derDefault = await readDerSubject({
    certPath: '/work/c.cer',
    cwd: '/work',
  })
  assert.deepEqual(derDefault, {
    commonName: 'Vowen Inc. Developer ID',
    organizationalUnit: 'TEAM654321',
  })

  assert.equal(mockState.runCaptureCalls.length, 5)
  assert.equal(mockState.runPrivateCalls.length, 1)
  assert.equal(mockState.runPrivateCalls[0]?.cmd, 'openssl')
})

test('exportP12 requires attended session and invokes security export with timeout', async () => {
  resetMockState()
  mockState.attended = false
  await assert.rejects(
    () => exportP12({ cwd: '/work', outputPath: '/work/id.p12' }),
    /Certificate export requires an attended macOS terminal/,
  )

  mockState.attended = true
  const customCalls: MockCall[] = []
  const customResult = await exportP12({
    cwd: '/work',
    outputPath: '/work/id.p12',
    run: async (cmd, args, cwd, options) => {
      customCalls.push({ cmd, args, cwd, options })
      return { code: 0, stdout: 'exported' }
    },
  })
  assert.deepEqual(customResult, { code: 0, stdout: 'exported' })
  assert.deepEqual(customCalls, [
    {
      cmd: 'security',
      args: [
        'export',
        '-t',
        'identities',
        '-f',
        'pkcs12',
        '-o',
        '/work/id.p12',
      ],
      cwd: '/work',
      options: { timeoutMs: 300_000 },
    },
  ])

  mockState.runPrivateImpl = async () => ({ code: 0, stdout: '' })
  const defaultResult = await exportP12({
    cwd: '/work',
    outputPath: '/work/default.p12',
  })
  assert.deepEqual(defaultResult, { code: 0, stdout: '' })
  assert.equal(mockState.runPrivateCalls.length, 1)
  assert.deepEqual(mockState.runPrivateCalls[0], {
    cmd: 'security',
    args: [
      'export',
      '-t',
      'identities',
      '-f',
      'pkcs12',
      '-o',
      '/work/default.p12',
    ],
    cwd: '/work',
    options: { timeoutMs: 300_000 },
  })
})

test('generateAndImportCsr runs keygen, import, csr in order and always unlinks private key', async t => {
  resetMockState()
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'keychain-csr-ok-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const calls: string[] = []
  const keyPath = path.join(tmpDir, 'developer-id.key')
  const csrPath = path.join(tmpDir, 'developer-id.csr')

  const result = await generateAndImportCsr({
    keychain: 'login.keychain-db',
    run: async (cmd, args) => {
      calls.push(`${cmd} ${args[0]}`)
      if (cmd === 'openssl' && args[0] === 'genpkey') {
        writeFileSync(keyPath, 'PRIVATE KEY')
      }
      if (cmd === 'openssl' && args[0] === 'req') {
        assert.equal(existsSync(keyPath), true)
        writeFileSync(csrPath, 'CSR')
      }
      return { code: 0, stdout: '' }
    },
    subjectEmail: 'release@vowen.dev',
    tmpDir,
  })

  assert.deepEqual(result, { csrPath, tmpDir })
  assert.deepEqual(calls, ['openssl genpkey', 'security import', 'openssl req'])
  assert.equal(existsSync(keyPath), false)
  assert.equal(existsSync(csrPath), true)

  const envTmpDir = mkdtempSync(path.join(os.tmpdir(), 'keychain-csr-env-'))
  t.after(() => rmSync(envTmpDir, { recursive: true, force: true }))
  await withEnv({ APPLE_ID: 'env-release@vowen.dev' }, async () => {
    let seenInput = ''
    await generateAndImportCsr({
      run: async (cmd, args, _cwd, options) => {
        if (cmd === 'openssl' && args[0] === 'req') {
          seenInput = options?.input ?? ''
        }
        return { code: 0, stdout: '' }
      },
      tmpDir: envTmpDir,
    })
    assert.match(seenInput, /emailAddress = env-release@vowen\.dev/)
  })
})

test('generateAndImportCsr reports step failures and unlinks temporary private key on failure', async t => {
  resetMockState()
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'keychain-csr-fail-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  await assert.rejects(
    () =>
      generateAndImportCsr({
        subjectEmail: 'bad-email',
        tmpDir,
      }),
    /APPLE_ID must contain an email/,
  )

  await assert.rejects(
    () =>
      generateAndImportCsr({
        run: async () => ({ code: 2, stdout: '' }),
        subjectEmail: 'release@vowen.dev',
        tmpDir,
      }),
    /What: generating the Developer ID private key failed\.\nWhere: .*\nSaw: openssl genpkey exited 2\./,
  )

  const keyPath = path.join(tmpDir, 'developer-id.key')
  await assert.rejects(
    () =>
      generateAndImportCsr({
        run: async (cmd, args) => {
          if (cmd === 'openssl' && args[0] === 'genpkey') {
            writeFileSync(keyPath, 'PRIVATE KEY')
            return { code: 0, stdout: '' }
          }
          return { code: 3, stdout: '' }
        },
        subjectEmail: 'release@vowen.dev',
        tmpDir,
      }),
    /What: importing the Developer ID private key into the keychain failed\.\nWhere: .*\nSaw: security import exited 3\./,
  )
  assert.equal(existsSync(keyPath), false)

  await assert.rejects(
    () =>
      generateAndImportCsr({
        run: async (cmd, args) => {
          if (cmd === 'openssl' && args[0] === 'genpkey') {
            writeFileSync(keyPath, 'PRIVATE KEY')
            return { code: 0, stdout: '' }
          }
          if (cmd === 'security' && args[0] === 'import') {
            return { code: 0, stdout: '' }
          }
          return { code: 4, stdout: '' }
        },
        subjectEmail: 'release@vowen.dev',
        tmpDir,
      }),
    /What: generating the CSR from the imported private key failed\.\nWhere: .*\nSaw: openssl req exited 4\./,
  )
  assert.equal(existsSync(keyPath), false)
})
