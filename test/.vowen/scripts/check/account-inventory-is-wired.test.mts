import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const VALID_SOURCES = {
  reader: `
    export function readInventory() {
      return collectAccountInventory()
    }
  `,
  snapshot: `
    export function loadSnapshot(ctx) {
      redactContext(ctx)
      validateSettingsContext(ctx)
    }
  `,
  options: `
    import {
      parseInventorySnapshot,
      compareInventorySnapshots,
    } from './snapshot.mts'
    export function runOptions(a, b) {
      return compareInventorySnapshots(parseInventorySnapshot(a), b)
    }
  `,
}

function writeInventoryFiles(
  repoRoot: string,
  sources: { reader: string; snapshot: string; options: string },
): void {
  const inventoryDir = path.join(
    repoRoot,
    'scripts',
    'vowen',
    'registry',
    'npm',
    'account',
    'inventory',
  )
  mkdirSync(inventoryDir, { recursive: true })
  writeFileSync(path.join(inventoryDir, 'read.mts'), sources.reader, 'utf8')
  writeFileSync(
    path.join(inventoryDir, 'snapshot.mts'),
    sources.snapshot,
    'utf8',
  )
  writeFileSync(path.join(inventoryDir, 'options.mts'), sources.options, 'utf8')
}

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-inventory-suite-'),
)
writeInventoryFiles(tmpMainRepo, VALID_SOURCES)

const MOCK_KEY = Symbol.for('vowen.test.inventoryMocks')
const mockState = {
  errors: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:inventory-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.inventoryMocks')].repoRoot`,
      }
    }
    if (url === 'mock:inventory-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:inventory-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:inventory-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryMocks')]
          export function getScriptLogger() {
            return { error: message => state.errors.push(message) }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/account-inventory-is-wired.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:inventory-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:inventory-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:inventory-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:inventory-logger' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { checkInventoryWiring, inventoryWiringFindings, main } =
  await import('../../../../.vowen/scripts/check/account-inventory-is-wired.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('account-inventory-is-wired', () => {
  it('returns no findings when all required inventory wiring calls and imports exist', () => {
    assert.deepEqual(inventoryWiringFindings(VALID_SOURCES), [])
  })

  it('reports each missing call or import individually', () => {
    assert.deepEqual(
      inventoryWiringFindings({
        reader: 'export const x = 1',
        snapshot: 'export const y = 2',
        options: `
          import { compareInventorySnapshots } from './snapshot.mts'
          export function run(a) {
            parseInventorySnapshot(a)
            return compareInventorySnapshots
          }
        `,
      }),
      [
        'read.mts must call collectAccountInventory',
        'snapshot.mts must redact imported context',
        'snapshot.mts must revalidate page context',
        'options.mts must import and call parseInventorySnapshot',
        'options.mts must import and call compareInventorySnapshots',
      ],
    )
  })

  it('checks inventory wiring against a repository root directory', t => {
    const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-inventory-repo-'))
    t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))

    writeInventoryFiles(tmpRepo, VALID_SOURCES)
    assert.deepEqual(checkInventoryWiring(tmpRepo), [])

    writeInventoryFiles(tmpRepo, {
      ...VALID_SOURCES,
      reader: 'export const noop = () => {}',
    })
    assert.deepEqual(checkInventoryWiring(tmpRepo), [
      'read.mts must call collectAccountInventory',
    ])
  })

  it('runs main() cleanly when wiring passes and sets exitCode = 1 when wiring fails', t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])

    writeInventoryFiles(tmpMainRepo, {
      reader: 'export const a = 1',
      snapshot: 'export const b = 2',
      options: 'export const c = 3',
    })

    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /npm inventory wiring failed/)
  })
})
