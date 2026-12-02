import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { REPO_ROOT } from '../../../../../.vowen/scripts/paths.mts'
import type { captureAppleCommand } from '../../../../../.vowen/scripts/registry/apple/capture.mts'

interface CaptureMockCall {
  args: string[]
  command: string
  cwd: string
  options?: { maxBytes?: number | undefined; timeoutMs?: number | undefined }
}

interface SignatureMockState {
  calls: CaptureMockCall[]
  impl: typeof captureAppleCommand
}

const MOCK_KEY = Symbol.for('vowen.test.appleSignatureMocks')
const VALID_TEAM_ID = 'TEAM123456'
const VALID_STDERR = [
  'Executable=/tmp/vowen',
  'CodeDirectory v=20500 size=512 flags=0x10000(runtime) hashes=12+3 location=embedded',
  `TeamIdentifier=${VALID_TEAM_ID}`,
].join('\n')

const mockState: SignatureMockState = {
  calls: [],
  impl: async () => ({ code: 0, stderr: VALID_STDERR, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:apple-signature-capture') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleSignatureMocks')]
          export async function captureAppleCommand(command, args, cwd, options) {
            state.calls.push({ command, args, cwd, options })
            return state.impl(command, args, cwd, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/signature.mts',
      ) &&
      specifier === './capture.mts'
    ) {
      return { shortCircuit: true, url: 'mock:apple-signature-capture' }
    }
    return nextResolve(specifier, context)
  },
})

const { parseAppleSignatureEvidence, verifyAppleSignature } =
  await import('../../../../../.vowen/scripts/registry/apple/signature.mts')

function writeTempBinary(dir: string, name: string, bytes: Buffer): string {
  const filePath = path.join(dir, name)
  writeFileSync(filePath, bytes)
  return filePath
}

test('parseAppleSignatureEvidence accepts valid TeamIdentifier and hardened runtime flags', () => {
  assert.deepEqual(parseAppleSignatureEvidence(VALID_STDERR, VALID_TEAM_ID), {
    hardenedRuntime: true,
    teamId: VALID_TEAM_ID,
    verified: true,
  })

  const bareFlagsStderr = [
    'CodeDirectory v=20500 flags=0x00010002',
    `TeamIdentifier=${VALID_TEAM_ID}`,
  ].join('\n')
  assert.deepEqual(
    parseAppleSignatureEvidence(bareFlagsStderr, VALID_TEAM_ID),
    {
      hardenedRuntime: true,
      teamId: VALID_TEAM_ID,
      verified: true,
    },
  )
})

test('parseAppleSignatureEvidence rejects invalid team ids and incomplete or mismatched evidence', () => {
  for (const badTeamId of ['', 'team123456', 'TEAM12345', 'TEAM1234567']) {
    assert.throws(
      () => parseAppleSignatureEvidence(VALID_STDERR, badTeamId),
      /Apple signature evidence is invalid\./,
    )
  }

  const incompleteCases = [
    'CodeDirectory flags=0x10000(runtime)',
    `CodeDirectory flags=0x10000(runtime)\nTeamIdentifier=${VALID_TEAM_ID}\nTeamIdentifier=${VALID_TEAM_ID}`,
    `TeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=0x10000(runtime)\nCodeDirectory flags=0x10000(runtime)\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectoryExtra flags=0x10000(runtime)\nTeamIdentifier=${VALID_TEAM_ID}`,
  ]
  for (const stderr of incompleteCases) {
    assert.throws(
      () => parseAppleSignatureEvidence(stderr, VALID_TEAM_ID),
      /Apple signature evidence is incomplete or ambiguous\./,
    )
  }

  const mismatchCases = [
    `CodeDirectory flags=0x10000(runtime)\nTeamIdentifier=OTHER12345`,
    `CodeDirectory\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=0x10000(runtime) flags=0x10000(runtime)\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=10000\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=0x123456789\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=0x0(none)\nTeamIdentifier=${VALID_TEAM_ID}`,
    `CodeDirectory flags=0x0002(adhoc)\nTeamIdentifier=${VALID_TEAM_ID}`,
  ]
  for (const stderr of mismatchCases) {
    assert.throws(
      () => parseAppleSignatureEvidence(stderr, VALID_TEAM_ID),
      /Apple signature evidence does not match the expected signature\./,
    )
  }
})

test('verifyAppleSignature validates platform, binary path, team id, and Mach-O header', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-sig-validate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await assert.rejects(
    () =>
      verifyAppleSignature('/tmp/bin', VALID_TEAM_ID, {
        platform: 'linux',
      }),
    /Apple signature verification requires macOS\./,
  )

  for (const badPath of ['', '   ', null as unknown as string]) {
    await assert.rejects(
      () =>
        verifyAppleSignature(badPath, VALID_TEAM_ID, {
          platform: 'darwin',
        }),
      /Apple signature binary path is invalid\./,
    )
  }

  await assert.rejects(
    () =>
      verifyAppleSignature('/tmp/bin', 'invalid-id', {
        platform: 'darwin',
      }),
    /Apple signature team identifier is invalid\./,
  )

  await assert.rejects(
    () =>
      verifyAppleSignature(path.join(dir, 'missing'), VALID_TEAM_ID, {
        platform: 'darwin',
      }),
    /Apple signature binary must be a thin Mach-O file\./,
  )

  const shortFile = writeTempBinary(dir, 'short', Buffer.from([0xcf, 0xfa]))
  await assert.rejects(
    () =>
      verifyAppleSignature(shortFile, VALID_TEAM_ID, {
        platform: 'darwin',
      }),
    /Apple signature binary must be a thin Mach-O file\./,
  )

  const elfFile = writeTempBinary(
    dir,
    'elf',
    Buffer.from('7f454c4602010100', 'hex'),
  )
  await assert.rejects(
    () =>
      verifyAppleSignature(elfFile, VALID_TEAM_ID, {
        platform: 'darwin',
      }),
    /Apple signature binary must be a thin Mach-O file\./,
  )

  for (const magic of ['cefaedfe', 'cffaedfe', 'feedface', 'feedfacf']) {
    const machO = writeTempBinary(
      dir,
      `macho-${magic}`,
      Buffer.from(`${magic}00000000`, 'hex'),
    )
    const receipt = await verifyAppleSignature(machO, VALID_TEAM_ID, {
      capture: async () => ({ code: 0, stderr: VALID_STDERR, stdout: '' }),
      platform: 'darwin',
    })
    assert.deepEqual(receipt, {
      hardenedRuntime: true,
      teamId: VALID_TEAM_ID,
      verified: true,
    })
  }
})

test('verifyAppleSignature exercises default capture and handles codesign command failures', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-sig-exec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const binPath = writeTempBinary(
    dir,
    'vowen',
    Buffer.from('cffaedfe00000000', 'hex'),
  )

  mockState.calls.length = 0
  mockState.impl = async () => ({ code: 0, stderr: VALID_STDERR, stdout: '' })
  const defaultReceipt = await verifyAppleSignature(binPath, VALID_TEAM_ID, {
    platform: 'darwin',
  })
  assert.deepEqual(defaultReceipt, {
    hardenedRuntime: true,
    teamId: VALID_TEAM_ID,
    verified: true,
  })
  assert.equal(mockState.calls.length, 2)
  assert.equal(mockState.calls[0]?.command, 'codesign')
  assert.equal(mockState.calls[0]?.cwd, REPO_ROOT)
  assert.deepEqual(mockState.calls[0]?.options, {
    maxBytes: 65_536,
    timeoutMs: 30_000,
  })
  assert.deepEqual(mockState.calls[0]?.args.slice(0, 4), [
    '--verify',
    '--strict',
    '--all-architectures',
    '-R',
  ])
  assert.match(
    mockState.calls[0]?.args[4] ?? '',
    /subject\.OU\] = "TEAM123456"/,
  )
  assert.equal(mockState.calls[0]?.args[5], binPath)
  assert.deepEqual(mockState.calls[1]?.args, [
    '--display',
    '--verbose=4',
    binPath,
  ])

  await assert.rejects(
    () =>
      verifyAppleSignature(binPath, VALID_TEAM_ID, {
        capture: async () => {
          throw new Error('spawn failed')
        },
        platform: 'darwin',
      }),
    /Apple signature verification command failed\./,
  )

  await assert.rejects(
    () =>
      verifyAppleSignature(binPath, VALID_TEAM_ID, {
        capture: async () => ({ code: 1, stderr: 'invalid', stdout: '' }),
        platform: 'darwin',
      }),
    /Apple signature verification failed\./,
  )

  let callCount = 0
  await assert.rejects(
    () =>
      verifyAppleSignature(binPath, VALID_TEAM_ID, {
        capture: async () => {
          callCount += 1
          if (callCount === 1) {
            return { code: 0, stderr: '', stdout: '' }
          }
          throw new Error('display failed')
        },
        platform: 'darwin',
      }),
    /Apple signature metadata command failed\./,
  )

  let displayNonZeroCount = 0
  await assert.rejects(
    () =>
      verifyAppleSignature(binPath, VALID_TEAM_ID, {
        capture: async () => {
          displayNonZeroCount += 1
          if (displayNonZeroCount === 1) {
            return { code: 0, stderr: '', stdout: '' }
          }
          return { code: 2, stderr: '', stdout: '' }
        },
        platform: 'darwin',
      }),
    /Apple signature metadata command failed\./,
  )

  let badEvidenceCount = 0
  await assert.rejects(
    () =>
      verifyAppleSignature(binPath, VALID_TEAM_ID, {
        capture: async () => {
          badEvidenceCount += 1
          if (badEvidenceCount === 1) {
            return { code: 0, stderr: '', stdout: '' }
          }
          return { code: 0, stderr: 'missing fields', stdout: '' }
        },
        platform: 'darwin',
      }),
    /Apple signature evidence is incomplete or ambiguous\./,
  )
})
