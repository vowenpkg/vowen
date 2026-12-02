import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface SaveMockState {
  logs: string[]
  errors: string[]
  saveCalls: Array<{ paths: string[]; key: string }>
  saveImpl: (paths: string[], key: string) => Promise<number>
}

const MOCK_KEY = Symbol.for('vowen.test.cacheSaveMocks')

const mockState: SaveMockState = {
  logs: [],
  errors: [],
  saveCalls: [],
  saveImpl: async () => 1,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:save-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { cacheModeSkipReason } from ${JSON.stringify(
            new URL(
              '../../../../.vowen/scripts/cache/mode.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.cacheSaveMocks')]
          export const RESERVE_CACHE_ERROR_NAME = 'ReserveCacheError'
          export { cacheModeSkipReason }
          export async function restoreCache() {
            return undefined
          }
          export async function saveCache(paths, key) {
            state.saveCalls.push({ paths, key })
            return await state.saveImpl(paths, key)
          }
        `,
      }
    }
    if (url === 'mock:save-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cacheSaveMocks')]
          export function getDefaultLogger() {
            return {
              log: msg => state.logs.push(msg),
              error: msg => state.errors.push(msg),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cache/save.mts') &&
      specifier === './client.mts'
    ) {
      return { shortCircuit: true, url: 'mock:save-client' }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cache/cache-cli.mts') &&
      specifier === '../logger/default.mts'
    ) {
      return { shortCircuit: true, url: 'mock:save-logger' }
    }
    return nextResolve(specifier, context)
  },
})

const { isReserveConflict, RESERVE_CACHE_ERROR_NAME, runCacheSave } =
  await import('../../../../.vowen/scripts/cache/save.mts')

function resetMockState() {
  mockState.logs = []
  mockState.errors = []
  mockState.saveCalls = []
  mockState.saveImpl = async () => 1
}

test('isReserveConflict matches only Error instances named ReserveCacheError', () => {
  const conflict = new Error('already reserved')
  conflict.name = RESERVE_CACHE_ERROR_NAME
  assert.equal(isReserveConflict(conflict), true)

  assert.equal(isReserveConflict(new Error('other')), false)
  assert.equal(isReserveConflict({ name: RESERVE_CACHE_ERROR_NAME }), false)
  assert.equal(isReserveConflict(null), false)
  assert.equal(isReserveConflict(RESERVE_CACHE_ERROR_NAME), false)
})

test('runCacheSave returns 1 and logs usage error on invalid arguments', async () => {
  resetMockState()
  const errors: string[] = []
  const code = await runCacheSave(
    ['--path', 'dist', '--key', 'k1', '--restore-key', 'k-'],
    {
      log: () => {},
      logError: msg => errors.push(msg),
    },
  )

  assert.equal(code, 1)
  assert.match(errors[0]!, /--restore-key is a restore-only flag/)
})

test('runCacheSave skips save when ACTIONS_CACHE_MODE denies writes', async () => {
  resetMockState()
  const logs: string[] = []
  let loaded = false

  const code = await withEnv({ ACTIONS_CACHE_MODE: 'read' }, () =>
    runCacheSave(['--path', 'dist', '--key', 'k1'], {
      loadModule: async () => {
        loaded = true
        return {
          restoreCache: async () => undefined,
          saveCache: async () => 1,
        }
      },
      log: msg => logs.push(msg),
      logError: () => {},
    }),
  )

  assert.equal(code, 0)
  assert.equal(loaded, false)
  assert.match(logs[0]!, /Cache save skipped for key 'k1'/)
  assert.match(logs[0]!, /denies writes/)
})

test('runCacheSave treats ReserveCacheError as idempotent success and warns on other errors', async () => {
  resetMockState()
  const conflictLogs: string[] = []
  const conflictCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheSave(['--path', 'dist', '--key', 'k-dup'], {
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => {
          const err = new Error('reserved')
          err.name = RESERVE_CACHE_ERROR_NAME
          throw err
        },
      }),
      log: msg => conflictLogs.push(msg),
      logError: () => {},
    }),
  )
  assert.equal(conflictCode, 0)
  assert.match(conflictLogs[0]!, /Cache already exists for key: k-dup/)

  const warnLogs: string[] = []
  const warnCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheSave(['--path', 'dist', '--key', 'k-err'], {
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => {
          throw new Error('upload timed out')
        },
      }),
      log: msg => warnLogs.push(msg),
      logError: () => {},
    }),
  )
  assert.equal(warnCode, 0)
  assert.match(
    warnLogs[0]!,
    /cache save skipped for key 'k-err' — upload timed out/,
  )
})

test('runCacheSave logs success when saveCache resolves', async () => {
  resetMockState()
  const logs: string[] = []
  const code = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheSave(['--path', 'dist', '--key', 'k-ok'], {
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => 42,
      }),
      log: msg => logs.push(msg),
      logError: () => {},
    }),
  )

  assert.equal(code, 0)
  assert.deepEqual(logs, ['Cache saved with key: k-ok'])
})

test('runCacheSave uses default deps (logger and loadModule) when omitted', async () => {
  resetMockState()
  mockState.saveImpl = async () => 99

  const okCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheSave(['--path', 'dist\nbuild', '--key', 'k-default']),
  )
  assert.equal(okCode, 0)
  assert.deepEqual(mockState.saveCalls, [
    { key: 'k-default', paths: ['dist', 'build'] },
  ])
  assert.deepEqual(mockState.logs, ['Cache saved with key: k-default'])

  const badCode = await runCacheSave(['--key', 'missing-path'])
  assert.equal(badCode, 1)
  assert.match(mockState.errors[0]!, /No cache paths given/)

  hooks.deregister()
})

test('CLI entrypoint runs under isMainModule when invoked via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-save-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const saveScriptPath = fileURLToPath(
    new URL('../../../../.vowen/scripts/cache/save.mts', import.meta.url),
  )
  const modeUrl = new URL(
    '../../../../.vowen/scripts/cache/mode.mts',
    import.meta.url,
  ).href
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const saveUrl = pathToFileURL(${JSON.stringify(saveScriptPath)}).href
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-save-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const RESERVE_CACHE_ERROR_NAME = 'ReserveCacheError'
          export { cacheModeSkipReason } from ${JSON.stringify(modeUrl)}
          export async function restoreCache() { return undefined }
          export async function saveCache() { return 7 }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === saveUrl && specifier === './client.mts') {
      return { shortCircuit: true, url: 'mock:cli-save-client' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      saveScriptPath,
      '--path',
      'dist',
      '--key',
      'cli-save-key',
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ACTIONS_CACHE_MODE: '' },
      timeout: 15_000,
    },
  )
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /Cache saved with key: cli-save-key/)
})
