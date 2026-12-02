import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  ManifestWriteConfig,
  ManifestWriteOutcome,
} from '../../../../.vowen/scripts/release/bump/manifest-write.mts'
import type { RegistryReleaseStateRead } from '../../../../.vowen/scripts/registry/npm/registry.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface HintMockState {
  fetchRegistryCalls: string[]
  fetchRegistryReleaseStateChecked: (
    name: string,
  ) => Promise<RegistryReleaseStateRead>
  isMainModule: boolean
  loggerInfos: string[]
  realWriteBumpedManifests?: (
    config: ManifestWriteConfig,
  ) => Promise<ManifestWriteOutcome>
  replaceVersionOverride?:
    | ((raw: string, nextVersion: string) => string)
    | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta | undefined }>
  scriptArgs: string[]
  setRepoRoot?: (rootPath: string) => void
  writeBumpedManifestsOverride?:
    | ((config: ManifestWriteConfig) => Promise<ManifestWriteOutcome>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.releaseHintMocks')
const realManifestWriteUrl = new URL(
  '../../../../.vowen/scripts/release/bump/manifest-write.mts',
  import.meta.url,
).href

const mockState: HintMockState = {
  fetchRegistryCalls: [],
  fetchRegistryReleaseStateChecked: async () => ({ reachable: false }),
  isMainModule: true,
  loggerInfos: [],
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hint-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          export let REPO_ROOT = '/nonexistent-vowen-test-root'
          state.setRepoRoot = nextRoot => {
            REPO_ROOT = nextRoot
          }
        `,
      }
    }
    if (url === 'mock:hint-is-main-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:hint-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:hint-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              info: message => state.loggerInfos.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:hint-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          export function fetchRegistryReleaseStateChecked(name) {
            state.fetchRegistryCalls.push(name)
            return state.fetchRegistryReleaseStateChecked(name)
          }
        `,
      }
    }
    if (url === 'mock:hint-manifest-write') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            replaceVersion as realReplaceVersion,
            writeBumpedManifests as realWriteBumpedManifests,
          } from ${JSON.stringify(realManifestWriteUrl)}
          const state = globalThis[Symbol.for('vowen.test.releaseHintMocks')]
          state.realWriteBumpedManifests = realWriteBumpedManifests
          export function replaceVersion(raw, nextVersion) {
            if (state.replaceVersionOverride) {
              return state.replaceVersionOverride(raw, nextVersion)
            }
            return realReplaceVersion(raw, nextVersion)
          }
          export async function writeBumpedManifests(config) {
            if (state.writeBumpedManifestsOverride) {
              return state.writeBumpedManifestsOverride(config)
            }
            return realWriteBumpedManifests(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/release/hint.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:hint-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:hint-is-main-module' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:hint-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:hint-script-output' }
      }
      if (specifier === '../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:hint-registry' }
      }
      if (specifier === './bump/manifest-write.mts') {
        return { shortCircuit: true, url: 'mock:hint-manifest-write' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, validateReleaseHint, writeReleaseHint } =
  await import('../../../../.vowen/scripts/release/hint.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.fetchRegistryCalls.length = 0
  mockState.fetchRegistryReleaseStateChecked = async () => ({
    reachable: false,
  })
  mockState.loggerInfos.length = 0
  mockState.scriptArgs = []
  mockState.writeBumpedManifestsOverride = undefined
}

function makeTempRepo(
  t: test.TestContext,
  manifest: Record<string, unknown> | string = {
    name: 'example-pkg',
    version: '1.0.0',
  },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-hint-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const raw =
    typeof manifest === 'string'
      ? manifest
      : `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(path.join(dir, 'package.json'), raw, 'utf8')
  return dir
}

test('entrypoint guard registers main with runMain and SCRIPT_META', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]!
  assert.equal(typeof call.fn, 'function')
  assert.equal(call.meta?.json, 'result')
  assert.match(call.meta?.describe ?? '', /prerelease target/)
  assert.match(call.meta?.help ?? '', /--version X\.Y\.Z-prerelease/)
})

test('validateReleaseHint rejects malformed or non-prerelease hint targets', () => {
  for (const bad of [
    '',
    '1.2.3',
    '1.2.3-rc.1',
    '01.2.3-prerelease',
    '1.02.3-prerelease',
    '1.2.03-prerelease',
    '9007199254740992.0.0-prerelease',
  ]) {
    assert.throws(
      () => validateReleaseHint(bad, '1.0.0'),
      /Invalid release hint\. Where: --version\. Wanted X\.Y\.Z-prerelease\./,
    )
  }
})

test('validateReleaseHint rejects invalid current manifest versions', () => {
  for (const current of [
    '',
    'not-semver',
    '1.0.0-01',
    '1.0.0-9007199254740992',
    '9007199254740992.0.0',
  ]) {
    assert.throws(
      () => validateReleaseHint('1.0.0-prerelease', current),
      /Publish hint does not advance the version\./,
    )
  }
})

test('validateReleaseHint accepts matching and advancing manifest versions', () => {
  assert.equal(
    validateReleaseHint('1.2.0-prerelease', '1.2.0-prerelease'),
    '1.2.0-prerelease',
  )
  assert.equal(
    validateReleaseHint('1.2.0-prerelease', '1.2.0'),
    '1.2.0-prerelease',
  )
  assert.equal(
    validateReleaseHint('2.0.0-prerelease', '1.9.9'),
    '2.0.0-prerelease',
  )
  assert.equal(
    validateReleaseHint('1.3.0-prerelease', '1.2.9'),
    '1.3.0-prerelease',
  )
  assert.equal(
    validateReleaseHint('1.2.4-prerelease', '1.2.3'),
    '1.2.4-prerelease',
  )
  assert.equal(
    validateReleaseHint('1.2.0-prerelease', '1.2.0-0'),
    '1.2.0-prerelease',
  )
  assert.equal(
    validateReleaseHint('1.2.0-prerelease', '1.2.0-alpha.1'),
    '1.2.0-prerelease',
  )
  assert.throws(
    () => validateReleaseHint('1.2.0-prerelease', '1.2.0-prerelease+build.1'),
    /Publish hint does not advance the version\./,
  )

  assert.throws(
    () => validateReleaseHint('1.2.0-prerelease', '1.2.0-rc.1'),
    /Publish hint does not advance the version\./,
  )
  assert.throws(
    () => validateReleaseHint('1.2.0-prerelease', '1.2.0-prerelease.1'),
    /Publish hint does not advance the version\./,
  )
  assert.throws(
    () => validateReleaseHint('1.2.0-prerelease', '2.0.0'),
    /Publish hint does not advance the version\./,
  )
})

test('validateReleaseHint validates first release candidates against published registry state', () => {
  // Never published (404 -> latest undefined, empty history): allowed.
  assert.equal(
    validateReleaseHint('1.5.0-prerelease', '2.0.0', {
      published: { latest: undefined, timeMap: {}, versions: [] },
    }),
    '1.5.0-prerelease',
  )

  // Published latest below stableTarget and history has no newer or colliding versions: allowed.
  assert.equal(
    validateReleaseHint('1.5.0-prerelease', '2.0.0', {
      published: {
        latest: '1.4.0',
        timeMap: {
          created: '2025-01-01T00:00:00Z',
          modified: '2025-01-02T00:00:00Z',
          '1.4.0': '2025-01-02T00:00:00Z',
          '1.5.0-2': '2025-01-03T00:00:00Z',
          '1.5.0-10': '2025-01-04T00:00:00Z',
          '1.5.0-alpha': '2025-01-05T00:00:00Z',
          '1.5.0-alpha.1': '2025-01-06T00:00:00Z',
        },
        versions: ['1.4.0', '1.5.0-2', '1.5.0-10', '1.5.0-alpha.1'],
      },
    }),
    '1.5.0-prerelease',
  )

  // Invalid latest dist-tag is rejected.
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: { latest: 'not-semver', timeMap: {}, versions: [] },
      }),
    /Publish hint does not advance the version\./,
  )

  // Missing latest with non-empty history is rejected.
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: {
          latest: undefined,
          timeMap: { '1.0.0': '2025-01-01T00:00:00Z' },
          versions: [],
        },
      }),
    /Publish hint does not advance the version\./,
  )
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: { latest: undefined, timeMap: {}, versions: ['1.0.0'] },
      }),
    /Publish hint does not advance the version\./,
  )

  // Published latest >= stableTarget is rejected.
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: { latest: '1.5.0', timeMap: {}, versions: ['1.5.0'] },
      }),
    /Publish hint does not advance the version\./,
  )
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: { latest: '1.6.0', timeMap: {}, versions: ['1.6.0'] },
      }),
    /Publish hint does not advance the version\./,
  )

  // Newer version in timeMap or versions than stableTarget is rejected.
  assert.throws(
    () =>
      validateReleaseHint('1.5.0-prerelease', '2.0.0', {
        published: {
          latest: '1.4.0',
          timeMap: { '1.5.1': '2025-01-03T00:00:00Z' },
          versions: ['1.4.0'],
        },
      }),
    /Publish hint does not advance the version\./,
  )

  // Same stableTarget or prerelease hint already in timeMap/versions is rejected.
  for (const state of [
    {
      latest: '1.4.0',
      timeMap: { '1.5.0': '2025-01-03T00:00:00Z' },
      versions: ['1.4.0'],
    },
    {
      latest: '1.4.0',
      timeMap: {},
      versions: ['1.4.0', '1.5.0'],
    },
    {
      latest: '1.4.0',
      timeMap: { '1.5.0-prerelease': '2025-01-03T00:00:00Z' },
      versions: ['1.4.0'],
    },
    {
      latest: '1.4.0',
      timeMap: {},
      versions: ['1.4.0', '1.5.0-prerelease'],
    },
  ]) {
    assert.throws(
      () =>
        validateReleaseHint('1.5.0-prerelease', '2.0.0', { published: state }),
      /Publish hint does not advance the version\./,
    )
  }

  // Prerelease comparison branches inside published history checks.
  assert.equal(
    validateReleaseHint('1.5.0-prerelease', '2.0.0', {
      published: {
        latest: '1.5.0-alpha.1',
        timeMap: {
          '1.5.0-alpha.1': '2025-01-01T00:00:00Z',
          '1.5.0-2': '2025-01-02T00:00:00Z',
        },
        versions: ['1.5.0-alpha.1'],
      },
    }),
    '1.5.0-prerelease',
  )
})

test('writeReleaseHint refuses multi-package and redirected layouts', async t => {
  resetMocks()

  const multiRoot = makeTempRepo(t, { name: 'root', private: true })
  writeFileSync(
    path.join(multiRoot, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
    'utf8',
  )
  mkdirSync(path.join(multiRoot, 'packages', 'pkg-a'), { recursive: true })
  writeFileSync(
    path.join(multiRoot, 'packages', 'pkg-a', 'package.json'),
    JSON.stringify({ name: 'pkg-a', version: '1.0.0' }),
    'utf8',
  )
  await assert.rejects(
    () =>
      writeReleaseHint({
        rootPath: multiRoot,
        version: '1.1.0-prerelease',
      }),
    /Unsupported release hint layout\./,
  )

  const redirectedRoot = makeTempRepo(t, {
    name: 'root',
    private: true,
    publishConfig: { directory: 'dist' },
  })
  mkdirSync(path.join(redirectedRoot, 'dist'), { recursive: true })
  writeFileSync(
    path.join(redirectedRoot, 'dist', 'package.json'),
    JSON.stringify({ name: 'pkg-dist', version: '1.0.0' }),
    'utf8',
  )
  await assert.rejects(
    () =>
      writeReleaseHint({
        rootPath: redirectedRoot,
        version: '1.1.0-prerelease',
      }),
    /Unsupported release hint layout\./,
  )
})

test('writeReleaseHint returns unchanged result when repeating the same hint', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '1.2.0-prerelease',
  })
  const before = readFileSync(path.join(root, 'package.json'), 'utf8')

  const res = await writeReleaseHint({
    rootPath: root,
    version: '1.2.0-prerelease',
  })

  assert.deepEqual(res, {
    changed: false,
    dryRun: false,
    manifests: [],
    previousVersion: '1.2.0-prerelease',
    version: '1.2.0-prerelease',
  })
  assert.equal(mockState.fetchRegistryCalls.length, 0)
  assert.equal(readFileSync(path.join(root, 'package.json'), 'utf8'), before)
})

test('writeReleaseHint supports dryRun without mutating package.json', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '1.0.0',
  })
  const before = readFileSync(path.join(root, 'package.json'), 'utf8')

  const res = await writeReleaseHint({
    dryRun: true,
    rootPath: root,
    version: '1.1.0-prerelease',
  })

  assert.deepEqual(res, {
    changed: true,
    dryRun: true,
    manifests: ['package.json'],
    previousVersion: '1.0.0',
    version: '1.1.0-prerelease',
  })
  assert.equal(readFileSync(path.join(root, 'package.json'), 'utf8'), before)
})

test('writeReleaseHint writes updated version and preserves other fields', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '1.0.0',
    description: 'keep me',
    scripts: { test: 'node --test' },
  })

  const res = await writeReleaseHint({
    rootPath: root,
    version: '1.1.0-prerelease',
  })

  assert.deepEqual(res, {
    changed: true,
    dryRun: false,
    manifests: ['package.json'],
    previousVersion: '1.0.0',
    version: '1.1.0-prerelease',
  })
  const updated = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(updated.version, '1.1.0-prerelease')
  assert.equal(updated.description, 'keep me')
  assert.deepEqual(updated.scripts, { test: 'node --test' })
})

test('writeReleaseHint consults registry for first release candidate below current version', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '2.0.0',
  })

  // Unreachable registry blocks backward hint.
  mockState.fetchRegistryReleaseStateChecked = async () => ({
    reachable: false,
  })
  await assert.rejects(
    () =>
      writeReleaseHint({
        rootPath: root,
        version: '1.5.0-prerelease',
      }),
    /Publish hint does not advance the version\./,
  )
  assert.deepEqual(mockState.fetchRegistryCalls, ['example-pkg'])

  // Reachable registry with latest < stableTarget allows writing the hint.
  mockState.fetchRegistryCalls.length = 0
  mockState.fetchRegistryReleaseStateChecked = async () => ({
    reachable: true,
    state: {
      latest: '1.4.0',
      timeMap: { '1.4.0': '2025-01-01T00:00:00Z' },
      versions: ['1.4.0'],
    },
  })

  const res = await writeReleaseHint({
    rootPath: root,
    version: '1.5.0-prerelease',
  })
  assert.deepEqual(mockState.fetchRegistryCalls, ['example-pkg'])
  assert.equal(res.changed, true)
  assert.equal(res.version, '1.5.0-prerelease')
  const updated = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(updated.version, '1.5.0-prerelease')
})

test('writeReleaseHint safely updates root version even when nested version field appears earlier and still guards unsafe previews', async t => {
  resetMocks()
  mockState.replaceVersionOverride = undefined
  const raw =
    JSON.stringify(
      {
        name: 'example-pkg',
        scripts: { version: 'echo nested' },
        version: '1.0.0',
      },
      null,
      2,
    ) + '\n'
  const root = makeTempRepo(t, raw)

  const res = await writeReleaseHint({
    rootPath: root,
    version: '1.1.0-prerelease',
  })
  assert.equal(res.changed, true)
  assert.equal(res.version, '1.1.0-prerelease')
  const updated = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as { scripts: { version: string }; version: string }
  assert.equal(updated.version, '1.1.0-prerelease')
  assert.equal(updated.scripts.version, 'echo nested')

  // Guard still triggers if preview fails to advance the root version.
  const guardedRoot = makeTempRepo(t, raw)
  mockState.replaceVersionOverride = original => original
  t.after(() => {
    mockState.replaceVersionOverride = undefined
  })
  await assert.rejects(
    () =>
      writeReleaseHint({
        rootPath: guardedRoot,
        version: '1.1.0-prerelease',
      }),
    /Cannot update the root version safely\./,
  )
  assert.equal(
    readFileSync(path.join(guardedRoot, 'package.json'), 'utf8'),
    raw,
  )
})

test('writeReleaseHint fails verification when written manifest does not match requested version', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '1.0.0',
  })
  mockState.writeBumpedManifestsOverride = async () => ({
    kind: 'written',
    manifests: ['package.json'],
  })

  await assert.rejects(
    () =>
      writeReleaseHint({
        rootPath: root,
        version: '1.1.0-prerelease',
      }),
    /Publish hint verification failed\./,
  )
})

test('main parses args, respects --dry-run, writes live hint, and rejects missing --version', async t => {
  resetMocks()
  const root = makeTempRepo(t, {
    name: 'example-pkg',
    version: '1.0.0',
  })
  mockState.setRepoRoot?.(root)

  // Invoke via captured runMain arrow to cover entrypoint wrapper too.
  mockState.scriptArgs = ['--version', '1.2.0-prerelease', '--dry-run']
  const previewResult = (await mockState.runMainCalls[0]!.fn()) as {
    exitCode: number
    data: { changed: boolean; dryRun: boolean; version: string }
  }
  assert.equal(previewResult.exitCode, 0)
  assert.equal(previewResult.data.dryRun, true)
  assert.equal(previewResult.data.version, '1.2.0-prerelease')
  assert.deepEqual(mockState.loggerInfos, [
    'Preview: 1.0.0 -> 1.2.0-prerelease',
  ])

  mockState.loggerInfos.length = 0
  mockState.scriptArgs = ['--version', '1.2.0-prerelease']
  const liveResult = await main()
  assert.equal(liveResult.exitCode, 0)
  assert.deepEqual(mockState.loggerInfos, [
    'Publish hint: 1.0.0 -> 1.2.0-prerelease',
  ])
  const written = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(written.version, '1.2.0-prerelease')

  mockState.scriptArgs = []
  await assert.rejects(() => main(), /Invalid release hint\./)
})
