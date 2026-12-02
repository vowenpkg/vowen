import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parse as yamlParse } from 'yaml'

import { compare as realCompare } from '../../../../.vowen/scripts/check/_shared/utils.mts'
import { hasVersioningGroups } from '../../../../.vowen/scripts/lib/workspace-yaml.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  compareOverride: ((left: string, right: string) => number | undefined) | null
  debugCalls: Array<{ ns: string; args: unknown[] }>
  gitSync: (
    args: readonly string[],
    opts?: unknown,
  ) => { status: number | null; stdout: string | null | undefined }
  isMain: boolean
  logs: {
    error: string[]
    fail: string[]
    log: string[]
    substep: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnSyncCalls: Array<{
    cmd: string
    args: readonly string[]
    opts: unknown
  }>
  spawnSyncResult: { status: number | null }
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-ready-test-'),
)

const MOCK_KEY = Symbol.for('vowen.test.publishedPackagesAreReleaseReady')
const REAL_COMPARE_KEY = Symbol.for(
  'vowen.test.publishedPackagesAreReleaseReady.realCompare',
)

const state: MockState = {
  compareOverride: null,
  debugCalls: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  isMain: true,
  logs: { error: [], fail: [], log: [], substep: [] },
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnSyncCalls: [],
  spawnSyncResult: { status: 0 },
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[REAL_COMPARE_KEY] = realCompare

// The source module references these identifiers without explicit imports.
// Bind them on globalThis for the duration of this isolated test suite and
// restore any prior descriptors on teardown.
const GLOBAL_BINDINGS: Record<string, unknown> = {
  debugNs: (ns: string, ...args: unknown[]) => {
    state.debugCalls.push({ ns, args })
  },
  existsSync,
  gitSync: (args: readonly string[], opts?: unknown) =>
    state.gitSync(args, opts),
  hasVersioningGroups,
  parse: yamlParse,
  path,
  readFileSync,
  spawnSync: (cmd: string, args: readonly string[], opts: unknown) => {
    state.spawnSyncCalls.push({ cmd, args, opts })
    return state.spawnSyncResult
  },
  writeFileSync,
}

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>()
for (const [key, value] of Object.entries(GLOBAL_BINDINGS)) {
  savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  })
}

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/published-packages-are-release-ready.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?release-ready-mock=1'
const MOCKED_URLS = new Set([
  SCRIPT_OUTPUT_URL,
  UTILS_URL,
  PATHS_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady')]
          const logger = {
            log: msg => s.logs.log.push(String(msg)),
            fail: msg => s.logs.fail.push(String(msg)),
            error: msg => s.logs.error.push(String(msg)),
            substep: msg => s.logs.substep.push(String(msg)),
            info: () => {},
            warn: () => {},
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${UTILS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady')]
          const realCompare = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady.realCompare')]
          export function isWin32() { return false }
          export function compare(left, right) {
            return s.compareOverride ? s.compareOverride(left, right) : realCompare(left, right)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesAreReleaseReady')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/published-packages-are-release-ready.mts')

function resetTempRepo(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
}

function writeJson(relPath: string, data: unknown): void {
  const abs = path.join(tempRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, `${JSON.stringify(data, undefined, 2)}\n`)
}

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(path.join(tempRoot, relPath), 'utf8'),
  ) as Record<string, unknown>
}

function withArgv(args: string[], fn: () => number): number {
  const prev = process.argv
  process.argv = ['node', 'script.mts', ...args]
  try {
    return fn()
  } finally {
    process.argv = prev
  }
}

after(() => {
  hooks.deregister()
  for (const [key, desc] of savedDescriptors) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc)
    } else {
      delete globals[key]
    }
  }
  delete globals[MOCK_KEY]
  delete globals[REAL_COMPARE_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('published-packages-are-release-ready', () => {
  beforeEach(() => {
    resetTempRepo()
    state.compareOverride = null
    state.debugCalls.length = 0
    state.gitSync = () => ({ status: 0, stdout: '' })
    state.logs.error.length = 0
    state.logs.fail.length = 0
    state.logs.log.length = 0
    state.logs.substep.length = 0
    state.spawnSyncCalls.length = 0
    state.spawnSyncResult = { status: 0 }
  })

  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.equal(
      withArgv(['--quiet'], () => state.runMainCalls[0]!.fn() as number),
      0,
    )
  })

  it('readDeclaredPublishes reads string entries and handles absent or invalid configs', () => {
    assert.deepEqual(mod.readDeclaredPublishes(tempRoot), [])

    writeJson('.config/repo/vowen.json', { release: {} })
    assert.deepEqual(mod.readDeclaredPublishes(tempRoot), [])

    writeJson('.config/repo/vowen.json', {
      release: { publishedPackages: ['pkg-a', 42, 'pkg-b'] },
    })
    assert.deepEqual(mod.readDeclaredPublishes(tempRoot), ['pkg-a', 'pkg-b'])
  })

  it('readTrackedManifests parses tracked manifests and skips failures or nameless entries', () => {
    state.gitSync = () => ({ status: 1, stdout: '' })
    assert.equal(mod.readTrackedManifests(tempRoot).size, 0)

    writeJson('packages/a/package.json', { name: 'pkg-a', private: true })
    writeJson('packages/b/package.json', {
      name: 'pkg-b',
      private: false,
      version: '1.2.3',
    })
    writeJson('packages/noname/package.json', { version: '1.0.0' })
    const badAbs = path.join(tempRoot, 'packages/bad/package.json')
    mkdirSync(path.dirname(badAbs), { recursive: true })
    writeFileSync(badAbs, '{bad-json')

    state.gitSync = () => ({
      status: 0,
      stdout:
        'packages/a/package.json\r\npackages/b/package.json\npackages/noname/package.json\npackages/bad/package.json\n',
    })

    const manifests = mod.readTrackedManifests(tempRoot)
    assert.equal(manifests.size, 2)
    assert.deepEqual(manifests.get('pkg-a'), {
      manifestPath: 'packages/a/package.json',
      name: 'pkg-a',
      private: true,
      version: '0.0.0',
    })
    assert.deepEqual(manifests.get('pkg-b'), {
      manifestPath: 'packages/b/package.json',
      name: 'pkg-b',
      private: false,
      version: '1.2.3',
    })

    state.gitSync = () => ({ status: 0, stdout: undefined })
    assert.equal(mod.readTrackedManifests(tempRoot).size, 0)
  })

  it('highestVersion selects max semver and ignores unparseable or throwing versions', () => {
    assert.equal(mod.highestVersion([]), '0.0.0')
    assert.equal(mod.highestVersion(['0.1.0', '0.2.0', '0.1.5']), '0.2.0')
    assert.equal(mod.highestVersion(['1.0.0', 'not-semver', '2.0.0']), '2.0.0')

    state.compareOverride = () => {
      throw new Error('boom')
    }
    assert.equal(mod.highestVersion(['1.0.0', '2.0.0']), '1.0.0')
  })

  it('collectFindings groups declared, missing, private, and sorted versions', () => {
    const byName = new Map([
      [
        'pkg-a',
        {
          manifestPath: 'a/package.json',
          name: 'pkg-a',
          private: true,
          version: '0.2.0',
        },
      ],
      [
        'pkg-b',
        {
          manifestPath: 'b/package.json',
          name: 'pkg-b',
          private: false,
          version: '0.1.0',
        },
      ],
    ])
    const findings = mod.collectFindings(
      ['pkg-a', 'pkg-b', 'pkg-missing'],
      byName,
    )
    assert.deepEqual(findings.missing, ['pkg-missing'])
    assert.equal(findings.privateOnes.length, 1)
    assert.deepEqual(findings.versions, ['0.1.0', '0.2.0'])
  })

  it('applyFix drops private and updates version only when changed', () => {
    const rel = 'packages/a/package.json'
    writeJson(rel, { name: 'pkg-a', private: true, version: '0.1.0' })
    const entry = {
      manifestPath: rel,
      name: 'pkg-a',
      private: true,
      version: '0.1.0',
    }
    assert.equal(mod.applyFix(tempRoot, entry, '0.2.0'), true)
    assert.deepEqual(readJson(rel), { name: 'pkg-a', version: '0.2.0' })
    assert.equal(mod.applyFix(tempRoot, entry, '0.2.0'), false)
  })

  it('syncWorkspacePins re-pins exact workspace pins and preserves range/non-declared deps', () => {
    assert.equal(
      mod.syncWorkspacePins(
        tempRoot,
        'missing/package.json',
        new Set(['pkg-a']),
        '1.0.0',
      ),
      0,
    )

    const rel = 'packages/loader/package.json'
    writeJson(rel, {
      name: 'loader',
      dependencies: null,
      optionalDependencies: {
        'pkg-a': 'workspace:0.1.0',
        'pkg-b': 'workspace:1.0.0',
        'pkg-c': 'workspace:^',
        unrelated: 'workspace:0.1.0',
        num: 123,
      },
    })

    assert.equal(
      mod.syncWorkspacePins(
        tempRoot,
        rel,
        new Set(['pkg-a', 'pkg-b', 'pkg-c']),
        '1.0.0',
      ),
      1,
    )
    assert.deepEqual(readJson(rel)['optionalDependencies'], {
      'pkg-a': 'workspace:1.0.0',
      'pkg-b': 'workspace:1.0.0',
      'pkg-c': 'workspace:^',
      unrelated: 'workspace:0.1.0',
      num: 123,
    })

    assert.equal(
      mod.syncWorkspacePins(
        tempRoot,
        rel,
        new Set(['pkg-a', 'pkg-b', 'pkg-c']),
        '1.0.0',
      ),
      0,
    )
  })

  it('repairDeclaredPublishSet and reportPublishSetFindings log expected messages', () => {
    const relA = 'packages/a/package.json'
    const relLoader = 'packages/loader/package.json'
    writeJson(relA, { name: 'pkg-a', private: true, version: '0.1.0' })
    writeJson(relLoader, {
      name: 'loader',
      version: '0.2.0',
      optionalDependencies: { 'pkg-a': 'workspace:0.1.0' },
    })
    const entryA = {
      manifestPath: relA,
      name: 'pkg-a',
      private: true,
      version: '0.1.0',
    }
    const entryLoader = {
      manifestPath: relLoader,
      name: 'loader',
      private: false,
      version: '0.2.0',
    }
    const byName = new Map([
      ['pkg-a', entryA],
      ['loader', entryLoader],
    ])
    mod.repairDeclaredPublishSet(
      [entryA, entryLoader],
      ['pkg-a', 'loader'],
      byName,
      '0.2.0',
    )
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /repaired 1 manifest\(s\).*re-pinned 1 exact workspace dependency/,
    )

    state.debugCalls.length = 0
    mod.repairDeclaredPublishSet(
      [entryA, entryLoader],
      ['pkg-a', 'loader'],
      byName,
      '0.2.0',
    )
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /repaired 0 manifest\(s\)/,
    )
    assert.doesNotMatch(String(state.debugCalls[0]!.args[0]), /re-pinned/)

    mod.reportPublishSetFindings(
      {
        declared: [entryA],
        missing: ['pkg-missing'],
        privateOnes: [entryA],
        versions: ['0.1.0', '0.2.0'],
      },
      '0.2.0',
    )
    assert.equal(state.logs.fail.length, 1)
    assert.equal(state.logs.substep.length, 1)
    assert.match(state.logs.error.join('\n'), /missing/)

    state.logs.error.length = 0
    mod.reportPublishSetFindings(
      {
        declared: [],
        missing: [],
        privateOnes: [],
        versions: [],
      },
      '0.0.0',
    )
    assert.match(state.logs.error.join('\n'), /version\(s\) none/)
  })

  it('checkVersioningGroups checks pnpm-workspace.yaml and invokes pnpm change check', () => {
    assert.equal(mod.checkVersioningGroups(tempRoot), 0)

    writeFileSync(
      path.join(tempRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n',
    )
    assert.equal(mod.checkVersioningGroups(tempRoot), 0)
    assert.equal(state.spawnSyncCalls.length, 0)

    writeFileSync(
      path.join(tempRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\nversioning:\n  fixed:\n    - - pkg-a\n',
    )
    state.spawnSyncResult = { status: 2 }
    assert.equal(mod.checkVersioningGroups(tempRoot), 2)
    assert.equal(state.spawnSyncCalls[0]!.cmd, 'pnpm')

    state.spawnSyncResult = { status: null }
    assert.equal(mod.checkVersioningGroups(tempRoot), 1)
  })

  it('main handles empty declarations, clean sets, --fix, --quiet, and failures', () => {
    assert.equal(
      withArgv([], () => mod.main()),
      0,
    )
    assert.equal(state.logs.log.length, 1)

    state.logs.log.length = 0
    assert.equal(
      withArgv(['--quiet'], () => mod.main()),
      0,
    )
    assert.equal(state.logs.log.length, 0)

    writeJson('.config/repo/vowen.json', {
      release: { publishedPackages: ['pkg-a', 'pkg-b'] },
    })
    writeJson('packages/a/package.json', {
      name: 'pkg-a',
      private: true,
      version: '0.1.0',
    })
    writeJson('packages/b/package.json', {
      name: 'pkg-b',
      version: '0.2.0',
    })
    state.gitSync = () => ({
      status: 0,
      stdout: 'packages/a/package.json\npackages/b/package.json\n',
    })

    assert.equal(
      withArgv([], () => mod.main()),
      1,
    )
    assert.equal(state.logs.fail.length, 1)

    assert.equal(
      withArgv(['--fix'], () => mod.main()),
      0,
    )
    assert.equal(readJson('packages/a/package.json')['private'], undefined)
    assert.equal(readJson('packages/a/package.json')['version'], '0.2.0')

    state.debugCalls.length = 0
    assert.equal(
      withArgv([], () => mod.main()),
      0,
    )
    assert.equal(state.debugCalls.length, 1)

    state.debugCalls.length = 0
    assert.equal(
      withArgv(['--quiet'], () => mod.main()),
      0,
    )
    assert.equal(state.debugCalls.length, 0)
  })
})
