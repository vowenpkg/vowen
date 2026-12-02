import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import type { CargoCrateVersion } from '../../../../.vowen/scripts/check/multi-crate-cargo-versions-are-bare.mts'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-bare-'))

const MOCK_KEY = Symbol.for('vowen.test.multiCrateCargoBareMocks')
const mockState = {
  cargoHandler: async () => [] as CargoCrateVersion[],
  debugCalls: [] as Array<{ args: unknown[]; ns: string }>,
  debugThrow: false,
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => Promise<number | undefined>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.multiCrateCargoBareMocks')].repoRoot`,
      }
    }
    if (url === 'mock:cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.multiCrateCargoBareMocks')]
          export async function readPublishableCargoPackages() {
            return await state.cargoHandler()
          }
        `,
      }
    }
    if (url === 'mock:cargo-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.multiCrateCargoBareMocks')]
          export function debugNs(ns, ...args) {
            if (state.debugThrow) {
              throw new Error('debug exploded')
            }
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:cargo-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:cargo-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.multiCrateCargoBareMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/multi-crate-cargo-versions-are-bare.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cargo-paths' }
      }
      if (specifier === '../registry/cargo/shared.mts') {
        return { shortCircuit: true, url: 'mock:cargo-shared' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cargo-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cargo-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cargo-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { barePolicyViolations, isPrereleaseHint, main } =
  await import('../../../../.vowen/scripts/check/multi-crate-cargo-versions-are-bare.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('multi-crate-cargo-versions-are-bare', () => {
  it('detects prerelease and build hints', () => {
    assert.equal(isPrereleaseHint('1.2.3'), false)
    assert.equal(isPrereleaseHint('0.1.0-prerelease'), true)
    assert.equal(isPrereleaseHint('1.2.3+build.4'), true)
    assert.equal(isPrereleaseHint('1.2.3-rc.1+meta'), true)
  })

  it('flags prereleases only when more than one publishable crate exists', () => {
    assert.deepEqual(barePolicyViolations([]), [])
    assert.deepEqual(
      barePolicyViolations([{ name: 'solo', version: '0.1.0-prerelease' }]),
      [],
    )
    assert.deepEqual(
      barePolicyViolations([
        { name: 'crate-a', version: '1.0.0' },
        { name: 'crate-b', version: '2.0.0' },
      ]),
      [],
    )
    assert.deepEqual(
      barePolicyViolations([
        { name: 'crate-a', version: '1.0.0' },
        { name: 'crate-b', version: '0.2.0-rc.1' },
      ]),
      [{ name: 'crate-b', version: '0.2.0-rc.1' }],
    )
  })

  it('handles missing Cargo.toml, cargo failures, clean, quiet, violation, and entrypoint fail-open', async t => {
    const cargoTomlPath = path.join(tmpRoot, 'Cargo.toml')
    rmSync(cargoTomlPath, { force: true })
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    const stderrChunks: string[] = []
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      process.exitCode = undefined

      // 1. No Cargo.toml -> returns early.
      let cargoCalled = false
      mockState.cargoHandler = async () => {
        cargoCalled = true
        return []
      }
      await main()
      assert.equal(cargoCalled, false)

      // 2. Cargo.toml present, cargo metadata fails -> fails open.
      mkdirSync(tmpRoot, { recursive: true })
      writeFileSync(cargoTomlPath, '[workspace]\n', 'utf8')
      mockState.cargoHandler = async () => {
        throw new Error('cargo missing')
      }
      await main()
      assert.equal(process.exitCode, undefined)

      // 3. Empty publishable list -> returns early.
      mockState.cargoHandler = async () => []
      await main()
      assert.equal(process.exitCode, undefined)

      // 4. Clean multi-crate without --quiet -> logs via debugNs.
      mockState.debugCalls.length = 0
      process.argv = ['node', 'multi-crate-cargo-versions-are-bare.mts']
      mockState.cargoHandler = async () => [
        { name: 'crate-a', version: '1.0.0' },
        { name: 'crate-b', version: '1.2.0' },
      ]
      await main()
      assert.equal(mockState.debugCalls.length, 1)
      assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
      assert.match(
        String(mockState.debugCalls[0]?.args[0]),
        /OK \(2 publishable/,
      )

      // 5. Clean multi-crate with --quiet -> suppresses debugNs.
      mockState.debugCalls.length = 0
      process.argv = [
        'node',
        'multi-crate-cargo-versions-are-bare.mts',
        '--quiet',
      ]
      await main()
      assert.equal(mockState.debugCalls.length, 0)

      // 6. Violation -> logs error and sets exitCode = 1.
      mockState.cargoHandler = async () => [
        { name: 'crate-a', version: '1.0.0' },
        { name: 'crate-b', version: '0.2.0-prerelease' },
      ]
      await main()
      assert.match(stderrChunks.join(''), /crate-b 0\.2\.0-prerelease/)
      assert.equal(process.exitCode, 1)

      // 7. Entrypoint fail-open catch handler on unexpected exception.
      stderrChunks.length = 0
      process.exitCode = undefined
      process.argv = ['node', 'multi-crate-cargo-versions-are-bare.mts']
      mockState.cargoHandler = async () => [
        { name: 'crate-a', version: '1.0.0' },
      ]
      mockState.debugThrow = true
      assert.equal(mockState.runMainCalls.length, 1)
      const catchResult = await mockState.runMainCalls[0]!.fn()
      assert.equal(catchResult, 0)
      assert.match(stderrChunks.join(''), /debug exploded/)
    } finally {
      mockState.debugThrow = false
      process.argv = prevArgv
      process.exitCode = prevExitCode
      stderrMock.mock.restore()
      rmSync(cargoTomlPath, { force: true })
    }
  })
})
