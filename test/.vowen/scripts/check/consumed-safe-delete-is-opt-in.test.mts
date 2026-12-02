import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import {
  getOsTmpDir,
  isPathWithinRoot,
  safeDelete,
} from '../../../../.vowen/scripts/check/_shared/utils.mts'

const MOCK_KEY = Symbol.for('vowen.test.consumedSafeDeleteMocks')
const mockState = {
  realExistsSync: existsSync,
  realLstatSync: lstatSync,
  realGetOsTmpDir: getOsTmpDir,
  realIsPathWithinRoot: isPathWithinRoot,
  realSafeDelete: safeDelete,
  lstatOverride: null as ((target: string) => unknown) | null,
  isPathWithinRootOverride: null as
    | ((target: string, root: string) => boolean)
    | null,
  logs: {
    log: [] as string[],
    fail: [] as string[],
    error: [] as string[],
  },
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:safe-delete-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumedSafeDeleteMocks')]
          export function existsSync(p) { return state.realExistsSync(p) }
          export function lstatSync(p) {
            if (state.lstatOverride) {
              return state.lstatOverride(p)
            }
            return state.realLstatSync(p)
          }
        `,
      }
    }
    if (url === 'mock:safe-delete-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumedSafeDeleteMocks')]
          export const safeDelete = state.realSafeDelete
          export function getOsTmpDir() { return state.realGetOsTmpDir() }
          export function isPathWithinRoot(target, root) {
            if (state.isPathWithinRootOverride) {
              return state.isPathWithinRootOverride(target, root)
            }
            return state.realIsPathWithinRoot(target, root)
          }
        `,
      }
    }
    if (url === 'mock:safe-delete-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumedSafeDeleteMocks')]
          export function getScriptLogger() {
            return {
              log: msg => state.logs.log.push(msg),
              fail: msg => state.logs.fail.push(msg),
              error: msg => state.logs.error.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:safe-delete-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:safe-delete-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.consumedSafeDeleteMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/consumed-safe-delete-is-opt-in.mts',
      )
    ) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:safe-delete-fs' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:safe-delete-utils' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:safe-delete-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:safe-delete-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:safe-delete-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, probeConsumedDeleteGuard, refusesOutsideAllowedRoots } =
  await import('../../../../.vowen/scripts/check/consumed-safe-delete-is-opt-in.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetLogs(): void {
  mockState.logs.log.length = 0
  mockState.logs.fail.length = 0
  mockState.logs.error.length = 0
}

describe('consumed-safe-delete-is-opt-in', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('refusesOutsideAllowedRoots returns false if target already exists', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-del-exists-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const existing = path.join(dir, 'existing.txt')
    writeFileSync(existing, 'hi', 'utf8')

    let called = false
    const result = await refusesOutsideAllowedRoots(existing, {
      deleteFn: async () => {
        called = true
      },
    })
    assert.equal(result, false)
    assert.equal(called, false)
  })

  it('refusesOutsideAllowedRoots checks whether deleteFn rejects and leaves target absent', async () => {
    const outsideTarget = path.join(
      path.dirname(getOsTmpDir()),
      `vowen-safe-del-unit-${process.pid}-nonexistent`,
    )

    assert.equal(await refusesOutsideAllowedRoots(outsideTarget), true)
    assert.equal(
      await refusesOutsideAllowedRoots(outsideTarget, {
        deleteFn: async () => {},
      }),
      false,
    )
    assert.equal(
      await refusesOutsideAllowedRoots(outsideTarget, {
        deleteFn: async () => {
          throw new Error('refused')
        },
      }),
      true,
    )
  })

  it('probeConsumedDeleteGuard returns false when lstatSync succeeds or throws non-ENOENT', async t => {
    t.after(() => {
      mockState.lstatOverride = null
    })

    mockState.lstatOverride = () => ({ isFile: () => true })
    assert.equal(await probeConsumedDeleteGuard(), false)

    mockState.lstatOverride = () => {
      const err = new Error('permission denied') as NodeJS.ErrnoException
      err.code = 'EACCES'
      throw err
    }
    assert.equal(await probeConsumedDeleteGuard(), false)
  })

  it('probeConsumedDeleteGuard returns false when target falls inside cwd or tmpdir', async t => {
    t.after(() => {
      mockState.isPathWithinRootOverride = null
    })

    mockState.isPathWithinRootOverride = (_target, root) =>
      root === process.cwd()
    assert.equal(await probeConsumedDeleteGuard(), false)

    mockState.isPathWithinRootOverride = (_target, root) =>
      root === getOsTmpDir()
    assert.equal(await probeConsumedDeleteGuard(), false)
  })

  it('probeConsumedDeleteGuard delegates to refusesOutsideAllowedRoots on valid probe path', async () => {
    assert.equal(await probeConsumedDeleteGuard(), true)
    assert.equal(
      await probeConsumedDeleteGuard({ deleteFn: async () => {} }),
      false,
    )
  })

  it('main() logs success unless --quiet is set, and sets exitCode = 1 when guard fails', async t => {
    const originalArgv = process.argv
    const previousExitCode = process.exitCode
    t.after(() => {
      process.argv = originalArgv
      process.exitCode = previousExitCode
    })

    resetLogs()
    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.logs.log.length, 1)
    assert.match(mockState.logs.log[0]!, /refuses paths outside/)

    resetLogs()
    process.argv = ['node', 'script.mts', '--quiet']
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs.log, [])

    resetLogs()
    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    await main({ deleteFn: async () => {} })
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs.fail.length, 1)
    assert.equal(mockState.logs.error.length, 1)
    assert.match(mockState.logs.fail[0]!, /did not refuse/)
  })
})
