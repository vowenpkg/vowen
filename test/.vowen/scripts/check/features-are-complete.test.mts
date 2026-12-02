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
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

import { loadVowenConfig as realLoadVowenConfig } from '../../../../.vowen/scripts/paths.mts'

interface MockState {
  errorMessages: string[]
  infoMessages: string[]
  readOnlyMirrors: Set<string>
  realLoadVowenConfig: typeof realLoadVowenConfig
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.featuresAreCompleteMocks')
const mockState: MockState = {
  errorMessages: [],
  infoMessages: [],
  readOnlyMirrors: new Set(),
  realLoadVowenConfig,
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fac-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:fac-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.featuresAreCompleteMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:fac-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.featuresAreCompleteMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
              info: msg => state.infoMessages.push(msg),
              log: msg => state.infoMessages.push(msg),
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:fac-mirror') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.featuresAreCompleteMocks')]
          export function isReadOnlyMirror(filePath) {
            return state.readOnlyMirrors.has(filePath)
          }
        `,
      }
    }
    if (url === 'mock:fac-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.featuresAreCompleteMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
          export function loadVowenConfig(repoRoot = REPO_ROOT) {
            return state.realLoadVowenConfig(repoRoot)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/features-are-complete.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fac-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fac-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fac-logger' }
      }
      if (specifier === '../fs/mirror/registry.mts') {
        return { shortCircuit: true, url: 'mock:fac-mirror' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fac-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  featuresAreComplete,
  findExportedFunctions,
  grandfatheredSharedModules,
  importedSharedModules,
  singularSubject,
  updateSharedModuleBaseline,
} = await import('../../../../.vowen/scripts/check/features-are-complete.mts')

const originalArgv = [...process.argv]

after(() => {
  process.argv = originalArgv
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function writeRepoFile(repoRoot: string, rel: string, content: string): string {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

describe('features-are-complete', () => {
  afterEach(() => {
    mockState.errorMessages = []
    mockState.infoMessages = []
    mockState.readOnlyMirrors.clear()
    process.argv = [...originalArgv]
    process.exitCode = undefined
  })

  it('registers entrypoint via runMain when main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  it('extracts exported functions and consts from a module file', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-exports-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const mod = writeRepoFile(
      dir,
      'sample.mts',
      [
        'export function syncFn() { return 1 }',
        'export async function asyncFn() { return 2 }',
        'export const CONST_VAL = 3',
        'function privateFn() { return 4 }',
      ].join('\n'),
    )
    assert.deepEqual(findExportedFunctions(mod), [
      'syncFn',
      'asyncFn',
      'CONST_VAL',
    ])
  })

  it('normalizes plural subjects and extracts imported shared modules', () => {
    assert.equal(singularSubject('hooks'), 'hook')
    assert.equal(singularSubject('process'), 'process')
    assert.equal(singularSubject('git'), 'git')

    const imported = importedSharedModules([
      [
        "import { a } from '../../../scripts/vowen/_shared/git-exec.mts'",
        "import { b } from '../../../scripts/vowen/hooks/wiring.mts'",
        "import { c } from '../../../scripts/vowen/process/main/run.mts'",
      ].join('\n'),
    ])
    assert.deepEqual([...imported].toSorted(), [
      'git-exec',
      'hook-wiring',
      'process-main-run',
    ])
  })

  it('reads grandfatheredSharedModules safely across config shapes', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-gf-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.setRepoRoot(dir)
    assert.deepEqual(grandfatheredSharedModules(), [])

    writeRepoFile(dir, '.config/repo/vowen.json', JSON.stringify({}))
    assert.deepEqual(grandfatheredSharedModules({ repoRoot: dir }), [])

    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ sharedModuleTests: null }),
    )
    assert.deepEqual(grandfatheredSharedModules({ repoRoot: dir }), [])

    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ sharedModuleTests: { grandfathered: 'bad' } }),
    )
    assert.deepEqual(grandfatheredSharedModules({ repoRoot: dir }), [])

    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({
        sharedModuleTests: { grandfathered: ['mod-a', 42, 'mod-b'] },
      }),
    )
    assert.deepEqual(grandfatheredSharedModules({ repoRoot: dir }), [
      'mod-a',
      'mod-b',
    ])
  })

  it('skips when _shared and preflight directories are absent', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.setRepoRoot(dir)
    const { passed, results } = featuresAreComplete()
    assert.equal(passed, true)
    assert.equal(results.length, 2)
    assert.match(results[0]!.message, /No _shared directory found/)
    assert.match(results[1]!.message, /No preflight\.mts found/)
  })

  it('evaluates template fallback paths, unwired critical check, and >5 untested modules', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    // Only template/base/universal paths exist here.
    mkdirSync(
      path.join(
        dir,
        'template',
        'base',
        'universal',
        'scripts',
        'vowen',
        '_shared',
      ),
      { recursive: true },
    )
    writeRepoFile(
      dir,
      'template/base/universal/scripts/vowen/preflight.mts',
      '// empty preflight without critical check\n',
    )
    writeRepoFile(
      dir,
      'template/base/universal/scripts/vowen/check/training-models-respect-visibility.mts',
      'export function ok() {}\n',
    )

    // Unreadable test entry (directory matching test/**/*.test.mts) exercises catch branch.
    mkdirSync(path.join(dir, 'test', 'unreadable.test.mts'), {
      recursive: true,
    })

    // 6 untested modules -> tests the "(+1 more)" truncation branch.
    for (let i = 1; i <= 6; i += 1) {
      writeRepoFile(
        dir,
        `.vowen/scripts/_shared/mod-${i}.mts`,
        `export function fn${i}() { return ${i} }\n`,
      )
    }

    mockState.setRepoRoot(dir)
    const { passed, results } = featuresAreComplete()
    assert.equal(passed, false)
    assert.equal(results[0]!.passed, false)
    assert.match(results[0]!.message, /\(\+1 more\)/)
    assert.equal(results[0]!.untested?.length, 6)
    assert.equal(results[1]!.passed, false)
    assert.match(
      results[1]!.message,
      /Unwired critical checks: training-models-respect-visibility\.mts/,
    )
  })

  it('passes when _shared modules are tested, grandfathered, mirrored, index, or export-free, and preflight is wired', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-pass-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, 'scripts', 'vowen', '_shared'), {
      recursive: true,
    })
    writeRepoFile(
      dir,
      'scripts/vowen/preflight.mts',
      "import './check/training-models-respect-visibility.mts'\n",
    )
    writeRepoFile(
      dir,
      'scripts/vowen/check/training-models-respect-visibility.mts',
      'export function check() {}\n',
    )

    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ sharedModuleTests: { grandfathered: ['gf-mod'] } }),
    )
    writeRepoFile(
      dir,
      'test/sample.test.mts',
      "import { x } from '../scripts/vowen/_shared/tested-mod.mts'\n",
    )

    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/index.mts',
      'export const a = 1\n',
    )
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/tested-mod.mts',
      'export function x() {}\n',
    )
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/gf-mod.mts',
      'export function y() {}\n',
    )
    const mirrorAbs = writeRepoFile(
      dir,
      '.vowen/scripts/_shared/mirror-mod.mts',
      'export function m() {}\n',
    )
    mockState.readOnlyMirrors.add(mirrorAbs)
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/no-exports.mts',
      'const internalOnly = true\n',
    )

    mockState.setRepoRoot(dir)
    const { passed, results } = featuresAreComplete()
    assert.equal(passed, true)
    assert.equal(results[0]!.passed, true)
    assert.match(
      results[0]!.message,
      /All 4 _shared modules have test coverage/,
    )
    assert.equal(results[1]!.passed, true)
    assert.equal(results[1]!.message, 'All critical checks are wired')
  })

  it('updates shared module baseline with and without existing config', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-baseline-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.setRepoRoot(dir)
    assert.equal(updateSharedModuleBaseline(), undefined)

    mkdirSync(path.join(dir, 'scripts', 'vowen', '_shared'), {
      recursive: true,
    })
    const cfgPath = writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ name: 'demo' }),
    )

    // No untested modules initially -> writes empty grandfathered array.
    assert.deepEqual(updateSharedModuleBaseline({ repoRoot: dir }), [])
    const writtenEmpty = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      sharedModuleTests: { grandfathered: string[] }
    }
    assert.deepEqual(writtenEmpty.sharedModuleTests.grandfathered, [])

    // Add untested modules and pre-existing baseline -> re-measures ignoring old baseline.
    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ sharedModuleTests: { grandfathered: ['zeta'] } }),
    )
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/zeta.mts',
      'export function z() {}\n',
    )
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/alpha.mts',
      'export function a() {}\n',
    )

    const updated = updateSharedModuleBaseline({ repoRoot: dir })
    assert.deepEqual(updated, ['alpha'])
    const writtenUpdated = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      sharedModuleTests: { grandfathered: string[] }
    }
    assert.deepEqual(writtenUpdated.sharedModuleTests.grandfathered, ['alpha'])
  })

  it('handles CLI flags --update-baseline, --quiet, and normal reporting in main', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fac-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.setRepoRoot(dir)
    const runEntry = mockState.runMainCalls[0]!.fn

    // 1. --update-baseline without repo config
    process.argv = ['node', 'features-are-complete.mts', '--update-baseline']
    await runEntry()
    assert.deepEqual(mockState.infoMessages, [
      'features-are-complete: no repo config to hold the baseline.',
    ])

    // 2. --update-baseline with repo config
    mockState.infoMessages = []
    mkdirSync(path.join(dir, 'scripts', 'vowen', '_shared'), {
      recursive: true,
    })
    writeRepoFile(dir, '.config/repo/vowen.json', JSON.stringify({}))
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/beta.mts',
      'export function b() {}\n',
    )
    await runEntry()
    assert.deepEqual(mockState.infoMessages, [
      'features-are-complete: baseline updated - 1 grandfathered _shared module(s).',
    ])

    // 3. Passing normal run (uses the newly updated baseline)
    mockState.infoMessages = []
    process.argv = ['node', 'features-are-complete.mts']
    await runEntry()
    assert.equal(process.exitCode, undefined)
    assert.ok(mockState.infoMessages.some(m => m.includes('✓')))
    assert.ok(
      mockState.infoMessages.includes(
        'features-are-complete: all checks passed',
      ),
    )

    // 4. Passing --quiet run
    mockState.infoMessages = []
    process.argv = ['node', 'features-are-complete.mts', '--quiet']
    await runEntry()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.infoMessages, [])
    assert.deepEqual(mockState.errorMessages, [])

    // 5. Failing normal run (add an untested module)
    writeRepoFile(
      dir,
      '.vowen/scripts/_shared/untested.mts',
      'export function u() {}\n',
    )
    process.argv = ['node', 'features-are-complete.mts']
    await runEntry()
    assert.equal(process.exitCode, 1)
    assert.ok(mockState.infoMessages.some(m => m.includes('✗')))
    assert.ok(mockState.infoMessages.some(m => m.includes('✓')))
    assert.deepEqual(mockState.errorMessages, [])

    // 6. Failing --quiet run
    mockState.infoMessages = []
    process.exitCode = undefined
    process.argv = ['node', 'features-are-complete.mts', '--quiet']
    await runEntry()
    assert.equal(process.exitCode, 1)
    assert.deepEqual(mockState.infoMessages, [])
    assert.deepEqual(mockState.errorMessages, [
      'features-are-complete: 1 check(s) failed',
    ])
  })
})
