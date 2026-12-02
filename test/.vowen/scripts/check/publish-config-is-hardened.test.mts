import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface PublishConfigMockState {
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: (dir: string) => void
  substepMessages: string[]
}

const MOCK_KEY = Symbol.for('vowen.publish-config-is-hardened.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/publish-config-is-hardened.mts'),
).href
const SHARED_UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-publish-config-init-'),
)
const mockState: PublishConfigMockState = {
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  substepMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-config-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.publish-config-is-hardened.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
            state.repoRoot = dir
          }
        `,
      }
    }
    if (url === 'mock:publish-config-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SHARED_UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.publish-config-is-hardened.test.mocks')]
          export function getDefaultLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              step: msg => state.logMessages.push(msg),
              substep: msg => state.substepMessages.push(msg),
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:publish-config-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:publish-config-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.publish-config-is-hardened.test.mocks')]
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
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:publish-config-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:publish-config-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:publish-config-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:publish-config-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ENTRY_POINT_OVERRIDE_FIELDS,
  KNOWN_PUBLISH_CONFIG_FIELDS,
  NPM_REGISTRY,
  PUBLISH_TIME_OVERRIDE_FIELDS,
  checkPublishConfig,
  collectFindings,
  findPublishFieldShapeGaps,
  findPublishFloorGaps,
  findTypesOverrideGap,
  formatValue,
  isLegalPublishDirectory,
  overridesEntryPoints,
  readPublishablePackageJson,
  runCheck,
  unknownPublishConfigKeys,
} =
  await import('../../../../.vowen/scripts/check/publish-config-is-hardened.mts')

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.substepMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  process.argv = [...savedArgv]
  process.exitCode = savedExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('publish-config-is-hardened', () => {
  it('exports expected registry, field lists, and known-key sets', () => {
    assert.equal(typeof NPM_REGISTRY, 'string')
    assert.ok(PUBLISH_TIME_OVERRIDE_FIELDS.includes('exports'))
    assert.ok(ENTRY_POINT_OVERRIDE_FIELDS.includes('main'))
    assert.ok(KNOWN_PUBLISH_CONFIG_FIELDS.has('access'))
    assert.ok(KNOWN_PUBLISH_CONFIG_FIELDS.has('provenance'))
    assert.ok(KNOWN_PUBLISH_CONFIG_FIELDS.has('engines'))
  })

  it('formatValue renders undefined as unset and values via JSON.stringify', () => {
    assert.equal(formatValue(undefined), 'unset')
    assert.equal(formatValue('public'), '"public"')
    assert.equal(formatValue(true), 'true')
    assert.equal(formatValue(['a']), '["a"]')
  })

  it('overridesEntryPoints checks publish-time entry overrides', () => {
    assert.equal(overridesEntryPoints({ access: 'public' }), false)
    assert.equal(overridesEntryPoints({ main: undefined }), false)
    assert.equal(overridesEntryPoints({ exports: './dist/index.js' }), true)
    assert.equal(overridesEntryPoints({ bin: './dist/cli.js' }), true)
  })

  it('isLegalPublishDirectory rejects empty, absolute, drive-letter, and parent-escape paths', () => {
    assert.equal(isLegalPublishDirectory(''), false)
    assert.equal(isLegalPublishDirectory('/dist'), false)
    assert.equal(isLegalPublishDirectory('\\dist'), false)
    assert.equal(isLegalPublishDirectory('C:\\dist'), false)
    assert.equal(isLegalPublishDirectory('c:/dist'), false)
    assert.equal(isLegalPublishDirectory('../dist'), false)
    assert.equal(isLegalPublishDirectory('dist/../../other'), false)
    assert.equal(isLegalPublishDirectory('dist'), true)
    assert.equal(isLegalPublishDirectory('dist/pkg'), true)
    assert.equal(isLegalPublishDirectory('./dist'), true)
  })

  it('unknownPublishConfigKeys returns sorted undocumented keys', () => {
    assert.deepEqual(
      unknownPublishConfigKeys({
        access: 'public',
        provenance: true,
        tag: 'latest',
      }),
      [],
    )
    assert.deepEqual(
      unknownPublishConfigKeys({
        access: 'public',
        zeta: 1,
        executibleFiles: ['bin/a.js'],
      }),
      ['executibleFiles', 'zeta'],
    )
  })

  it('findPublishFloorGaps validates access, provenance, and registry', () => {
    const absent = findPublishFloorGaps({
      name: '@scope/pkg',
      publishConfig: undefined,
      relPath: 'packages/pkg/package.json',
    })
    assert.deepEqual(
      absent.map(f => f.field),
      ['access', 'provenance'],
    )
    assert.match(absent[0]!.message, /unset/)

    const wrong = findPublishFloorGaps({
      name: '@scope/pkg',
      publishConfig: {
        access: 'restricted',
        provenance: false,
        registry: 'https://custom.registry.example/',
      },
      relPath: 'packages/pkg/package.json',
    })
    assert.deepEqual(
      wrong.map(f => f.field),
      ['access', 'provenance', 'registry'],
    )

    const valid = findPublishFloorGaps({
      name: '@scope/pkg',
      publishConfig: {
        access: 'public',
        provenance: true,
        registry: 'https://registry.npmjs.org/',
      },
      relPath: 'packages/pkg/package.json',
    })
    assert.deepEqual(valid, [])
  })

  it('findTypesOverrideGap requires publishConfig types/typings when overriding entry points', () => {
    assert.deepEqual(
      findTypesOverrideGap({
        name: 'pkg',
        pkg: { types: './src/index.ts' },
        publishConfig: { access: 'public' },
        relPath: 'package.json',
      }),
      [],
    )
    assert.deepEqual(
      findTypesOverrideGap({
        name: 'pkg',
        pkg: {},
        publishConfig: { main: './dist/index.js' },
        relPath: 'package.json',
      }),
      [],
    )
    assert.deepEqual(
      findTypesOverrideGap({
        name: 'pkg',
        pkg: { types: './src/index.ts' },
        publishConfig: { main: './dist/index.js', types: './dist/index.d.ts' },
        relPath: 'package.json',
      }),
      [],
    )
    assert.deepEqual(
      findTypesOverrideGap({
        name: 'pkg',
        pkg: { types: './src/index.ts' },
        publishConfig: {
          main: './dist/index.js',
          typings: './dist/index.d.ts',
        },
        relPath: 'package.json',
      }),
      [],
    )

    const gapFromTypings = findTypesOverrideGap({
      name: 'pkg',
      pkg: { typings: './src/index.d.ts' },
      publishConfig: { exports: './dist/index.js' },
      relPath: 'package.json',
    })
    assert.equal(gapFromTypings.length, 1)
    assert.equal(gapFromTypings[0]!.field, 'types')
    assert.match(gapFromTypings[0]!.message, /\.\/src\/index\.d\.ts/)
  })

  it('findPublishFieldShapeGaps checks executableFiles, directory, linkDirectory, and unknown keys', () => {
    assert.deepEqual(
      findPublishFieldShapeGaps({
        name: 'pkg',
        publishConfig: {
          directory: 'dist',
          executableFiles: ['bin/cli.js'],
          linkDirectory: true,
        },
        relPath: 'package.json',
      }),
      [],
    )

    assert.deepEqual(
      findPublishFieldShapeGaps({
        name: 'pkg',
        publishConfig: {
          linkDirectory: false,
        },
        relPath: 'package.json',
      }),
      [],
    )

    const invalid = findPublishFieldShapeGaps({
      name: 'pkg',
      publishConfig: {
        directory: 42,
        executableFiles: [''],
        linkDirectory: 'yes',
        typoField: true,
      },
      relPath: 'package.json',
    })
    assert.deepEqual(
      invalid.map(f => f.field),
      ['executableFiles', 'directory', 'linkDirectory', 'unknown-key'],
    )

    const nonArrayExecutable = findPublishFieldShapeGaps({
      name: 'pkg',
      publishConfig: {
        directory: '../escape',
        executableFiles: 'bin/cli.js',
        linkDirectory: true,
      },
      relPath: 'package.json',
    })
    assert.deepEqual(
      nonArrayExecutable.map(f => f.field),
      ['executableFiles', 'directory'],
    )

    const linkWithoutDir = findPublishFieldShapeGaps({
      name: 'pkg',
      publishConfig: {
        linkDirectory: true,
      },
      relPath: 'package.json',
    })
    assert.equal(linkWithoutDir.length, 1)
    assert.equal(linkWithoutDir[0]!.field, 'linkDirectory')
    assert.match(linkWithoutDir[0]!.message, /no publishConfig\.directory/)
  })

  it('checkPublishConfig skips private packages, handles missing publishConfig, and combines findings', () => {
    assert.deepEqual(checkPublishConfig({ private: true }, 'package.json'), [])

    const unnamedMissingPc = checkPublishConfig({}, 'package.json')
    assert.equal(unnamedMissingPc.length, 2)
    assert.equal(unnamedMissingPc[0]!.pkgName, '(unnamed)')

    const combined = checkPublishConfig(
      {
        name: 'demo',
        publishConfig: {
          access: 'restricted',
          main: './dist/index.js',
          provenance: true,
          unknownKey: 1,
        },
        types: './src/index.ts',
      },
      'packages/demo/package.json',
    )
    assert.deepEqual(
      combined.map(f => f.field),
      ['access', 'types', 'unknown-key'],
    )

    assert.deepEqual(
      checkPublishConfig(
        {
          name: 'hardened',
          publishConfig: {
            access: 'public',
            provenance: true,
          },
        },
        'packages/hardened/package.json',
      ),
      [],
    )
  })

  it('readPublishablePackageJson handles missing, invalid JSON, and valid manifests', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-read-pkg-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readPublishablePackageJson(dir), undefined)

    writeFileSync(path.join(dir, 'package.json'), '{not json', 'utf8')
    assert.equal(readPublishablePackageJson(dir), undefined)

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'demo',
        publishConfig: { access: 'public', provenance: true },
      }),
      'utf8',
    )
    assert.deepEqual(readPublishablePackageJson(dir), {
      name: 'demo',
      publishConfig: { access: 'public', provenance: true },
    })
  })

  it('collectFindings and runCheck discover workspace packages and report findings', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collect-pkg-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'root-pkg', private: true }),
      'utf8',
    )
    mkdirSync(path.join(dir, 'packages', 'good'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages', 'good', 'package.json'),
      JSON.stringify({
        name: 'good',
        publishConfig: { access: 'public', provenance: true },
      }),
      'utf8',
    )
    mkdirSync(path.join(dir, 'packages', 'malformed'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages', 'malformed', 'package.json'),
      '{not json',
      'utf8',
    )

    assert.deepEqual(collectFindings(dir), [])
    assert.equal(runCheck(dir), 0)
    assert.equal(mockState.failMessages.length, 0)

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'root-pkg' }),
      'utf8',
    )
    mkdirSync(path.join(dir, 'packages', 'bad'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages', 'bad', 'package.json'),
      JSON.stringify({ name: 'bad', publishConfig: { access: 'public' } }),
      'utf8',
    )

    const findings = collectFindings(dir)
    assert.equal(findings.length, 3)
    assert.equal(findings[0]!.relPath, './package.json')
    assert.equal(findings[2]!.relPath, 'packages/bad/package.json')

    assert.equal(runCheck(dir), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /3 publishConfig issue\(s\)/)
    assert.equal(mockState.substepMessages.length, 3)
  })

  it('executes main via runMain in both human and --json modes', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'native')
    assert.match(entry.meta.help, /--json/)

    const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-main-clean-'))
    t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(cleanDir, 'package.json'),
      JSON.stringify({ name: 'root-clean', private: true }),
      'utf8',
    )

    mockState.setRepoRoot?.(cleanDir)
    process.argv = ['node', 'publish-config-is-hardened.mts']
    entry.fn()
    assert.equal(process.exitCode, 0)

    process.argv = ['node', 'publish-config-is-hardened.mts', '--json']
    entry.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(JSON.parse(mockState.logMessages[0]!), {
      findings: [],
      ok: true,
    })

    const dirtyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-main-dirty-'))
    t.after(() => rmSync(dirtyDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(dirtyDir, 'package.json'),
      JSON.stringify({ name: 'root-dirty' }),
      'utf8',
    )

    mockState.logMessages.length = 0
    mockState.setRepoRoot?.(dirtyDir)
    process.argv = ['node', 'publish-config-is-hardened.mts', '--json']
    entry.fn()
    assert.equal(process.exitCode, 1)
    const parsed = JSON.parse(mockState.logMessages[0]!) as {
      findings: unknown[]
      ok: boolean
    }
    assert.equal(parsed.ok, false)
    assert.equal(parsed.findings.length, 2)
  })
})
