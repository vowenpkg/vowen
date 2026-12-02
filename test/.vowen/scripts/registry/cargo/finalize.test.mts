import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface FinalizeMockState {
  crateSha256Value: string
  finalizeCalls: Array<{
    archivePath: string
    name: string
    sha256: string
    version: string
  }>
  finalizeResult: boolean
  pkg: {
    manifestPath: string
    name: string
    version: string
  }
  publishedChecksum: string | undefined
  readCargoCalls: Array<string | undefined>
  tempRoot: string
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-cargo-finalize-test-'),
)
const MOCK_KEY = Symbol.for('vowen.test.cargoFinalizeMocks')

const mockState: FinalizeMockState = {
  crateSha256Value: 'b'.repeat(64),
  finalizeCalls: [],
  finalizeResult: true,
  pkg: {
    manifestPath: path.join(tempRoot, 'Cargo.toml'),
    name: 'vowen-finalize-crate',
    version: '0.2.0',
  },
  publishedChecksum: undefined,
  readCargoCalls: [],
  tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:finalize-crate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoFinalizeMocks')]
          export async function finalizePublishedCrateRelease(config) {
            state.finalizeCalls.push(config)
            return state.finalizeResult
          }
        `,
      }
    }
    if (url === 'mock:finalize-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoFinalizeMocks')]
          export async function fetchPublishedCrateChecksum() {
            return state.publishedChecksum
          }
        `,
      }
    }
    if (url === 'mock:finalize-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.cargoFinalizeMocks')]
          export function cratePath(name, version) {
            return path.join(state.tempRoot, 'target', 'package', name + '-' + version + '.crate')
          }
          export function crateSha256() {
            return state.crateSha256Value
          }
          export async function readCargoPackage(packageName) {
            state.readCargoCalls.push(packageName)
            return state.pkg
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/finalize.mts')
    ) {
      const map: Record<string, string> = {
        './crate.mts': 'mock:finalize-crate',
        './registry.mts': 'mock:finalize-registry',
        './shared.mts': 'mock:finalize-shared',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runFinalize } =
  await import('../../../../../.vowen/scripts/registry/cargo/finalize.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  const pkgDir = path.join(tempRoot, 'target', 'package')
  rmSync(pkgDir, { recursive: true, force: true })
  mkdirSync(pkgDir, { recursive: true })

  mockState.crateSha256Value = 'b'.repeat(64)
  mockState.finalizeCalls.length = 0
  mockState.finalizeResult = true
  mockState.publishedChecksum = undefined
  mockState.readCargoCalls.length = 0
}

function writeArchive(): string {
  const archivePath = path.join(
    tempRoot,
    'target',
    'package',
    'vowen-finalize-crate-0.2.0.crate',
  )
  mkdirSync(path.dirname(archivePath), { recursive: true })
  writeFileSync(archivePath, 'archive-bytes')
  return archivePath
}

test('runFinalize throws when the retained .crate archive is missing', async () => {
  resetMocks()
  await assert.rejects(
    () => runFinalize({ packageName: 'vowen-finalize-crate' }),
    /Cargo finalization archive is missing/,
  )
  assert.deepEqual(mockState.readCargoCalls, ['vowen-finalize-crate'])
})

test('runFinalize throws when published checksum is missing or mismatches archive', async () => {
  resetMocks()
  writeArchive()
  mockState.publishedChecksum = undefined
  await assert.rejects(
    () => runFinalize({}),
    /Cargo finalization archive does not match crates\.io\..*Saw no published checksum/,
  )

  resetMocks()
  writeArchive()
  mockState.publishedChecksum = 'c'.repeat(64)
  await assert.rejects(
    () => runFinalize({}),
    new RegExp(`Saw ${'c'.repeat(64)}; wanted ${mockState.crateSha256Value}`),
  )
})

test('runFinalize delegates to finalizePublishedCrateRelease and sets exitCode on false', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  process.exitCode = undefined
  const archivePath = writeArchive()
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.finalizeResult = true
  await runFinalize({ packageName: 'vowen-finalize-crate' })
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.finalizeCalls, [
    {
      archivePath,
      name: 'vowen-finalize-crate',
      sha256: mockState.crateSha256Value,
      version: '0.2.0',
    },
  ])

  resetMocks()
  process.exitCode = undefined
  writeArchive()
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.finalizeResult = false
  await runFinalize({})
  assert.equal(process.exitCode, 1)
})
