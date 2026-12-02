import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface CargoPackageStub {
  manifestPath: string
  name: string
  version: string
}

interface VersionAheadMockState {
  errorCalls: unknown[]
  failMessages: string[]
  fetchPublishedState: (
    name: string,
  ) => Promise<{ latest: string | undefined; versions: string[] }>
  fetchPublishedVersion: (name: string) => Promise<string | undefined>
  readPublishableCargoPackages: () => Promise<CargoPackageStub[]>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for(
  'vowen.version-is-not-ahead-of-published.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/version-is-not-ahead-of-published.mts'),
).href

const mockState: VersionAheadMockState = {
  errorCalls: [],
  failMessages: [],
  fetchPublishedState: async () => ({ latest: undefined, versions: [] }),
  fetchPublishedVersion: async () => undefined,
  readPublishableCargoPackages: async () => [],
  repoRoot: os.tmpdir(),
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vna-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
          export function getScriptLogger() {
            return {
              error: err => state.errorCalls.push(err),
              fail: msg => state.failMessages.push(msg),
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:vna-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            state.repoRoot = dir
            REPO_ROOT = dir
          }
        `,
      }
    }
    if (url === 'mock:vna-cargo-reg') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
          export function fetchPublishedVersion(name) {
            return state.fetchPublishedVersion(name)
          }
        `,
      }
    }
    if (url === 'mock:vna-cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
          export function readPublishableCargoPackages() {
            return state.readPublishableCargoPackages()
          }
        `,
      }
    }
    if (url === 'mock:vna-npm-reg') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
          export function fetchPublishedState(name) {
            return state.fetchPublishedState(name)
          }
        `,
      }
    }
    if (url === 'mock:vna-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:vna-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-is-not-ahead-of-published.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:vna-logger' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:vna-paths' }
      }
      if (specifier === '../registry/cargo/registry.mts') {
        return { shortCircuit: true, url: 'mock:vna-cargo-reg' }
      }
      if (specifier === '../registry/cargo/shared.mts') {
        return { shortCircuit: true, url: 'mock:vna-cargo-shared' }
      }
      if (specifier === '../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:vna-npm-reg' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:vna-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:vna-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { evaluateVersionAhead, main, publishedVersionForManifestLine } =
  await import('../../../../.vowen/scripts/check/version-is-not-ahead-of-published.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  mockState.errorCalls.length = 0
  mockState.failMessages.length = 0
  mockState.fetchPublishedState = async () => ({
    latest: undefined,
    versions: [],
  })
  mockState.fetchPublishedVersion = async () => undefined
  mockState.readPublishableCargoPackages = async () => []
  mockState.setRepoRoot(os.tmpdir())
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('version-is-not-ahead-of-published', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('selects newest published version on the manifest major line or falls back to latest', () => {
    assert.equal(
      publishedVersionForManifestLine({
        latest: '2.4.0',
        manifestVersion: '1.3.0',
        versions: ['1.0.0', '2.0.0', '1.2.1', '1.1.0', '2.4.0'],
      }),
      '1.2.1',
    )

    assert.equal(
      publishedVersionForManifestLine({
        latest: '2.4.0',
        manifestVersion: '3.0.0',
        versions: ['1.0.0', '2.4.0'],
      }),
      '2.4.0',
    )

    assert.equal(
      publishedVersionForManifestLine({
        latest: undefined,
        manifestVersion: '1.0.0',
        versions: [],
      }),
      undefined,
    )
  })

  it('evaluates version ahead rules across unpublished, placeholder, equal/behind, single bump, and skip-risk states', () => {
    assert.deepEqual(
      evaluateVersionAhead({
        manifestVersion: '1.0.0',
        publishedVersion: undefined,
      }),
      {
        ok: true,
        reason:
          'no published version (first release or registry unreachable) — nothing to compare',
      },
    )

    const placeholderOk = evaluateVersionAhead({
      manifestVersion: '1.0.0-prerelease',
      npmPlaceholderOnly: true,
      publishedVersion: '0.0.0',
    })
    assert.equal(placeholderOk.ok, true)
    assert.match(placeholderOk.reason, /0\.0\.0 reservation seed/)

    const atPublished = evaluateVersionAhead({
      manifestVersion: '1.2.3-prerelease',
      publishedVersion: '1.2.3',
    })
    assert.equal(atPublished.ok, true)
    assert.match(atPublished.reason, /at or behind published 1\.2\.3/)

    for (const next of ['1.2.4', '1.3.0', '2.0.0']) {
      const pendingOk = evaluateVersionAhead({
        manifestVersion: next,
        publishedVersion: '1.2.3',
      })
      assert.equal(pendingOk.ok, true)
      assert.match(pendingOk.reason, /single pending bump/)
    }

    const tooFar = evaluateVersionAhead({
      manifestVersion: '1.2.5',
      publishedVersion: '1.2.3',
    })
    assert.equal(tooFar.ok, false)
    assert.match(tooFar.reason, /more than one release ahead/)
  })

  it('skips npm when package.json is absent, invalid, incomplete, or private, and checks publishable packages', async t => {
    const missingDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-missing-'))
    t.after(() => rmSync(missingDir, { recursive: true, force: true }))
    mockState.setRepoRoot(missingDir)
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.failMessages.length, 0)

    const badJsonDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-badjson-'))
    t.after(() => rmSync(badJsonDir, { recursive: true, force: true }))
    writeFileSync(path.join(badJsonDir, 'package.json'), '{not json', 'utf8')
    mockState.setRepoRoot(badJsonDir)
    await main()
    assert.equal(mockState.failMessages.length, 0)

    const privateDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-priv-'))
    t.after(() => rmSync(privateDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(privateDir, 'package.json'),
      JSON.stringify({ name: 'priv', private: true, version: '9.9.9' }),
      'utf8',
    )
    mockState.setRepoRoot(privateDir)
    await main()
    assert.equal(mockState.failMessages.length, 0)

    const npmDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-npm-'))
    t.after(() => rmSync(npmDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(npmDir, 'package.json'),
      JSON.stringify({ name: 'demo', version: '0.1.0-prerelease' }),
      'utf8',
    )
    mockState.setRepoRoot(npmDir)
    mockState.fetchPublishedState = async () => ({
      latest: '0.0.0',
      versions: ['0.0.0'],
    })
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.failMessages.length, 0)

    writeFileSync(
      path.join(npmDir, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.5.0' }),
      'utf8',
    )
    mockState.fetchPublishedState = async () => ({
      latest: '1.2.0',
      versions: ['1.2.0'],
    })
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /\(npm\)/)
  })

  it('handles cargo metadata errors fail-open and reports crates ahead by more than one release', async t => {
    const cargoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-cargo-'))
    t.after(() => rmSync(cargoDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(cargoDir, 'Cargo.toml'),
      '[package]\nname = "crate-a"\nversion = "1.4.0"\n',
      'utf8',
    )
    mockState.setRepoRoot(cargoDir)

    mockState.readPublishableCargoPackages = async () => {
      throw new Error('cargo not installed')
    }
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.failMessages.length, 0)

    mockState.readPublishableCargoPackages = async () => [
      {
        manifestPath: path.join(cargoDir, 'crates/a/Cargo.toml'),
        name: 'crate-a',
        version: '1.0.1',
      },
      {
        manifestPath: path.join(cargoDir, 'crates/b/Cargo.toml'),
        name: 'crate-b',
        version: '1.4.0',
      },
    ]
    mockState.fetchPublishedVersion = async name =>
      name === 'crate-a' ? '1.0.0' : '1.1.0'

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /\(cargo:crate-b\)/)
  })

  it('runs entrypoint fail-open on unexpected errors', async t => {
    const npmDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vna-crash-'))
    t.after(() => rmSync(npmDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(npmDir, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0' }),
      'utf8',
    )
    mockState.setRepoRoot(npmDir)
    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)

    const boom = new Error('network exploded')
    mockState.fetchPublishedState = async () => {
      throw boom
    }
    process.exitCode = 1
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.errorCalls, [boom])
  })
})
