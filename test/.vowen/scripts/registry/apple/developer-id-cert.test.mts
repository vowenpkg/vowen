import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import * as realOs from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { browseHandoffContinued as realBrowseHandoffContinued } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import { ScriptExit } from '../../../../../.vowen/scripts/process/script-result.mts'
import { verifyDeveloperIdSubject as realVerifyDeveloperIdSubject } from '../../../../../.vowen/scripts/registry/apple/keychain-csr.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface CertMockState {
  attended: boolean
  browseCalls: Array<{
    tool: string
    args?: Record<string, unknown> | undefined
  }>
  browseCloses: number
  browseHandoffs: Array<{ reason: string; timeoutMs?: number | undefined }>
  browseNavigations: string[]
  browseTask: BrowseTask
  callImpl: (
    tool: string,
    args?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>
  exportP12Calls: Array<{ cwd: string; outputPath: string }>
  exportP12Impl: (config: {
    cwd: string
    outputPath: string
  }) => Promise<{ code: number; stdout: string }>
  findIdentityCalls: Array<{ cwd: string; label: string }>
  findIdentityImpl: (config: {
    cwd: string
    label: string
  }) => Promise<{ hasValidIdentity: boolean; stdout: string }>
  generateCsrCalls: Array<{ tmpDir: string }>
  generateCsrImpl: (config: {
    tmpDir: string
  }) => Promise<{ csrPath: string; tmpDir: string }>
  handoffImpl: (reason: string, timeoutMs?: number) => Promise<unknown>
  homedir: string
  importCertCalls: Array<{ certPath: string; cwd: string }>
  importCertImpl: (config: {
    certPath: string
    cwd: string
  }) => Promise<{ code: number; stdout: string }>
  logs: LogEntry[]
  openBrowseCalls: Array<Record<string, unknown>>
  readDerSubjectCalls: Array<{ certPath: string; cwd: string }>
  readDerSubjectImpl: (config: {
    certPath: string
    cwd: string
  }) => Promise<{ commonName?: string; organizationalUnit?: string }>
  realOs: typeof realOs
  rootPath: string
  scriptArgs: string[]
}

const TEMP_HOME = mkdtempSync(
  path.join(realOs.tmpdir(), 'vowen-dev-id-cert-home-'),
)
const MOCK_KEY = Symbol.for('vowen.test.appleDevIdCertMocks')
const TEAM_ID = 'TEAM123456'
const VALID_CSR = [
  '-----BEGIN CERTIFICATE REQUEST-----',
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw==',
  '-----END CERTIFICATE REQUEST-----',
  '',
].join('\n')

const mockState: CertMockState = {
  attended: false,
  browseCalls: [],
  browseCloses: 0,
  browseHandoffs: [],
  browseNavigations: [],
  browseTask: {
    tabId: 1,
    async call<T = unknown>(
      tool: string,
      args?: Record<string, unknown>,
    ): Promise<T> {
      mockState.browseCalls.push({ tool, args })
      return (await mockState.callImpl(tool, args)) as T
    },
    async close(): Promise<void> {
      mockState.browseCloses += 1
    },
    async handoff(reason: string, timeoutMs?: number): Promise<unknown> {
      mockState.browseHandoffs.push({ reason, timeoutMs })
      return await mockState.handoffImpl(reason, timeoutMs)
    },
    async navigate(url: string): Promise<unknown> {
      mockState.browseNavigations.push(url)
      return { ok: true }
    },
  },
  callImpl: async () => ({}),
  exportP12Calls: [],
  exportP12Impl: async () => ({ code: 0, stdout: '' }),
  findIdentityCalls: [],
  findIdentityImpl: async () => ({ hasValidIdentity: false, stdout: '' }),
  generateCsrCalls: [],
  generateCsrImpl: async ({ tmpDir }) => {
    const csrPath = path.join(tmpDir, 'developer-id.csr')
    writeFileSync(csrPath, VALID_CSR, { mode: 0o600 })
    return { csrPath, tmpDir }
  },
  handoffImpl: async () => ({ outcome: 'continued' }),
  homedir: TEMP_HOME,
  importCertCalls: [],
  importCertImpl: async () => ({ code: 0, stdout: '' }),
  logs: [],
  openBrowseCalls: [],
  readDerSubjectCalls: [],
  readDerSubjectImpl: async () => ({
    commonName: 'Vowen Inc. Developer ID',
    organizationalUnit: TEAM_ID,
  }),
  realOs,
  rootPath: TEMP_HOME,
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:devid-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          const mocked = {
            ...state.realOs,
            homedir: () => state.homedir,
          }
          export default mocked
        `,
      }
    }
    if (url === 'mock:devid-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:devid-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            error: message => state.logs.push({ level: 'error', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            success: message => state.logs.push({ level: 'success', message }),
          }
          export const rootPath = state.rootPath
        `,
      }
    }
    if (url === 'mock:devid-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          export const browseHandoffContinued = ${realBrowseHandoffContinued.toString()}
          export async function openBrowseTask(options) {
            state.openBrowseCalls.push(options)
            return state.browseTask
          }
        `,
      }
    }
    if (url === 'mock:devid-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          export function isAttendedAppleSession() {
            return state.attended
          }
        `,
      }
    }
    if (url === 'mock:devid-keychain-csr') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdCertMocks')]
          export async function exportP12(config) {
            state.exportP12Calls.push(config)
            return await state.exportP12Impl(config)
          }
          export async function findCodesigningIdentity(config) {
            state.findIdentityCalls.push(config)
            return await state.findIdentityImpl(config)
          }
          export async function generateAndImportCsr(config) {
            state.generateCsrCalls.push(config)
            return await state.generateCsrImpl(config)
          }
          export async function importCertificate(config) {
            state.importCertCalls.push(config)
            return await state.importCertImpl(config)
          }
          export async function readDerSubject(config) {
            state.readDerSubjectCalls.push(config)
            return await state.readDerSubjectImpl(config)
          }
          export const verifyDeveloperIdSubject = ${realVerifyDeveloperIdSubject.toString().replace('DEVELOPER_ID_COMMON_NAME', "'Vowen Inc. Developer ID'")}
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/developer-id-cert.mts',
      )
    ) {
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:devid-os' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:devid-script-output' }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:devid-shared' }
      }
      if (specifier === '../../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:devid-browse-task' }
      }
      if (specifier === './util.mts') {
        return { shortCircuit: true, url: 'mock:devid-util' }
      }
      if (specifier === './keychain-csr.mts') {
        return { shortCircuit: true, url: 'mock:devid-keychain-csr' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CLI_MODES,
  RUN_DIR,
  isCliMode,
  main,
  openAppleSession,
  parseArgs,
  runCsr,
  runImport,
  validateAppleCertificateDownload,
  validateCsrForBrowserUpload,
} =
  await import('../../../../../.vowen/scripts/registry/apple/developer-id-cert.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_HOME, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.attended = false
  mockState.browseCalls.length = 0
  mockState.browseCloses = 0
  mockState.browseHandoffs.length = 0
  mockState.browseNavigations.length = 0
  mockState.callImpl = async () => ({})
  mockState.exportP12Calls.length = 0
  mockState.exportP12Impl = async () => ({ code: 0, stdout: '' })
  mockState.findIdentityCalls.length = 0
  mockState.findIdentityImpl = async () => ({
    hasValidIdentity: false,
    stdout: '',
  })
  mockState.generateCsrCalls.length = 0
  mockState.generateCsrImpl = async ({ tmpDir }) => {
    const csrPath = path.join(tmpDir, 'developer-id.csr')
    writeFileSync(csrPath, VALID_CSR, { mode: 0o600 })
    return { csrPath, tmpDir }
  }
  mockState.handoffImpl = async () => ({ outcome: 'continued' })
  mockState.importCertCalls.length = 0
  mockState.importCertImpl = async () => ({ code: 0, stdout: '' })
  mockState.logs.length = 0
  mockState.openBrowseCalls.length = 0
  mockState.readDerSubjectCalls.length = 0
  mockState.readDerSubjectImpl = async () => ({
    commonName: 'Vowen Inc. Developer ID',
    organizationalUnit: TEAM_ID,
  })
  mockState.scriptArgs = []
  rmSync(RUN_DIR, { recursive: true, force: true })
}

test('RUN_DIR resolves inside homedir and openAppleSession opens the Apple portal task', async () => {
  resetMocks()
  assert.equal(
    RUN_DIR,
    path.join(TEMP_HOME, '.vowen', 'apple-developer-id-runs'),
  )
  const task = await openAppleSession()
  assert.equal(task, mockState.browseTask)
  assert.deepEqual(mockState.openBrowseCalls, [
    {
      allowedOrigins: [
        'https://developer.apple.com',
        'https://idmsa.apple.com',
        'https://account.apple.com',
      ],
      group: 'apple-developer-id',
      targetUrl:
        'https://developer.apple.com/account/resources/certificates/list',
    },
  ])
})

test('isCliMode and parseArgs validate modes, flags, and missing/unknown arguments', () => {
  resetMocks()
  for (const mode of CLI_MODES) {
    assert.equal(isCliMode(mode), true)
  }
  assert.equal(isCliMode(undefined), false)
  assert.equal(isCliMode('unknown'), false)

  assert.deepEqual(parseArgs(['status']), {
    allowAdditional: false,
    drive: false,
    inputPath: undefined,
    mode: 'status',
    outputPath: undefined,
  })
  assert.deepEqual(
    parseArgs([
      'create',
      '--drive',
      '--allow-additional',
      '--input',
      '/tmp/in.cer',
      '--output',
      '/tmp/out.p12',
    ]),
    {
      allowAdditional: true,
      drive: true,
      inputPath: '/tmp/in.cer',
      mode: 'create',
      outputPath: '/tmp/out.p12',
    },
  )

  assert.throws(() => parseArgs([]), ScriptExit)
  assert.match(mockState.logs.at(-1)?.message ?? '', /Usage: developer-id-cert/)

  resetMocks()
  assert.throws(() => parseArgs(['csr', '--output']), ScriptExit)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /Flag --output needs a value\./,
  )

  resetMocks()
  assert.throws(() => parseArgs(['import', '--input', '--drive']), ScriptExit)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /Flag --input needs a value\./,
  )

  resetMocks()
  assert.throws(() => parseArgs(['status', '--bogus']), ScriptExit)
  assert.deepEqual(
    mockState.logs.map(l => l.level),
    ['fail', 'error'],
  )
  assert.match(mockState.logs[0]?.message ?? '', /Unknown flag: --bogus/)
})

test('validateCsrForBrowserUpload accepts a valid CSR and rejects unsafe or malformed files', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-csr-val-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const validPath = path.join(dir, 'valid.csr')
  writeFileSync(validPath, VALID_CSR, { mode: 0o600 })
  await validateCsrForBrowserUpload(validPath)

  // Directory rejected (concurrent readFile fails with EISDIR)
  const subDir = path.join(dir, 'dir.csr')
  mkdirSync(subDir)
  await assert.rejects(() => validateCsrForBrowserUpload(subDir), {
    code: 'EISDIR',
  })

  // Symlink rejected
  const linkPath = path.join(dir, 'link.csr')
  symlinkSync(validPath, linkPath)
  await assert.rejects(
    () => validateCsrForBrowserUpload(linkPath),
    /CSR upload refused/,
  )

  // Too small rejected
  const smallPath = path.join(dir, 'small.csr')
  writeFileSync(smallPath, 'short', { mode: 0o600 })
  await assert.rejects(
    () => validateCsrForBrowserUpload(smallPath),
    /CSR upload refused/,
  )

  // Too large rejected
  const largePath = path.join(dir, 'large.csr')
  writeFileSync(largePath, `${VALID_CSR}${'A'.repeat(128 * 1024)}`, {
    mode: 0o600,
  })
  await assert.rejects(
    () => validateCsrForBrowserUpload(largePath),
    /CSR upload refused/,
  )

  // Group/other writable rejected
  const writablePath = path.join(dir, 'writable.csr')
  writeFileSync(writablePath, VALID_CSR)
  chmodSync(writablePath, 0o664)
  await assert.rejects(
    () => validateCsrForBrowserUpload(writablePath),
    /CSR upload refused/,
  )

  // Missing BEGIN/END PEM markers rejected
  const noBeginPath = path.join(dir, 'nobegin.csr')
  writeFileSync(
    noBeginPath,
    '-----END CERTIFICATE REQUEST-----\n' + 'A'.repeat(40),
    { mode: 0o600 },
  )
  await assert.rejects(
    () => validateCsrForBrowserUpload(noBeginPath),
    /CSR upload refused/,
  )

  const noEndPath = path.join(dir, 'noend.csr')
  writeFileSync(
    noEndPath,
    '-----BEGIN CERTIFICATE REQUEST-----\n' + 'A'.repeat(40),
    { mode: 0o600 },
  )
  await assert.rejects(
    () => validateCsrForBrowserUpload(noEndPath),
    /CSR upload refused/,
  )

  // Mismatched uid rejected
  const getuidMock = t.mock.method(process, 'getuid', () => 999_999)
  await assert.rejects(
    () => validateCsrForBrowserUpload(validPath),
    /CSR upload refused/,
  )
  getuidMock.mock.restore()
})

test('validateAppleCertificateDownload validates metadata, file safety, extension, and moves to RUN_DIR', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-cer-dl-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Invalid metadata
  await assert.rejects(
    () => validateAppleCertificateDownload({ downloadPath: 123, bytes: 64 }),
    /invalid metadata/,
  )
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: 'relative/file.cer',
        bytes: 64,
      }),
    /invalid metadata/,
  )
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: path.join(dir, 'a.cer'),
        bytes: '64',
      }),
    /invalid metadata/,
  )
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: path.join(dir, 'a.cer'),
        bytes: 1.5,
      }),
    /invalid metadata/,
  )

  // Directory rejected
  const subDir = path.join(dir, 'folder.cer')
  mkdirSync(subDir)
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: subDir,
        bytes: 64,
      }),
    /Apple certificate download refused/,
  )

  // Valid source file for tests
  const cerBytes = Buffer.alloc(64, 0x30)
  const cerPath = path.join(dir, 'downloaded.cer')
  writeFileSync(cerPath, cerBytes, { mode: 0o600 })

  // Symlink rejected
  const linkPath = path.join(dir, 'link.cer')
  symlinkSync(cerPath, linkPath)
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: linkPath,
        bytes: 64,
      }),
    /Apple certificate download refused/,
  )

  // Too small / too large / size mismatch
  const tinyPath = path.join(dir, 'tiny.cer')
  writeFileSync(tinyPath, Buffer.alloc(10), { mode: 0o600 })
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: tinyPath,
        bytes: 10,
      }),
    /Apple certificate download refused/,
  )

  const hugePath = path.join(dir, 'huge.cer')
  writeFileSync(hugePath, Buffer.alloc(1024 * 1024 + 1), { mode: 0o600 })
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: hugePath,
        bytes: 1024 * 1024 + 1,
      }),
    /Apple certificate download refused/,
  )

  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: cerPath,
        bytes: 63,
      }),
    /Apple certificate download refused/,
  )

  // Writable mode rejected
  const modePath = path.join(dir, 'mode.cer')
  writeFileSync(modePath, cerBytes)
  chmodSync(modePath, 0o620)
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: modePath,
        bytes: 64,
      }),
    /Apple certificate download refused/,
  )

  // Wrong extension rejected
  const txtPath = path.join(dir, 'wrong.txt')
  writeFileSync(txtPath, cerBytes, { mode: 0o600 })
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: txtPath,
        bytes: 64,
      }),
    /Apple certificate download refused/,
  )

  // Mismatched uid rejected
  const getuidMock = t.mock.method(process, 'getuid', () => 999_999)
  await assert.rejects(
    () =>
      validateAppleCertificateDownload({
        downloadPath: cerPath,
        bytes: 64,
      }),
    /Apple certificate download refused/,
  )
  getuidMock.mock.restore()

  // Valid external file -> moved to RUN_DIR and original deleted
  const movedPath = await validateAppleCertificateDownload({
    downloadPath: cerPath,
    bytes: 64,
  })
  assert.equal(movedPath, path.join(RUN_DIR, 'downloaded.cer'))
  assert.equal(existsSync(movedPath), true)
  assert.equal(existsSync(cerPath), false)

  // Already in RUN_DIR -> kept in place (not deleted)
  writeFileSync(movedPath, cerBytes, { mode: 0o600 })
  const samePath = await validateAppleCertificateDownload({
    downloadPath: movedPath,
    bytes: 64,
  })
  assert.equal(samePath, movedPath)
  assert.equal(existsSync(samePath), true)
})

test('runCsr writes CSR to default RUN_DIR and custom outputPath', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-csr-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(await runCsr({}), 0)
  const defaultDest = path.join(RUN_DIR, 'developer-id.csr')
  assert.equal(readFileSync(defaultDest, 'utf8'), VALID_CSR)
  assert.match(mockState.logs[0]?.message ?? '', /CSR written:/)

  resetMocks()
  const customDest = path.join(dir, 'nested', 'custom.csr')
  mockState.scriptArgs = ['csr', '--output', customDest]
  await main()
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.equal(readFileSync(customDest, 'utf8'), VALID_CSR)
})

test('runImport validates input path, file existence, DER subject, import code, and keychain proof', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-import-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    // Missing --input
    assert.equal(await runImport({}), 1)
    assert.match(mockState.logs[0]?.message ?? '', /--input was not passed/)

    // Non-existent file
    resetMocks()
    assert.equal(
      await runImport({ inputPath: path.join(dir, 'missing.cer') }),
      1,
    )
    assert.match(
      mockState.logs[0]?.message ?? '',
      /certificate to import does not exist/,
    )

    const certPath = path.join(dir, 'issued.cer')
    writeFileSync(certPath, Buffer.alloc(64, 0x30))

    // Wrong subject
    resetMocks()
    mockState.readDerSubjectImpl = async () => ({
      commonName: 'Wrong CN',
      organizationalUnit: TEAM_ID,
    })
    assert.equal(await runImport({ inputPath: certPath }), 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /not the Vowen Developer ID identity/,
    )
    assert.equal(mockState.importCertCalls.length, 0)

    // security import fails
    resetMocks()
    mockState.importCertImpl = async () => ({ code: 2, stdout: '' })
    assert.equal(await runImport({ inputPath: certPath }), 1)
    assert.match(mockState.logs[0]?.message ?? '', /security import exited 2/)

    // Imported but no valid keychain identity
    resetMocks()
    mockState.findIdentityImpl = async () => ({
      hasValidIdentity: false,
      stdout: '0 valid identities found\n',
    })
    assert.equal(await runImport({ inputPath: certPath }), 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /no usable signing identity appeared/,
    )

    // Success via main()
    resetMocks()
    mockState.findIdentityImpl = async () => ({
      hasValidIdentity: true,
      stdout: '1 valid identities found\n',
    })
    mockState.scriptArgs = ['import', '--input', certPath]
    await main()
    assert.equal(process.exitCode, 0)
    process.exitCode = undefined
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Imported\. Developer ID Application is ready to sign\./,
    )
  })
})

test('main status handles readable list, signed-out handoff cancel/continue, and error states', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    // Signed-out and handoff cancelled
    resetMocks()
    mockState.callImpl = async () => ({
      state: 'signed-out',
      rows: 'bad',
      teamId: 123,
    })
    mockState.handoffImpl = async () => ({ outcome: 'cancelled' })
    mockState.scriptArgs = ['status']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.equal(mockState.browseCloses, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Fix: sign in to the Apple Developer portal/,
    )

    // Unreadable error state after signed-out handoff continues
    resetMocks()
    let evalCount = 0
    mockState.callImpl = async () => {
      evalCount += 1
      if (evalCount === 1) {
        return { state: 'signed-out' }
      }
      return { state: 'unexpected-page', rows: null, teamId: null }
    }
    mockState.handoffImpl = async () => ({ outcome: 'continued' })
    mockState.scriptArgs = ['status']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.equal(mockState.browseCloses, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Saw: the page classified as error\./,
    )

    // Readable list with valid keychain identity
    resetMocks()
    mockState.findIdentityImpl = async () => ({
      hasValidIdentity: true,
      stdout: '',
    })
    mockState.callImpl = async () => ({
      state: 'readable',
      rows: 1,
      teamId: TEAM_ID,
    })
    mockState.scriptArgs = ['status']
    await main()
    assert.equal(process.exitCode, 0)
    process.exitCode = undefined
    assert.equal(mockState.browseCloses, 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /keychain: Developer ID Application \(valid\)/,
    )
  })
})

test('main create handles unreadable list, wrong team handoff, skip, refuse, and dry-run option states', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    // Unreadable list
    resetMocks()
    mockState.callImpl = async () => ({ state: 'error' })
    mockState.scriptArgs = ['create']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.equal(mockState.browseCloses, 1)

    // Wrong team and handoff cancelled
    resetMocks()
    mockState.callImpl = async () => ({
      state: 'readable',
      rows: 0,
      teamId: 'OTHERTEAM1',
    })
    mockState.handoffImpl = async () => ({ outcome: 'cancelled' })
    mockState.scriptArgs = ['create']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /scoped to the wrong team/,
    )

    // Wrong team handoff continues -> switches to expected team -> skip (keychain has identity)
    resetMocks()
    let listReads = 0
    mockState.findIdentityImpl = async () => ({
      hasValidIdentity: true,
      stdout: '',
    })
    mockState.callImpl = async () => {
      listReads += 1
      return {
        state: 'readable',
        rows: 1,
        teamId: listReads === 1 ? 'WRONGTEAM1' : TEAM_ID,
      }
    }
    mockState.scriptArgs = ['create']
    await main()
    assert.equal(process.exitCode, 0)
    process.exitCode = undefined
    assert.match(mockState.logs.at(-1)?.message ?? '', /^\[skip\]/)

    // Refuse when portal already lists a row and --allow-additional not set
    resetMocks()
    mockState.callImpl = async () => ({
      state: 'readable',
      rows: 1,
      teamId: TEAM_ID,
    })
    mockState.scriptArgs = ['create']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.match(mockState.logs.at(-1)?.message ?? '', /^\[refuse\]/)

    // Dry-run add page option states: available, disabled, missing
    for (const [optionState, expectedCode, expectedPattern] of [
      ['available', 0, /is offered and enabled/],
      ['disabled', 1, /rendered disabled/],
      ['other', 1, /no Developer ID Application option rendered/],
    ] as const) {
      resetMocks()
      mockState.callImpl = async (_tool, args) => {
        const expr = String(args?.['expression'] ?? '')
        if (expr.includes('Certificates, Identifiers')) {
          return { state: 'readable', rows: 0, teamId: TEAM_ID }
        }
        return { state: optionState }
      }
      mockState.scriptArgs = ['create']
      await main()
      assert.equal(process.exitCode, expectedCode)
      process.exitCode = undefined
      assert.match(mockState.logs.at(-1)?.message ?? '', expectedPattern)
      assert.equal(mockState.browseCloses, 1)
    }
  })
})

test('main create --drive handles unavailable options, cancelled handoff, import failure, missing proof, and success', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    // Drive disabled & missing option
    for (const [optionState, pattern] of [
      ['disabled', /rendered disabled/],
      ['missing', /no Developer ID Application option rendered/],
    ] as const) {
      resetMocks()
      mockState.callImpl = async (_tool, args) => {
        const expr = String(args?.['expression'] ?? '')
        if (expr.includes('Certificates, Identifiers')) {
          return { state: 'readable', rows: 0, teamId: TEAM_ID }
        }
        return { state: optionState }
      }
      mockState.scriptArgs = ['create', '--drive']
      await main()
      assert.equal(process.exitCode, 1)
      process.exitCode = undefined
      assert.match(mockState.logs.at(-1)?.message ?? '', pattern)
    }

    // Drive handoff cancelled throws
    resetMocks()
    mockState.callImpl = async (_tool, args) => {
      const expr = String(args?.['expression'] ?? '')
      if (expr.includes('Certificates, Identifiers')) {
        return { state: 'readable', rows: 0, teamId: TEAM_ID }
      }
      return { state: 'available' }
    }
    mockState.handoffImpl = async () => ({ outcome: 'cancelled' })
    mockState.scriptArgs = ['create', '--drive']
    await assert.rejects(() => main(), /handoff did not complete/)
    assert.equal(mockState.browseCloses, 1)

    // Drive handoff continues, but downloaded certificate missing -> runImport returns 1
    resetMocks()
    mockState.callImpl = async (_tool, args) => {
      const expr = String(args?.['expression'] ?? '')
      if (expr.includes('Certificates, Identifiers')) {
        return { state: 'readable', rows: 0, teamId: TEAM_ID }
      }
      return { state: 'available' }
    }
    mockState.scriptArgs = ['create', '--drive']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined

    // Drive import succeeds, but final findCodesigningIdentity proof fails
    resetMocks()
    let listReadCount = 0
    mockState.callImpl = async (_tool, args) => {
      const expr = String(args?.['expression'] ?? '')
      if (expr.includes('Certificates, Identifiers')) {
        listReadCount += 1
        return { state: 'readable', rows: 0, teamId: TEAM_ID }
      }
      return { state: 'available' }
    }
    mockState.handoffImpl = async () => {
      mkdirSync(RUN_DIR, { recursive: true })
      writeFileSync(path.join(RUN_DIR, 'developer-id.cer'), Buffer.alloc(64))
      return { outcome: 'continued' }
    }
    let findCount = 0
    mockState.findIdentityImpl = async () => {
      findCount += 1
      if (findCount === 1) {
        return { hasValidIdentity: false, stdout: '' }
      }
      if (findCount === 2) {
        return { hasValidIdentity: true, stdout: '' }
      }
      return { hasValidIdentity: false, stdout: '' }
    }
    mockState.scriptArgs = ['create', '--drive']
    await main()
    assert.equal(process.exitCode, 1)
    process.exitCode = undefined
    assert.equal(listReadCount, 2)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /keychain does not show a valid identity after import/,
    )

    // Drive succeeds, but portal re-read row count differs -> warns and succeeds
    resetMocks()
    let rereadCount = 0
    mockState.callImpl = async (_tool, args) => {
      const expr = String(args?.['expression'] ?? '')
      if (expr.includes('Certificates, Identifiers')) {
        rereadCount += 1
        return {
          state: 'readable',
          rows: rereadCount === 1 ? 1 : 1,
          teamId: TEAM_ID,
        }
      }
      return { state: 'available' }
    }
    mockState.handoffImpl = async () => {
      mkdirSync(RUN_DIR, { recursive: true })
      writeFileSync(path.join(RUN_DIR, 'developer-id.cer'), Buffer.alloc(64))
      return { outcome: 'continued' }
    }
    let idChecks = 0
    mockState.findIdentityImpl = async () => {
      idChecks += 1
      return { hasValidIdentity: idChecks >= 2, stdout: '' }
    }
    mockState.scriptArgs = ['create', '--drive', '--allow-additional']
    await main()
    assert.equal(process.exitCode, 0)
    process.exitCode = undefined
    assert.ok(mockState.logs.some(l => l.level === 'warn'))
    assert.ok(mockState.logs.some(l => l.level === 'success'))

    // Drive succeeds cleanly when portal row count increments by 1
    resetMocks()
    let cleanRead = 0
    mockState.callImpl = async (_tool, args) => {
      const expr = String(args?.['expression'] ?? '')
      if (expr.includes('Certificates, Identifiers')) {
        cleanRead += 1
        return {
          state: 'readable',
          rows: cleanRead === 1 ? 0 : 1,
          teamId: TEAM_ID,
        }
      }
      return { state: 'available' }
    }
    mockState.handoffImpl = async () => {
      mkdirSync(RUN_DIR, { recursive: true })
      writeFileSync(path.join(RUN_DIR, 'developer-id.cer'), Buffer.alloc(64))
      return { outcome: 'continued' }
    }
    let cleanIdChecks = 0
    mockState.findIdentityImpl = async () => {
      cleanIdChecks += 1
      return { hasValidIdentity: cleanIdChecks >= 2, stdout: '' }
    }
    mockState.scriptArgs = ['create', '--drive']
    await main()
    assert.equal(process.exitCode, 0)
    process.exitCode = undefined
    assert.equal(
      mockState.logs.some(l => l.level === 'warn'),
      false,
    )
    assert.ok(mockState.logs.some(l => l.level === 'success'))
  })
})

test('main export-p12 handles unattended refusal, export failure, and default/custom output success', async t => {
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-export-p12-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Unattended session fails
  resetMocks()
  mockState.attended = false
  mockState.scriptArgs = ['export-p12']
  await main()
  assert.equal(process.exitCode, 1)
  process.exitCode = undefined
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /requires an attended macOS terminal/,
  )

  // Attended session, export fails
  resetMocks()
  mockState.attended = true
  mockState.exportP12Impl = async () => ({ code: 1, stdout: '' })
  mockState.scriptArgs = ['export-p12']
  await main()
  assert.equal(process.exitCode, 1)
  process.exitCode = undefined
  assert.equal(
    mockState.exportP12Calls[0]?.outputPath,
    path.join(RUN_DIR, 'developer-id.p12'),
  )
  assert.match(mockState.logs.at(-1)?.message ?? '', /security export exited 1/)

  // Attended session, custom output succeeds
  resetMocks()
  mockState.attended = true
  const customOut = path.join(dir, 'nested', 'custody.p12')
  mockState.scriptArgs = ['export-p12', '--output', customOut]
  await main()
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.equal(mockState.exportP12Calls[0]?.outputPath, customOut)
  assert.deepEqual(
    mockState.logs.map(l => l.level),
    ['success', 'log'],
  )
})

test('CLI entrypoint responds to --describe --json without launching a browser', () => {
  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/registry/apple/developer-id-cert.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout) as { description?: string }
  assert.match(parsed.description ?? '', /Developer ID Application/)
})

test('CLI entrypoint executes main via runMain when invoked as a script', t => {
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-cert-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isAttendedAppleSession() { return false }',
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/apple/developer-id-cert.mts') &&
      specifier === './util.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cli-util' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )
  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/registry/apple/developer-id-cert.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, 'export-p12'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /requires an attended macOS terminal/)
})
