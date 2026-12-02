import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface LoadedVowenConfigStub {
  value: Record<string, unknown>
}

interface ViteRolldownMockState {
  debugCalls: Array<{ ns: string; msg: string }>
  failMessages: string[]
  loadVowenConfig: (
    repoRoot?: string | undefined,
  ) => LoadedVowenConfigStub | undefined
  logMessages: string[]
  pnpmLock: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setPnpmLock: (lockPath: string) => void
}

const MOCK_KEY = Symbol.for('vowen.vite-is-rolldown-native.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vite-is-rolldown-native.mts'),
).href

const mockState: ViteRolldownMockState = {
  debugCalls: [],
  failMessages: [],
  loadVowenConfig: () => undefined,
  logMessages: [],
  pnpmLock: path.join(os.tmpdir(), 'nonexistent-pnpm-lock.yaml'),
  runMainCalls: [],
  setPnpmLock: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vrn-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vite-is-rolldown-native.test.mocks')]
          export function getScriptLogger() {
            return {
              error: () => {},
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:vrn-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vite-is-rolldown-native.test.mocks')]
          export function debugNs(ns, msg) {
            state.debugCalls.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:vrn-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vite-is-rolldown-native.test.mocks')]
          export let PNPM_LOCK = state.pnpmLock
          state.setPnpmLock = lockPath => {
            state.pnpmLock = lockPath
            PNPM_LOCK = lockPath
          }
          export function loadVowenConfig(repoRoot) {
            return state.loadVowenConfig(repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:vrn-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:vrn-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vite-is-rolldown-native.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:vrn-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:vrn-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:vrn-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:vrn-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:vrn-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { esbuildAllowReason, main, scanLock } =
  await import('../../../../.vowen/scripts/check/vite-is-rolldown-native.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.failMessages.length = 0
  mockState.loadVowenConfig = () => undefined
  mockState.logMessages.length = 0
  mockState.setPnpmLock(path.join(os.tmpdir(), 'nonexistent-pnpm-lock.yaml'))
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('vite-is-rolldown-native', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('reads vite.allowEsbuild opt-out reason safely from vowen config', () => {
    mockState.loadVowenConfig = () => undefined
    assert.equal(esbuildAllowReason('/repo'), undefined)

    mockState.loadVowenConfig = () => ({ value: { vite: null } })
    assert.equal(esbuildAllowReason('/repo'), undefined)

    mockState.loadVowenConfig = () => ({ value: { vite: 'invalid' } })
    assert.equal(esbuildAllowReason('/repo'), undefined)

    mockState.loadVowenConfig = () => ({
      value: { vite: { allowEsbuild: '' } },
    })
    assert.equal(esbuildAllowReason('/repo'), undefined)

    mockState.loadVowenConfig = () => ({
      value: { vite: { allowEsbuild: 'browser-bundle e2e' } },
    })
    assert.equal(esbuildAllowReason('/repo'), 'browser-bundle e2e')
  })

  it('scans pnpm-lock.yaml for vite<8 and esbuild entries while deduplicating peer hashes', () => {
    const cleanLock = [
      'packages:',
      '  vite@8.0.14(@types/node@22.0.0):',
      '    resolution: {integrity: sha512-x}',
      '  rolldown@1.0.0:',
      '    resolution: {integrity: sha512-y}',
      '  esbuild-wasm@0.24.0:',
      '    resolution: {integrity: sha512-z}',
    ].join('\n')
    assert.deepEqual(scanLock(cleanLock), [])

    const dirtyLock = [
      'packages:',
      "  'vite@7.3.2(@types/node@20.0.0)':",
      '  vite@7.3.2(rollup@4.0.0):',
      '  esbuild@0.27.7:',
      '  esbuild@0.27.7(peer@1.0.0):',
      "  '@esbuild/darwin-arm64@0.27.7':",
      "  '@esbuild/darwin-arm64@0.27.7':",
    ].join('\r\n')
    assert.deepEqual(scanLock(dirtyLock), [
      { kind: 'vite-too-old', spec: 'vite@7.3.2' },
      { kind: 'esbuild-present', spec: 'esbuild@0.27.7' },
      { kind: 'esbuild-present', spec: '@esbuild/darwin-arm64@0.27.7' },
    ])
  })

  it('passes when lockfile is absent or clean and honors --quiet', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vrn-clean-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const missingLock = path.join(dir, 'missing-pnpm-lock.yaml')
    mockState.setPnpmLock(missingLock)

    process.argv = ['node', 'vite-is-rolldown-native.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(mockState.debugCalls[0]!.msg, /no pnpm-lock\.yaml/)

    mockState.debugCalls.length = 0
    process.argv = ['node', 'vite-is-rolldown-native.mts', '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)

    const lockPath = path.join(dir, 'pnpm-lock.yaml')
    writeFileSync(lockPath, 'packages:\n  vite@8.0.0:\n', 'utf8')
    mockState.setPnpmLock(lockPath)

    process.argv = ['node', 'vite-is-rolldown-native.mts']
    main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(mockState.debugCalls[0]!.msg, /vite is 8\.x rolldown-native/)

    mockState.debugCalls.length = 0
    process.argv = ['node', 'vite-is-rolldown-native.mts', '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('tolerates esbuild when allowEsbuild is declared but always fails on vite<8 or unallowed esbuild', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vrn-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const lockPath = path.join(dir, 'pnpm-lock.yaml')
    mockState.setPnpmLock(lockPath)

    // Tolerated esbuild without vite<8.
    writeFileSync(
      lockPath,
      'packages:\n  vite@8.0.1:\n  esbuild@0.27.7:\n',
      'utf8',
    )
    mockState.loadVowenConfig = () => ({
      value: { vite: { allowEsbuild: 'browser-bundle e2e' } },
    })
    process.argv = ['node', 'vite-is-rolldown-native.mts']
    process.exitCode = 0
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.match(
      mockState.logMessages[0] ?? '',
      /tolerating 1 esbuild resolution\(s\) — vowen\.json vite\.allowEsbuild: browser-bundle e2e/,
    )
    assert.equal(mockState.debugCalls.length, 1)

    // Tolerated esbuild with --quiet suppresses tolerated log and debug pass.
    mockState.logMessages.length = 0
    mockState.debugCalls.length = 0
    process.argv = ['node', 'vite-is-rolldown-native.mts', '--quiet']
    main()
    assert.equal(mockState.logMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 0)

    // Unallowed esbuild + vite<8 fails with details for both.
    mockState.loadVowenConfig = () => undefined
    writeFileSync(
      lockPath,
      'packages:\n  vite@7.3.2:\n  esbuild@0.27.7:\n',
      'utf8',
    )
    process.argv = ['node', 'vite-is-rolldown-native.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /2 rolldown-native violation\(s\)/)
    assert.ok(
      mockState.logMessages.some(m =>
        m.includes('vite < 8 hard-depends on esbuild'),
      ),
    )
    assert.ok(
      mockState.logMessages.some(m =>
        m.includes('esbuild is vowen-banned (rolldown is the bundler)'),
      ),
    )
  })
})
