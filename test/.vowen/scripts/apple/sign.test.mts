import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { withEnv, withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface LogCall {
  level: 'fail' | 'info' | 'warn'
  message: string
}

interface SignMockState {
  logs: LogCall[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.appleSignMocks')
const VALID_HASH = '0123456789abcdef0123456789abcdef01234567'
const SECOND_HASH = 'fedcba9876543210fedcba9876543210fedcba98'
const IDENTITY_LABEL = 'Developer ID Application: Vowen Inc. (TEAM123456)'

const mockState: SignMockState = {
  logs: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sign-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleSignMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:sign-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleSignMocks')]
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
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/apple/sign.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:sign-child-process' }
      }
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:sign-logger' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  adHocSign,
  developerIdSign,
  isIdentityInKeychain,
  isMachOBinary,
  parseSigningIdentityHash,
  resolveDeveloperIdIdentity,
  selectCodesignArgs,
} = await import('../../../../.vowen/scripts/apple/sign.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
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

function createTempMachO(
  dir: string,
  name = 'bin',
  magic = [0xcf, 0xfa, 0xed, 0xfe],
): string {
  const filePath = path.join(dir, name)
  writeFileSync(filePath, Buffer.from([...magic, 0x00, 0x00, 0x00, 0x00]))
  return filePath
}

test('isMachOBinary detects all four Mach-O magics and rejects non-Mach-O, missing, and unreadable paths', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-sign-macho-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(await isMachOBinary(path.join(dir, 'missing')), false)

  const textFile = path.join(dir, 'script.js')
  writeFileSync(textFile, 'console.log(1)\n')
  assert.equal(await isMachOBinary(textFile), false)

  const subDir = path.join(dir, 'subdir')
  mkdirSync(subDir)
  assert.equal(await isMachOBinary(subDir), false)

  const magics: Array<[string, number[]]> = [
    ['be32', [0xfe, 0xed, 0xfa, 0xce]],
    ['le32', [0xce, 0xfa, 0xed, 0xfe]],
    ['be64', [0xfe, 0xed, 0xfa, 0xcf]],
    ['le64', [0xcf, 0xfa, 0xed, 0xfe]],
  ]
  for (const [label, bytes] of magics) {
    const filePath = createTempMachO(dir, label, bytes)
    assert.equal(await isMachOBinary(filePath), true)
  }
})

test('resolveDeveloperIdIdentity and selectCodesignArgs resolve precedence and flags', () => {
  const resolved = withEnvSync(
    {
      APPLE_DEVELOPER_ID_IDENTITY: 'Env Identity',
      APPLE_TEAM_ID: 'TEAM123456',
    },
    () => ({
      explicit: resolveDeveloperIdIdentity('Explicit Identity'),
      fromEnv: resolveDeveloperIdIdentity(undefined),
    }),
  )
  assert.equal(resolved.explicit, 'Explicit Identity')
  assert.equal(resolved.fromEnv, 'Env Identity')

  const fromTeam = withEnvSync(
    {
      APPLE_DEVELOPER_ID_IDENTITY: undefined,
      APPLE_TEAM_ID: 'TEAM123456',
    },
    () => resolveDeveloperIdIdentity(undefined),
  )
  assert.equal(fromTeam, 'Developer ID Application: Vowen Inc. (TEAM123456)')

  assert.deepEqual(
    selectCodesignArgs('/tmp/my-bin', {
      identity: 'SIGN-ID',
    }),
    [
      '--sign',
      'SIGN-ID',
      '--force',
      '--timestamp',
      '--options',
      'runtime',
      '/tmp/my-bin',
    ],
  )

  assert.deepEqual(
    selectCodesignArgs('/tmp/my-bin', {
      entitlementsPath: '/tmp/entitlements.plist',
      hardenedRuntime: false,
      identity: 'SIGN-ID',
    }),
    [
      '--sign',
      'SIGN-ID',
      '--force',
      '--timestamp',
      '--entitlements',
      '/tmp/entitlements.plist',
      '/tmp/my-bin',
    ],
  )
})

test('parseSigningIdentityHash matches unique label or hash and rejects invalid/ambiguous output', () => {
  const sampleStdout = [
    `  1) ${VALID_HASH} "${IDENTITY_LABEL}"`,
    `  2) ${SECOND_HASH} "Apple Development: Other (XYZ)" (CSSMERR_TP_CERT_EXPIRED)`,
    '     1 valid identities found',
  ].join('\r\n')

  assert.equal(
    parseSigningIdentityHash(sampleStdout, IDENTITY_LABEL),
    VALID_HASH.toUpperCase(),
  )
  assert.equal(
    parseSigningIdentityHash(sampleStdout, VALID_HASH.toUpperCase()),
    VALID_HASH.toUpperCase(),
  )
  assert.equal(
    parseSigningIdentityHash(sampleStdout, 'Apple Development: Other (XYZ)'),
    undefined,
  )

  const duplicateStdout = [
    `  1) ${VALID_HASH} "${IDENTITY_LABEL}"`,
    `  2) ${VALID_HASH.toUpperCase()} "${IDENTITY_LABEL}"`,
  ].join('\n')
  assert.equal(
    parseSigningIdentityHash(duplicateStdout, IDENTITY_LABEL),
    VALID_HASH.toUpperCase(),
  )

  const ambiguousStdout = [
    `  1) ${VALID_HASH} "${IDENTITY_LABEL}"`,
    `  2) ${SECOND_HASH} "${IDENTITY_LABEL}"`,
  ].join('\n')
  assert.equal(
    parseSigningIdentityHash(ambiguousStdout, IDENTITY_LABEL),
    undefined,
  )
})

test('isIdentityInKeychain checks security output and returns false when security fails', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: `  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n`,
    stderr: '',
  })
  assert.equal(await isIdentityInKeychain(IDENTITY_LABEL), true)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'security',
    args: ['find-identity', '-v', '-p', 'codesigning'],
    options: { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 },
  })

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.equal(await isIdentityInKeychain(IDENTITY_LABEL), false)

  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('security crashed')
  }
  assert.equal(await isIdentityInKeychain(IDENTITY_LABEL), false)
})

test('adHocSign handles non-darwin, non-Mach-O, already-signed, unsigned, beforeSign, and signing failure', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-sign-adhoc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const machoPath = createTempMachO(dir)
  const textPath = path.join(dir, 'notes.txt')
  writeFileSync(textPath, 'hello')

  // Non-darwin no-op
  resetMocks()
  await withPlatform('linux', () => adHocSign(machoPath))
  assert.equal(mockState.spawnCalls.length, 0)

  // Non-Mach-O no-op
  resetMocks()
  await withPlatform('darwin', () => adHocSign(textPath))
  assert.equal(mockState.spawnCalls.length, 0)

  // Already validly signed -> verify succeeds, skip signing and beforeSign
  resetMocks()
  let beforeCalled = false
  await withPlatform('darwin', () =>
    adHocSign(machoPath, () => {
      beforeCalled = true
    }),
  )
  assert.equal(beforeCalled, false)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'codesign',
    args: ['--verify', machoPath],
    options: { stdio: 'ignore' },
  })

  // Unsigned -> verify rejects, beforeSign runs, ad-hoc signs without callback first
  resetMocks()
  mockState.spawnHandler = async (_command, args) => {
    if (args[0] === '--verify') {
      throw new Error('not signed')
    }
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  await withPlatform('darwin', () => adHocSign(machoPath))
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1], {
    command: 'codesign',
    args: ['--sign', '-', '--force', machoPath],
    options: {},
  })
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: `Ad-hoc signing: ${path.basename(machoPath)}` },
    { level: 'info', message: 'Binary signed successfully' },
  ])

  // Unsigned with async beforeSign and signing failure
  resetMocks()
  const events: string[] = []
  mockState.spawnHandler = async (_command, args) => {
    if (args[0] === '--verify') {
      throw new Error('invalid signature')
    }
    events.push('codesign')
    throw new Error('codesign boom')
  }
  await assert.rejects(
    () =>
      withPlatform('darwin', () =>
        adHocSign(machoPath, async () => {
          events.push('beforeSign')
        }),
      ),
    /codesign boom/u,
  )
  assert.deepEqual(events, ['beforeSign', 'codesign'])
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: `Ad-hoc signing: ${path.basename(machoPath)}` },
    { level: 'fail', message: 'Code signing failed: codesign boom' },
  ])
})

test('developerIdSign handles non-darwin, non-Mach-O, missing identity, success, and codesign error', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-sign-devid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const machoPath = createTempMachO(dir)
  const textPath = path.join(dir, 'plain.txt')
  writeFileSync(textPath, 'plain')

  // Non-darwin returns false
  resetMocks()
  assert.equal(
    await withPlatform('linux', () => developerIdSign(machoPath)),
    false,
  )
  assert.equal(mockState.spawnCalls.length, 0)

  // Non-Mach-O returns false
  resetMocks()
  assert.equal(
    await withPlatform('darwin', () => developerIdSign(textPath)),
    false,
  )
  assert.equal(mockState.spawnCalls.length, 0)

  // Missing identity in keychain throws
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '0 valid identities found\n',
    stderr: '',
  })
  await assert.rejects(
    () =>
      withPlatform('darwin', () =>
        withEnv({ APPLE_DEVELOPER_ID_IDENTITY: IDENTITY_LABEL }, () =>
          developerIdSign(machoPath),
        ),
      ),
    /Developer ID signing is unavailable\./u,
  )

  // Success with explicit options
  resetMocks()
  mockState.spawnHandler = async command => {
    if (command === 'security') {
      return {
        code: 0,
        signal: null,
        stdout: `  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n`,
        stderr: '',
      }
    }
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  const signed = await withPlatform('darwin', () =>
    developerIdSign(machoPath, {
      entitlementsPath: '/tmp/app.entitlements',
      hardenedRuntime: true,
      identity: IDENTITY_LABEL,
    }),
  )
  assert.equal(signed, true)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1], {
    command: 'codesign',
    args: [
      '--sign',
      VALID_HASH.toUpperCase(),
      '--force',
      '--timestamp',
      '--options',
      'runtime',
      '--entitlements',
      '/tmp/app.entitlements',
      machoPath,
    ],
    options: { stdio: ['ignore', 'pipe', 'pipe'] },
  })
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message: `Developer ID signing: ${path.basename(machoPath)}`,
    },
    {
      level: 'info',
      message: 'Binary signed successfully with Developer ID identity',
    },
  ])

  // codesign failure throws structured What/Where/Saw/Fix error
  resetMocks()
  mockState.spawnHandler = async command => {
    if (command === 'security') {
      return {
        code: 0,
        signal: null,
        stdout: `  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n`,
        stderr: '',
      }
    }
    throw new Error('errSecInternalComponent')
  }
  await assert.rejects(
    () =>
      withPlatform('darwin', () =>
        developerIdSign(machoPath, { identity: IDENTITY_LABEL }),
      ),
    /What:\s+Developer ID code signing failed/u,
  )
})
