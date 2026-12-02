import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SettingsStub {
  alias?: unknown
  conditions?: unknown
  maxWorkers?: unknown
  pool?: unknown
}

interface VitestConfigMockState {
  bunTests: string[]
  conformanceGlobs: string[]
  cores: number
  discoverCalls: Array<{
    opts: { exclude: string[]; include: string[] }
    patterns: string[]
  }>
  existingPaths: string[]
  generatedExcludeCalls: Array<{
    exclude: string[]
    include: string[]
    repoRoot: string
  }>
  lanes: { mid?: string[]; slow?: string[] }
  loadavg: number[]
  nodeTestExclude: string[]
  nonIsolatedGlobs: string[]
  settings: SettingsStub
  sharedFiles: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.vitestConfigMocks')

const mockState: VitestConfigMockState = {
  bunTests: [],
  conformanceGlobs: [],
  cores: 8,
  discoverCalls: [],
  existingPaths: [],
  generatedExcludeCalls: [],
  lanes: {},
  loadavg: [0, 0, 0],
  nodeTestExclude: [],
  nonIsolatedGlobs: [],
  settings: {},
  sharedFiles: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../template/base/conditional/test/.config/repo/vitest.config.mts',
      import.meta.url,
    ),
  ),
).href

function installVitestConfigHooks(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === TARGET_URL) {
        if (specifier === 'node:fs') {
          return { shortCircuit: true, url: 'mock:vitest-cfg-fs' }
        }
        if (specifier === 'node:os') {
          return { shortCircuit: true, url: 'mock:vitest-cfg-os' }
        }
        if (specifier === 'vitest/config') {
          return { shortCircuit: true, url: 'mock:vitest-cfg-define' }
        }
        if (
          specifier ===
          '../../../../../../.vowen/scripts/constants/generated-globs.mts'
        ) {
          return { shortCircuit: true, url: 'mock:vitest-cfg-generated-globs' }
        }
        if (
          specifier ===
          '../../../../../../.vowen/scripts/test-runner/discovery.mts'
        ) {
          return { shortCircuit: true, url: 'mock:vitest-cfg-discovery' }
        }
        if (
          specifier ===
          '../../../../../../.config/vitest.coverage.vowen.config.mts'
        ) {
          return { shortCircuit: true, url: 'mock:vitest-cfg-coverage' }
        }
        if (specifier === './vitest.settings.mts') {
          return { shortCircuit: true, url: 'mock:vitest-cfg-settings' }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:vitest-cfg-fs') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]
            export function existsSync(p) { return state.existingPaths.includes(p) }
          `,
        }
      }
      if (url === 'mock:vitest-cfg-os') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]
            export default {
              availableParallelism() { return state.cores },
              loadavg() { return state.loadavg },
            }
          `,
        }
      }
      if (url === 'mock:vitest-cfg-define') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `export function defineConfig(cfg) { return cfg }`,
        }
      }
      if (url === 'mock:vitest-cfg-generated-globs') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `export const GENERATED_GLOBS = ['**/dist/**']`,
        }
      }
      if (url === 'mock:vitest-cfg-discovery') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]
            export function resolveGeneratedTestExcludes(opts) {
              state.generatedExcludeCalls.push(opts)
              return [...opts.exclude, '**/generated/**']
            }
          `,
        }
      }
      if (url === 'mock:vitest-cfg-coverage') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export function resolveCoverageConfig() {
              return { provider: 'v8', reporter: ['text'] }
            }
          `,
        }
      }
      if (url === 'mock:vitest-cfg-settings') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]
            export function discoverSharedTestFiles(patterns, opts) {
              state.discoverCalls.push({ patterns, opts })
              return state.sharedFiles
            }
            export function readBunTestFiles() { return state.bunTests }
            export function readConformanceExcludeGlobs() { return state.conformanceGlobs }
            export function readNonIsolatedGlobs() { return state.nonIsolatedGlobs }
            export function readVitestLanes() { return state.lanes }
            export function readVitestSettings() { return state.settings }
            export function repoNodeTestExcludeGlobs() { return state.nodeTestExclude }
            export function stringArray(value) {
              return Array.isArray(value) ? value.filter(v => typeof v === 'string') : []
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
}

installVitestConfigHooks()

function resetMockState(): void {
  mockState.bunTests = []
  mockState.conformanceGlobs = []
  mockState.cores = 8
  mockState.discoverCalls.length = 0
  mockState.existingPaths = []
  mockState.generatedExcludeCalls.length = 0
  mockState.lanes = {}
  mockState.loadavg = [0, 0, 0]
  mockState.nodeTestExclude = []
  mockState.nonIsolatedGlobs = []
  mockState.settings = {}
  mockState.sharedFiles = []
}

const ENV_KEYS = [
  'TZ',
  'CI',
  'COVERAGE',
  'VOWEN_LANE',
  'VOWEN_TEST_CONFORMANCE',
  'VOWEN_TEST_FUZZ',
] as const

const savedEnv = Object.fromEntries(
  ENV_KEYS.map(key => [key, process.env[key]]),
) as Record<(typeof ENV_KEYS)[number], string | undefined>

for (const key of ENV_KEYS) {
  delete process.env[key]
}

const baseMod = await import(TARGET_URL)
const baseLoadedTZ = process.env['TZ']

for (const key of ENV_KEYS) {
  const prevValue = savedEnv[key]
  if (prevValue === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = prevValue
  }
}

function runSubprocessVariant(
  t: test.TestContext,
  options: {
    argv?: string[]
    env: Record<string, string | undefined>
    state: Partial<VitestConfigMockState>
  },
): {
  config: Record<string, unknown>
  fallbackMaxWorkers: number
  generatedExcludeCalls: number
  testBudgetMs: number
  tz: string | undefined
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vitest-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const runnerPath = path.join(dir, 'run.mts')
  const fullState: VitestConfigMockState = {
    bunTests: [],
    conformanceGlobs: [],
    cores: 8,
    discoverCalls: [],
    existingPaths: [],
    generatedExcludeCalls: [],
    lanes: {},
    loadavg: [0, 0, 0],
    nodeTestExclude: [],
    nonIsolatedGlobs: [],
    settings: {},
    sharedFiles: [],
    ...options.state,
  }

  writeFileSync(
    runnerPath,
    `
import { registerHooks } from 'node:module'
import process from 'node:process'

const state = ${JSON.stringify(fullState)}
state.generatedExcludeCalls = []
state.discoverCalls = []
globalThis[Symbol.for('vowen.test.vitestConfigMocks')] = state

const TARGET_URL = ${JSON.stringify(TARGET_URL)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') return { shortCircuit: true, url: 'mock:vitest-cfg-fs' }
      if (specifier === 'node:os') return { shortCircuit: true, url: 'mock:vitest-cfg-os' }
      if (specifier === 'vitest/config') return { shortCircuit: true, url: 'mock:vitest-cfg-define' }
      if (specifier === '../../../../../../.vowen/scripts/constants/generated-globs.mts') {
        return { shortCircuit: true, url: 'mock:vitest-cfg-generated-globs' }
      }
      if (specifier === '../../../../../../.vowen/scripts/test-runner/discovery.mts') {
        return { shortCircuit: true, url: 'mock:vitest-cfg-discovery' }
      }
      if (specifier === '../../../../../../.config/vitest.coverage.vowen.config.mts') {
        return { shortCircuit: true, url: 'mock:vitest-cfg-coverage' }
      }
      if (specifier === './vitest.settings.mts') {
        return { shortCircuit: true, url: 'mock:vitest-cfg-settings' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-cfg-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: "const s = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]; export function existsSync(p) { return s.existingPaths.includes(p) }",
      }
    }
    if (url === 'mock:vitest-cfg-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: "const s = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]; export default { availableParallelism() { return s.cores }, loadavg() { return s.loadavg } }",
      }
    }
    if (url === 'mock:vitest-cfg-define') {
      return { format: 'module', shortCircuit: true, source: 'export function defineConfig(cfg) { return cfg }' }
    }
    if (url === 'mock:vitest-cfg-generated-globs') {
      return { format: 'module', shortCircuit: true, source: "export const GENERATED_GLOBS = ['**/dist/**']" }
    }
    if (url === 'mock:vitest-cfg-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: "const s = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]; export function resolveGeneratedTestExcludes(o) { s.generatedExcludeCalls.push(o); return [...o.exclude, '**/generated/**'] }",
      }
    }
    if (url === 'mock:vitest-cfg-coverage') {
      return {
        format: 'module',
        shortCircuit: true,
        source: "export function resolveCoverageConfig() { return { provider: 'v8', reporter: ['text'] } }",
      }
    }
    if (url === 'mock:vitest-cfg-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          const s = globalThis[Symbol.for('vowen.test.vitestConfigMocks')]
          export function discoverSharedTestFiles(patterns, opts) { s.discoverCalls.push({ patterns, opts }); return s.sharedFiles }
          export function readBunTestFiles() { return s.bunTests }
          export function readConformanceExcludeGlobs() { return s.conformanceGlobs }
          export function readNonIsolatedGlobs() { return s.nonIsolatedGlobs }
          export function readVitestLanes() { return s.lanes }
          export function readVitestSettings() { return s.settings }
          export function repoNodeTestExcludeGlobs() { return s.nodeTestExclude }
          export function stringArray(v) { return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [] }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})

const mod = await import(TARGET_URL)
process.stdout.write(JSON.stringify({
  config: mod.default,
  fallbackMaxWorkers: mod.resolveFallbackMaxWorkers(),
  generatedExcludeCalls: state.generatedExcludeCalls.length,
  testBudgetMs: mod.resolveTestBudgetMs({ cores: state.cores, loadAvg: 0, workers: 1 }),
  tz: process.env['TZ'],
}))
`,
    'utf8',
  )

  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'TZ',
    'CI',
    'COVERAGE',
    'VOWEN_LANE',
    'VOWEN_TEST_CONFORMANCE',
    'VOWEN_TEST_FUZZ',
  ]) {
    delete env[key]
  }
  for (const [key, value] of Object.entries(options.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }

  const res = spawnSync(
    process.execPath,
    [runnerPath, ...(options.argv ?? [])],
    { encoding: 'utf8', env },
  )
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('top-level TZ defaults to UTC when unset and base config omits resolve', () => {
  assert.equal(baseLoadedTZ, 'UTC')
  assert.equal(baseMod.default.resolve, undefined)
  assert.equal(baseMod.default.test.coverage.enabled, false)
})

test('resolveBail disables bail under coverage and outside CI', () => {
  assert.equal(baseMod.resolveBail({ isCI: true, isCoverage: false }), 1)
  assert.equal(baseMod.resolveBail({ isCI: true, isCoverage: true }), 0)
  assert.equal(baseMod.resolveBail({ isCI: false, isCoverage: false }), 0)
  assert.equal(baseMod.resolveBail({ isCI: false, isCoverage: true }), 0)
})

test('mergeVitestAlias and resolveVitestAlias merge maps and resolve dot-relative paths', () => {
  const merged = baseMod.mergeVitestAlias(
    {
      '@a/pkg': './src/a.ts',
      '@b/pkg': 'bare-default',
      ignoredNum: 123,
    },
    {
      '@b/pkg': '../override/b.ts',
      '@c/abs': '/abs/c.ts',
      ignoredBool: false,
    },
    '/workspace/repo',
  )
  assert.deepEqual(merged, {
    '@a/pkg': path.resolve('/workspace/repo', './src/a.ts'),
    '@b/pkg': path.resolve('/workspace/repo', '../override/b.ts'),
    '@c/abs': '/abs/c.ts',
  })
  assert.deepEqual(baseMod.mergeVitestAlias(null, ['not-an-object']), {})

  resetMockState()
  mockState.settings = { alias: { '@repo/x': './x.ts', bare: 'pkg' } }
  assert.deepEqual(baseMod.resolveVitestAlias(), {
    '@repo/x': path.resolve(process.cwd(), './x.ts'),
    bare: 'pkg',
  })
})

test('resolvePool, resolveVitestConditions, and worker helpers handle settings and bounds', () => {
  resetMockState()
  assert.equal(baseMod.resolvePool(), 'threads')
  mockState.settings = { pool: 'forks' }
  assert.equal(baseMod.resolvePool(), 'forks')
  mockState.settings = { pool: 'threads' }
  assert.equal(baseMod.resolvePool(), 'threads')
  mockState.settings = { pool: 'invalid' }
  assert.equal(baseMod.resolvePool(), 'threads')

  mockState.settings = { conditions: [] }
  assert.deepEqual(baseMod.resolveVitestConditions(), [])
  mockState.settings = { conditions: ['source', 'browser'] }
  assert.deepEqual(baseMod.resolveVitestConditions(), [
    'source',
    'browser',
    'module',
    'node',
    'development|production',
  ])

  mockState.settings = { maxWorkers: 0 }
  assert.equal(baseMod.resolveConfiguredMaxWorkers(), undefined)
  mockState.settings = { maxWorkers: '4' }
  assert.equal(baseMod.resolveConfiguredMaxWorkers(), undefined)
  mockState.settings = { maxWorkers: 5 }
  assert.equal(baseMod.resolveConfiguredMaxWorkers(), 5)

  assert.equal(baseMod.capMaxWorkers(undefined, 10), 10)
  assert.equal(baseMod.capMaxWorkers(3, 10), 3)
  assert.equal(baseMod.capMaxWorkers(12, 10), 10)

  assert.equal(baseMod.resolveFallbackMaxWorkers({ isCI: true }), 4)
  assert.equal(baseMod.resolveFallbackMaxWorkers({ cores: 1, isCI: false }), 8)
  assert.equal(baseMod.resolveFallbackMaxWorkers({ cores: 6, isCI: false }), 12)
  assert.equal(
    baseMod.resolveFallbackMaxWorkers({ cores: 20, isCI: false }),
    24,
  )
  mockState.cores = 5
  assert.equal(baseMod.resolveFallbackMaxWorkers(), 10)
  assert.equal(baseMod.resolveMaxWorkers(), 5)
})

test('resolveBudgetLoadFactor and resolveTestBudgetMs scale and clamp across env modes', () => {
  resetMockState()
  mockState.cores = 8
  mockState.loadavg = []
  mockState.settings = { maxWorkers: 2 }

  assert.equal(
    baseMod.resolveBudgetLoadFactor({ cores: 8, loadAvg: 0, workers: 2 }),
    1,
  )
  assert.equal(
    baseMod.resolveBudgetLoadFactor({ cores: 8, loadAvg: 6, workers: 2 }),
    1.5,
  )
  assert.equal(
    baseMod.resolveBudgetLoadFactor({ cores: 0, loadAvg: 100, workers: 0 }),
    4,
  )
  assert.equal(baseMod.resolveBudgetLoadFactor(), 1)

  const savedCI = process.env['CI']
  delete process.env['CI']
  try {
    assert.equal(
      baseMod.resolveTestBudgetMs({ cores: 8, loadAvg: 0, workers: 2 }),
      10_000,
    )
    process.env['CI'] = '1'
    assert.equal(
      baseMod.resolveTestBudgetMs({ cores: 8, loadAvg: 0, workers: 2 }),
      60_000,
    )
  } finally {
    if (savedCI === undefined) {
      delete process.env['CI']
    } else {
      process.env['CI'] = savedCI
    }
  }
})

test('laneToTestGlobs and resolveLaneSelection map fast, mid, slow, and unset lanes', () => {
  assert.deepEqual(
    baseMod.laneToTestGlobs([
      'test/unit/**',
      'test/plain',
      'test/exact.test.mts',
      'test/brace.{.mjs,.mts}',
    ]),
    [
      'test/unit/**/*.test.{js,ts,mjs,mts,cjs}',
      'test/plain/**/*.test.{js,ts,mjs,mts,cjs}',
      'test/exact.test.mts',
      'test/brace.{.mjs,.mts}',
    ],
  )

  const lanes = { mid: ['test/mid/**'], slow: ['test/slow/**'] }
  assert.deepEqual(baseMod.resolveLaneSelection(lanes, 'fast'), {
    exclude: ['test/mid/**', 'test/slow/**'],
    include: ['**/test/**/*.test.{js,ts,mjs,mts,cjs}'],
  })
  assert.deepEqual(baseMod.resolveLaneSelection(lanes, 'mid'), {
    exclude: ['test/slow/**'],
    include: ['test/mid/**/*.test.{js,ts,mjs,mts,cjs}'],
  })
  assert.deepEqual(baseMod.resolveLaneSelection(lanes, 'slow'), {
    exclude: [],
    include: ['test/slow/**/*.test.{js,ts,mjs,mts,cjs}'],
  })
  assert.deepEqual(baseMod.resolveLaneSelection({}, undefined), {
    exclude: [],
    include: ['**/test/**/*.test.{js,ts,mjs,mts,cjs}'],
  })
})

test('module evaluation covers coverage + CI + resolve + isolated + non-isolated projects', t => {
  const res = runSubprocessVariant(t, {
    env: {
      CI: 'true',
      COVERAGE: 'yes',
      TZ: 'America/Chicago',
    },
    state: {
      bunTests: ['test/bun.test.ts'],
      conformanceGlobs: ['test/conformance/**'],
      cores: 4,
      existingPaths: [
        'test/vowen/scripts/setup.mts',
        '.config/repo/vitest.config.isolated.mts',
      ],
      nodeTestExclude: ['tools/**/test/**'],
      nonIsolatedGlobs: ['test/shared/**'],
      settings: {
        alias: { '@repo/core': './src/core.ts' },
        conditions: ['source'],
        pool: 'forks',
      },
      sharedFiles: ['test/shared/a.test.mts'],
    },
  })

  const cfg = res.config as {
    resolve: { alias: Record<string, string>; conditions: string[] }
    test: {
      bail: number
      coverage: { enabled: boolean; provider: string }
      exclude: string[]
      maxWorkers: number
      projects: Array<{
        test: { include?: string[]; isolate: boolean; name: string }
      }>
      setupFiles: string[]
      testTimeout: number
    }
  }

  assert.equal(res.tz, 'America/Chicago')
  assert.equal(res.fallbackMaxWorkers, 4)
  assert.equal(res.testBudgetMs, 120_000)
  assert.deepEqual(cfg.resolve, {
    alias: { '@repo/core': path.resolve(process.cwd(), './src/core.ts') },
    conditions: ['source', 'module', 'node', 'development|production'],
  })
  assert.deepEqual(cfg.test.setupFiles, ['test/vowen/scripts/setup.mts'])
  assert.equal(cfg.test.bail, 0)
  assert.equal(cfg.test.maxWorkers, 4)
  assert.equal(cfg.test.testTimeout, 240_000)
  assert.equal(cfg.test.coverage.enabled, true)
  assert.equal(cfg.test.coverage.provider, 'v8')
  assert.ok(cfg.test.exclude.includes('test/isolated/**'))
  assert.ok(cfg.test.exclude.includes('**/generated/**'))
  assert.equal(cfg.test.projects.length, 2)
  assert.equal(cfg.test.projects[0]?.test.name, 'isolated')
  assert.equal(cfg.test.projects[0]?.test.isolate, true)
  assert.equal(cfg.test.projects[1]?.test.name, 'non-isolated')
  assert.equal(cfg.test.projects[1]?.test.isolate, false)
  assert.deepEqual(cfg.test.projects[1]?.test.include, [
    'test/shared/a.test.mts',
  ])
})

test('module evaluation covers conformance tier, alias-only resolve, and local coverage via argv', t => {
  const res = runSubprocessVariant(t, {
    argv: ['--coverage'],
    env: { VOWEN_TEST_CONFORMANCE: '1' },
    state: {
      conformanceGlobs: ['test/conformance/**'],
      cores: 8,
      settings: { alias: { bare: 'bare-pkg' } },
    },
  })

  const cfg = res.config as {
    resolve: { alias: Record<string, string> }
    test: {
      exclude: string[]
      include: string[]
      passWithNoTests: boolean
    }
  }

  assert.equal(res.fallbackMaxWorkers, 8)
  assert.equal(res.testBudgetMs, 30_000)
  assert.deepEqual(cfg.resolve, { alias: { bare: 'bare-pkg' } })
  assert.deepEqual(cfg.test.include, [
    'test/conformance/**/*.test.{js,ts,mjs,mts,cjs}',
  ])
  assert.equal(cfg.test.passWithNoTests, false)
  assert.equal(cfg.test.exclude.includes('test/e2e/**'), false)
  assert.equal(cfg.test.exclude.includes('test/conformance/**'), false)
})

test('module evaluation covers fuzz tier, fast lane, conditions-only resolve, and empty shared files', t => {
  const res = runSubprocessVariant(t, {
    env: {
      VOWEN_LANE: 'fast',
      VOWEN_TEST_FUZZ: '1',
    },
    state: {
      nonIsolatedGlobs: ['test/shared/**'],
      settings: { conditions: ['source'] },
      sharedFiles: [],
    },
  })

  const cfg = res.config as {
    resolve: { conditions: string[] }
    test: {
      include: string[]
      passWithNoTests: boolean
      projects: Array<{ test: { include?: string[] } }>
    }
  }

  assert.deepEqual(cfg.resolve, {
    conditions: ['source', 'module', 'node', 'development|production'],
  })
  assert.deepEqual(cfg.test.include, [
    '**/test/**/*.fuzz.test.{js,ts,mjs,mts,cjs}',
  ])
  assert.equal(cfg.test.passWithNoTests, true)
  assert.equal(res.generatedExcludeCalls, 0)
  assert.deepEqual(cfg.test.projects[1]?.test.include, [
    '__vowen_no_shared_tests__',
  ])
})
