import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-dispatch-table-'))

const MOCK_KEY = Symbol.for('vowen.test.dispatchTableIsCurrent')
const mockState = {
  debugs: [] as Array<[string, string]>,
  dispatchManifestPath: path.join(
    tmpRepo,
    '.claude/hooks/vowen/_shared/dispatch-manifest.generated.json',
  ),
  dispatchTablePath: path.join(
    tmpRepo,
    '.claude/hooks/vowen/_shared/dispatch-table.generated.mts',
  ),
  errors: [] as string[],
  fails: [] as string[],
  hasSource: true,
  hooksDir: path.join(tmpRepo, '.claude/hooks/vowen'),
  logs: [] as string[],
  manifestSource: '{"hooks":[]}\n',
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{ fn: () => void; meta: ScriptMeta }>,
  seenHooksDirs: [] as string[],
  seenRepoRoots: [] as string[],
  tableSource: 'export const DISPATCH_TABLE = {}\n',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/dispatch-table-is-current.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:dt-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:dt-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:dt-hook-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')]
          export const DISPATCH_MANIFEST_PATH = s.dispatchManifestPath
          export const DISPATCH_TABLE_PATH = s.dispatchTablePath
          export const VOWEN_HOOKS_DIR = s.hooksDir
          export function generateDispatchManifestSource(dir) {
            s.seenHooksDirs.push(dir)
            return s.manifestSource
          }
          export function generateDispatchTableSource(dir) {
            s.seenHooksDirs.push(dir)
            return s.tableSource
          }
        `,
      }
    }
    if (url === 'mock:dt-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')].repoRoot
        `,
      }
    }
    if (url === 'mock:dt-source-present') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')]
          export function hasVowenHookSource(root) {
            s.seenRepoRoots.push(root)
            return s.hasSource
          }
        `,
      }
    }
    if (url === 'mock:dt-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:dt-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.dispatchTableIsCurrent')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:dt-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:dt-debug' }
      }
      if (specifier === '../gen/hook-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:dt-hook-dispatch' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:dt-paths' }
      }
      if (specifier === '../member/vowen-source-present.mts') {
        return { shortCircuit: true, url: 'mock:dt-source-present' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:dt-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:dt-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { dispatchManifestIsCurrent, dispatchTableIsCurrent, main } =
  await import('../../../../.vowen/scripts/check/dispatch-table-is-current.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

afterEach(() => {
  process.argv = originalArgv
  process.exitCode = originalExitCode
  mockState.debugs = []
  mockState.errors = []
  mockState.fails = []
  mockState.hasSource = true
  mockState.logs = []
  mockState.manifestSource = '{"hooks":[]}\n'
  mockState.seenHooksDirs = []
  mockState.seenRepoRoots = []
  mockState.tableSource = 'export const DISPATCH_TABLE = {}\n'
  rmSync(path.join(tmpRepo, '.claude'), { force: true, recursive: true })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpRepo, { force: true, recursive: true })
})

function writeTargetFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('dispatchTableIsCurrent', () => {
  it('returns false when dispatch table file is missing and generated source is non-empty', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dt-unit-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const missing = path.join(dir, 'dispatch-table.generated.mts')
    assert.equal(dispatchTableIsCurrent(dir, missing), false)
    assert.deepEqual(mockState.seenHooksDirs, [dir])
  })

  it('returns true when on-disk dispatch table matches generated source and false when stale', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dt-unit-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const tablePath = path.join(dir, 'dispatch-table.generated.mts')
    writeTargetFile(tablePath, mockState.tableSource)
    assert.equal(dispatchTableIsCurrent(dir, tablePath), true)

    writeTargetFile(
      tablePath,
      'export const DISPATCH_TABLE = { stale: true }\n',
    )
    assert.equal(dispatchTableIsCurrent(dir, tablePath), false)
  })
})

describe('dispatchManifestIsCurrent', () => {
  it('returns false when manifest file is missing and true when empty or matching', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dm-unit-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const missing = path.join(dir, 'dispatch-manifest.generated.json')
    assert.equal(dispatchManifestIsCurrent(dir, missing), false)

    mockState.manifestSource = ''
    assert.equal(dispatchManifestIsCurrent(dir, missing), true)

    mockState.manifestSource = '{"hooks":["a"]}\n'
    writeTargetFile(missing, '{"hooks":["a"]}\n')
    assert.equal(dispatchManifestIsCurrent(dir, missing), true)

    writeTargetFile(missing, '{"hooks":["stale"]}\n')
    assert.equal(dispatchManifestIsCurrent(dir, missing), false)
  })
})

describe('main and entrypoint wiring', () => {
  it('registers SCRIPT_META with runMain at import time', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /dispatch table/)
    assert.match(call.meta.help, /--quiet/)
  })

  it('skips when no vowen hook source exists (logged unless --quiet)', () => {
    mockState.hasSource = false
    process.argv = ['node', 'dispatch-table-is-current.mts']
    mockState.runMainCalls[0]!.fn()

    assert.deepEqual(mockState.seenRepoRoots, [tmpRepo])
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /bundle-only/)
    assert.equal(process.exitCode, originalExitCode)

    mockState.logs = []
    process.argv = ['node', 'dispatch-table-is-current.mts', '--quiet']
    main()
    assert.equal(mockState.logs.length, 0)
    assert.equal(process.exitCode, originalExitCode)
  })

  it('fails with exitCode 1 when dispatch table drifts from fresh regen', () => {
    writeTargetFile(mockState.dispatchTablePath, 'stale table')
    process.argv = ['node', 'dispatch-table-is-current.mts']
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /dispatch-table\.generated\.mts drifts/)
    assert.equal(mockState.errors.length, 5)
    assert.match(
      mockState.errors[0]!,
      /Where: .*dispatch-table\.generated\.mts/,
    )
    assert.match(mockState.errors[4]!, /hook-bundle\.mts/)
  })

  it('fails with exitCode 1 when dispatch manifest drifts from fresh regen', () => {
    writeTargetFile(mockState.dispatchTablePath, mockState.tableSource)
    writeTargetFile(mockState.dispatchManifestPath, '{"hooks":["old"]}')
    process.argv = ['node', 'dispatch-table-is-current.mts']
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /dispatch-manifest\.generated\.json drifts/,
    )
    assert.equal(mockState.errors.length, 1)
    assert.match(
      mockState.errors[0]!,
      /Where: .*dispatch-manifest\.generated\.json/,
    )
  })

  it('logs debug message when both table and manifest match and suppresses with --quiet', () => {
    writeTargetFile(mockState.dispatchTablePath, mockState.tableSource)
    writeTargetFile(mockState.dispatchManifestPath, mockState.manifestSource)

    process.argv = ['node', 'dispatch-table-is-current.mts']
    main()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(mockState.debugs, [
      [
        'vowen:check',
        '[check-dispatch-table-is-current] dispatch table + manifest match a fresh regen.',
      ],
    ])

    mockState.debugs = []
    process.argv = ['node', 'dispatch-table-is-current.mts', '--quiet']
    main()
    assert.equal(mockState.debugs.length, 0)
    assert.equal(process.exitCode, originalExitCode)
  })
})
