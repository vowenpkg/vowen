import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  fails: string[]
  isMain: boolean
  lanesOverride: Record<string, unknown> | undefined
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverageLanesAreWired')
const TEMP_COVERAGE_DIR = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-cov-lanes-dir-'),
)

const state: MockState = {
  debugCalls: [],
  fails: [],
  isMain: true,
  lanesOverride: undefined,
  repoRoot: '',
  runMainCalls: [],
  warns: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LANES_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'cover/lanes.mts')).href

const hooks = registerHooks({
  load(url, ctx, nextLoad) {
    if (url === 'mock:cov-lanes-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from ${JSON.stringify(PATHS_URL)}
          const s = globalThis[Symbol.for('vowen.test.coverageLanesAreWired')]
          export let REPO_ROOT = s.repoRoot
          export const COVERAGE_DIR = ${JSON.stringify(TEMP_COVERAGE_DIR)}
          export function findVowenConfig(repoRoot = REPO_ROOT) {
            return realPaths.findVowenConfig(repoRoot)
          }
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:cov-lanes-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { LANE_BY_CAPABILITY as REAL_LANES } from ${JSON.stringify(LANES_URL)}
          const s = globalThis[Symbol.for('vowen.test.coverageLanesAreWired')]
          export const LANE_BY_CAPABILITY = new Proxy({}, {
            get(_target, prop) {
              const source = s.lanesOverride ?? REAL_LANES
              return source[prop]
            },
            ownKeys() {
              const source = s.lanesOverride ?? REAL_LANES
              return Reflect.ownKeys(source)
            },
            getOwnPropertyDescriptor(_target, prop) {
              const source = s.lanesOverride ?? REAL_LANES
              return Object.getOwnPropertyDescriptor(source, prop)
            },
            has(_target, prop) {
              const source = s.lanesOverride ?? REAL_LANES
              return prop in source
            },
          })
        `,
      }
    }
    if (url === 'mock:cov-lanes-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageLanesAreWired')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(msg),
              fail: msg => s.fails.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:cov-lanes-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.coverageLanesAreWired')]
          export function debugNs(namespaces, ...args) {
            s.debugCalls.push({ args, namespaces })
          }
        `,
      }
    }
    if (url === 'mock:cov-lanes-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.coverageLanesAreWired')].isMain
          }
        `,
      }
    }
    if (url === 'mock:cov-lanes-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.coverageLanesAreWired')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/coverage-lanes-are-wired.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-paths' }
      }
      if (specifier === '../cover/lanes.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-registry' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cov-lanes-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(TEMP_COVERAGE_DIR, { force: true, recursive: true })
})

const {
  CPP_LANE_DELEGATE,
  LANE_CAPABILITIES,
  LANE_SUMMARY_PATH,
  capabilityMarkerProblems,
  declaredPathPrefix,
  evaluateMeasurementEvidence,
  evaluateStaticWiring,
  findCapabilityManifest,
  hasGlobMagic,
  joinMessages,
  readCapabilitiesBlock,
  readDeclaredCapabilities,
  readJsonFile,
  readLaneEntry,
  readLaneMeasurement,
  resolveLaneId,
  summaryLine,
} =
  await import('../../../../.vowen/scripts/check/coverage-lanes-are-wired.mts')

describe('coverage-lanes-are-wired', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalRelease = process.env['VOWEN_CHECK_RELEASE']
  const originalEnforce = process.env['VOWEN_COVERAGE_LANES_ENFORCE']

  afterEach(() => {
    state.debugCalls = []
    state.fails = []
    state.warns = []
    state.lanesOverride = undefined
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    if (originalRelease === undefined) {
      delete process.env['VOWEN_CHECK_RELEASE']
    } else {
      process.env['VOWEN_CHECK_RELEASE'] = originalRelease
    }
    if (originalEnforce === undefined) {
      delete process.env['VOWEN_COVERAGE_LANES_ENFORCE']
    } else {
      process.env['VOWEN_COVERAGE_LANES_ENFORCE'] = originalEnforce
    }
    rmSync(LANE_SUMMARY_PATH, { force: true })
  })

  function createTempRepo(t: { after: (fn: () => void) => void }): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cov-lanes-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    return dir
  }

  function writeVowenConfig(repoRoot: string, content: string): void {
    const configDir = path.join(repoRoot, '.config', 'repo')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(path.join(configDir, 'vowen.json'), content)
  }

  it('reads capabilities blocks, normalizes declared paths, and probes manifests', t => {
    assert.equal(readCapabilitiesBlock(null), undefined)
    assert.equal(readCapabilitiesBlock([]), undefined)
    assert.deepEqual(readCapabilitiesBlock({ capabilities: { go: ['.'] } }), {
      go: ['.'],
    })

    assert.deepEqual(readDeclaredCapabilities(undefined), [])
    assert.deepEqual(readDeclaredCapabilities({ capabilities: 'bad' }), [])
    assert.deepEqual(
      readDeclaredCapabilities({
        capabilities: {
          cargo: ['crates/*', 42, null],
          go: 'not-an-array',
        },
      }).map(entry => ({ capability: entry.capability, paths: entry.paths })),
      [
        { capability: 'cargo', paths: ['crates/*'] },
        { capability: 'go', paths: [] },
      ],
    )

    assert.equal(hasGlobMagic('crates/core'), false)
    assert.equal(hasGlobMagic('crates/*'), true)
    assert.equal(declaredPathPrefix('crates/core'), 'crates/core')
    assert.equal(declaredPathPrefix('crates/*'), 'crates')
    assert.equal(declaredPathPrefix('a\\b\\*'), 'a/b')
    assert.equal(declaredPathPrefix('*'), '.')

    const repoRoot = createTempRepo(t)
    mkdirSync(path.join(repoRoot, 'crates', 'empty'), { recursive: true })
    mkdirSync(path.join(repoRoot, 'crates', 'app'), { recursive: true })
    writeFileSync(path.join(repoRoot, 'crates', 'app', 'Cargo.toml'), '')
    writeFileSync(path.join(repoRoot, 'not-a-dir'), 'file')

    assert.equal(
      findCapabilityManifest(repoRoot, ['missing'], 'Cargo.toml'),
      undefined,
    )
    assert.equal(
      findCapabilityManifest(
        repoRoot,
        ['not-a-dir/*', 'missing/*', 'crates/*'],
        'Cargo.toml',
      ),
      path.join(repoRoot, 'crates', 'app', 'Cargo.toml'),
    )
    assert.equal(
      findCapabilityManifest(repoRoot, ['crates/app'], 'Cargo.toml'),
      path.join(repoRoot, 'crates', 'app', 'Cargo.toml'),
    )
    assert.equal(
      findCapabilityManifest(repoRoot, ['crates/empty/*'], 'Cargo.toml'),
      undefined,
    )
  })

  it('resolves lane ids and reads lane artifact measurements', () => {
    const mapRegistry = new Map<string, unknown>([
      ['cargo', { id: 'rust' }],
      ['go', { id: '' }],
      ['cpp', 123],
      ['empty', null],
    ])
    assert.equal(resolveLaneId(mapRegistry, 'cargo'), 'rust')
    assert.equal(resolveLaneId(mapRegistry, 'go'), 'go')
    assert.equal(resolveLaneId(mapRegistry, 'cpp'), 'cpp')
    assert.equal(resolveLaneId(mapRegistry, 'empty'), undefined)
    assert.equal(resolveLaneId({ cargo: 'rust', go: null }, 'cargo'), 'rust')
    assert.equal(resolveLaneId({ cargo: 'rust', go: null }, 'go'), undefined)
    assert.equal(resolveLaneId(['not-a-record'], 'cargo'), undefined)

    assert.equal(readLaneEntry(null, ['rust']), undefined)
    assert.equal(
      readLaneEntry({ lanes: { rust: 'not-object' } }, ['rust']),
      undefined,
    )
    assert.deepEqual(
      readLaneEntry({ lanes: { rust: { measured: true, total: 5 } } }, [
        'rust',
        'cargo',
      ]),
      { measured: true, total: 5 },
    )
    assert.deepEqual(
      readLaneEntry({ cargo: { measured: false, total: 0 } }, [
        'rust',
        'cargo',
      ]),
      { measured: false, total: 0 },
    )

    assert.deepEqual(readLaneMeasurement('bad'), {
      measured: undefined,
      total: undefined,
    })
    assert.deepEqual(readLaneMeasurement({ measured: true, total: 12 }), {
      measured: true,
      total: 12,
    })
    assert.deepEqual(
      readLaneMeasurement({ measured: false, summary: { total: 8 } }),
      { measured: false, total: 8 },
    )
    assert.deepEqual(readLaneMeasurement({ measured: 'yes', summary: 'bad' }), {
      measured: undefined,
      total: undefined,
    })
    assert.deepEqual(
      readLaneMeasurement({ measured: true, summary: { total: '8' } }),
      { measured: true, total: undefined },
    )
  })

  it('checks language markers and static wiring findings', t => {
    const repoRoot = createTempRepo(t)
    assert.deepEqual(
      capabilityMarkerProblems('swift', ['.'], repoRoot, 'swift'),
      [],
    )
    const missingCpp = capabilityMarkerProblems('cpp', ['.'], repoRoot, 'cpp')
    assert.equal(missingCpp.length, 1)
    assert.match(missingCpp[0]!, /cpp lane delegate is missing/)

    mkdirSync(path.join(repoRoot, path.dirname(CPP_LANE_DELEGATE)), {
      recursive: true,
    })
    writeFileSync(path.join(repoRoot, CPP_LANE_DELEGATE), '// delegate\n')
    assert.deepEqual(
      capabilityMarkerProblems('cpp', ['.'], repoRoot, 'cpp'),
      [],
    )

    mkdirSync(path.join(repoRoot, 'rust-pkg'), { recursive: true })
    const missingCargo = capabilityMarkerProblems(
      'cargo',
      ['rust-pkg'],
      repoRoot,
      'rust',
    )
    assert.equal(missingCargo.length, 1)
    assert.match(missingCargo[0]!, /no Cargo\.toml/)

    writeFileSync(path.join(repoRoot, 'rust-pkg', 'Cargo.toml'), '')
    assert.deepEqual(
      capabilityMarkerProblems('cargo', ['rust-pkg'], repoRoot, 'rust'),
      [],
    )

    state.lanesOverride = { cargo: { id: 'rust' }, cpp: { id: 'cpp' } }
    const findings = evaluateStaticWiring(
      {
        capabilities: {
          cargo: ['rust-pkg'],
          cpp: ['.'],
          go: ['.'],
          python: ['.'],
          swift: ['.'],
        },
      },
      repoRoot,
    )
    assert.equal(
      findings.some(
        f => f.level === 'warn' && f.message.includes('capabilities.swift'),
      ),
      true,
    )
    assert.equal(
      findings.some(
        f => f.level === 'error' && f.message.includes('capabilities.python'),
      ),
      true,
    )
    assert.equal(
      findings.some(
        f => f.level === 'error' && f.message.includes('dispatches to no lane'),
      ),
      true,
    )

    state.lanesOverride = undefined
    const blockFindings = evaluateStaticWiring(
      {
        capabilities: 'bad-block',
      },
      repoRoot,
    )
    assert.equal(blockFindings.length, 1)
    assert.match(blockFindings[0]!.message, /not an object/)

    const pathFindings = evaluateStaticWiring(
      {
        capabilities: {
          cargo: [],
          go: ['missing-go-dir'],
        },
      },
      repoRoot,
    )
    assert.equal(pathFindings.length, 2)
    assert.match(pathFindings[0]!.message, /declares no paths/)
    assert.match(pathFindings[1]!.message, /not on disk/)

    assert.deepEqual(
      evaluateStaticWiring(
        { capabilities: { cargo: ['rust-pkg'], cpp: ['.'] } },
        repoRoot,
      ),
      [],
    )
  })

  it('evaluates measurement evidence, JSON reading, and formatting helpers', t => {
    assert.deepEqual(
      evaluateMeasurementEvidence(
        { capabilities: { swift: ['.'] } },
        undefined,
        { enforce: true },
      ),
      [],
    )

    const missingArtifactWarn = evaluateMeasurementEvidence(
      { capabilities: { cargo: ['.'] } },
      undefined,
      { enforce: false },
    )
    assert.equal(missingArtifactWarn.length, 1)
    assert.equal(missingArtifactWarn[0]!.level, 'warn')
    assert.match(missingArtifactWarn[0]!.message, /missing or unreadable/)

    state.lanesOverride = { cargo: { id: 'rust' } }
    const evidenceFindings = evaluateMeasurementEvidence(
      {
        capabilities: {
          cargo: ['.'],
          cpp: ['.'],
          go: ['.'],
        },
      },
      {
        lanes: {
          cpp: { measured: true, summary: { total: 0 } },
          go: { measured: false, total: 10 },
        },
      },
      { enforce: true },
    )
    assert.equal(evidenceFindings.length, 3)
    assert.equal(
      evidenceFindings.every(f => f.level === 'error'),
      true,
    )
    assert.match(evidenceFindings[0]!.message, /no artifact entry/)
    assert.match(evidenceFindings[1]!.message, /measured 0 lines/)
    assert.match(evidenceFindings[2]!.message, /measured=false/)

    state.lanesOverride = undefined
    const missingFields = evaluateMeasurementEvidence(
      {
        capabilities: {
          cargo: ['.'],
          go: ['.'],
        },
      },
      {
        lanes: {
          go: { measured: true },
          rust: {},
        },
      },
      { enforce: false },
    )
    assert.equal(missingFields.length, 2)
    assert.match(missingFields[0]!.message, /measured=\(missing\)/)
    assert.match(missingFields[1]!.message, /total=\(missing\)/)

    assert.deepEqual(
      evaluateMeasurementEvidence(
        { capabilities: { cargo: ['.'] } },
        { lanes: { rust: { measured: true, summary: { total: 25 } } } },
        { enforce: true },
      ),
      [],
    )

    const tempDir = createTempRepo(t)
    const missingJson = path.join(tempDir, 'missing.json')
    const validJson = path.join(tempDir, 'valid.json')
    const corruptJson = path.join(tempDir, 'corrupt.json')
    writeFileSync(validJson, '{"ok":true}')
    writeFileSync(corruptJson, '{not valid')

    assert.equal(readJsonFile(missingJson), undefined)
    assert.deepEqual(readJsonFile(validJson), { ok: true })
    assert.equal(readJsonFile(corruptJson), undefined)

    assert.equal(
      joinMessages([
        { level: 'warn', message: 'first' },
        { level: 'error', message: 'second' },
      ]),
      'first\n  second',
    )
    assert.match(
      summaryLine(0, 'interactive'),
      /no native coverage capabilities declared/,
    )
    assert.match(
      summaryLine(LANE_CAPABILITIES.length, 'interactive'),
      /static lane wiring is current/,
    )
    assert.match(
      summaryLine(2, 'release'),
      /2 declared capability lane\(s\) are wired and measured lines/,
    )
  })

  it('runs main() across interactive, warning, error, and release tiers', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(
      (state.runMainCalls[0]!.meta as { json?: string }).json,
      'result',
    )

    // 1. No vowen.json: interactive pass, then --quiet
    const emptyRepo = createTempRepo(t)
    state.setRepoRoot!(emptyRepo)
    process.argv = ['node', 'coverage-lanes-are-wired.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /no native coverage capabilities declared/,
    )

    state.debugCalls = []
    process.argv = ['node', 'coverage-lanes-are-wired.mts', '--quiet']
    state.runMainCalls[0]!.fn()
    assert.equal(state.debugCalls.length, 0)

    // 2. Wiring warning only (swift)
    const swiftRepo = createTempRepo(t)
    writeVowenConfig(
      swiftRepo,
      JSON.stringify({ capabilities: { swift: ['.'] } }),
    )
    state.setRepoRoot!(swiftRepo)
    process.argv = ['node', 'coverage-lanes-are-wired.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.warns.length, 2)
    assert.match(state.warns[0]!, /declared capabilities with no coverage lane/)
    assert.equal(state.debugCalls.length, 1)

    // 3. Wiring error fails hard
    const badRepo = createTempRepo(t)
    writeVowenConfig(
      badRepo,
      JSON.stringify({ capabilities: { cargo: ['.'] } }),
    )
    state.setRepoRoot!(badRepo)
    state.warns = []
    state.debugCalls = []
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /not wired to a lane/)

    // 4. Release tier with cargo wired: missing summary warns when unenforced, fails when enforced, passes when measured
    const cargoRepo = createTempRepo(t)
    writeVowenConfig(
      cargoRepo,
      JSON.stringify({ capabilities: { cargo: ['.'] } }),
    )
    writeFileSync(path.join(cargoRepo, 'Cargo.toml'), '')
    state.setRepoRoot!(cargoRepo)
    process.env['VOWEN_CHECK_RELEASE'] = '1'

    state.fails = []
    state.warns = []
    state.debugCalls = []
    delete process.env['VOWEN_COVERAGE_LANES_ENFORCE']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.warns.length, 2)
    assert.match(
      state.warns[0]!,
      /warning until VOWEN_COVERAGE_LANES_ENFORCE=1/,
    )

    state.fails = []
    state.warns = []
    process.env['VOWEN_COVERAGE_LANES_ENFORCE'] = '1'
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /measured nothing/)

    writeFileSync(
      LANE_SUMMARY_PATH,
      JSON.stringify({
        lanes: { rust: { measured: true, summary: { total: 42 } } },
      }),
    )
    state.fails = []
    state.warns = []
    state.debugCalls = []
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.fails.length, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /1 declared capability lane\(s\) are wired and measured lines/,
    )
  })
})
