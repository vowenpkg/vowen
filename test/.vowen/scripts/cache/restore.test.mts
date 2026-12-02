import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface RestoreMockState {
  logs: string[]
  errors: string[]
  restoreCalls: Array<{
    paths: string[]
    primaryKey: string
    restoreKeys: string[] | undefined
  }>
  restoreImpl: (
    paths: string[],
    primaryKey: string,
    restoreKeys?: string[] | undefined,
  ) => Promise<string | undefined>
}

const MOCK_KEY = Symbol.for('vowen.test.cacheRestoreMocks')

const mockState: RestoreMockState = {
  logs: [],
  errors: [],
  restoreCalls: [],
  restoreImpl: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:restore-client') {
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
          const state = globalThis[Symbol.for('vowen.test.cacheRestoreMocks')]
          export { cacheModeSkipReason }
          export async function restoreCache(paths, primaryKey, restoreKeys) {
            state.restoreCalls.push({ paths, primaryKey, restoreKeys })
            return await state.restoreImpl(paths, primaryKey, restoreKeys)
          }
          export async function saveCache() {
            return 1
          }
        `,
      }
    }
    if (url === 'mock:restore-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cacheRestoreMocks')]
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
      context.parentURL?.endsWith('/.vowen/scripts/cache/restore.mts') &&
      specifier === './client.mts'
    ) {
      return { shortCircuit: true, url: 'mock:restore-client' }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cache/cache-cli.mts') &&
      specifier === '../logger/default.mts'
    ) {
      return { shortCircuit: true, url: 'mock:restore-logger' }
    }
    return nextResolve(specifier, context)
  },
})

const { runCacheRestore } =
  await import('../../../../.vowen/scripts/cache/restore.mts')

function resetMockState() {
  mockState.logs = []
  mockState.errors = []
  mockState.restoreCalls = []
  mockState.restoreImpl = async () => undefined
}

test('runCacheRestore returns 1 and logs usage error on invalid argv', async () => {
  resetMockState()
  const errors: string[] = []
  const outputs: string[][] = []

  const code = await runCacheRestore(['--key', 'only-key'], {
    appendOutput: lines => outputs.push([...lines]),
    log: () => {},
    logError: msg => errors.push(msg),
  })

  assert.equal(code, 1)
  assert.equal(outputs.length, 0)
  assert.match(errors[0]!, /No cache paths given/)
})

test('runCacheRestore skips restore and emits miss outputs when ACTIONS_CACHE_MODE denies reads', async () => {
  resetMockState()
  const logs: string[] = []
  const outputs: string[][] = []
  let loaded = false

  const code = await withEnv({ ACTIONS_CACHE_MODE: 'write-only' }, () =>
    runCacheRestore(['--path', 'dist', '--key', 'my-key'], {
      appendOutput: lines => outputs.push([...lines]),
      loadModule: async () => {
        loaded = true
        return {
          restoreCache: async () => 'my-key',
          saveCache: async () => 1,
        }
      },
      log: msg => logs.push(msg),
      logError: () => {},
    }),
  )

  assert.equal(code, 0)
  assert.equal(loaded, false)
  assert.match(logs[0]!, /Cache restore skipped for key 'my-key'/)
  assert.match(logs[0]!, /denies reads/)
  assert.deepEqual(outputs, [
    ['cache-primary-key=my-key', 'cache-matched-key=', 'cache-hit=false'],
  ])
})

test('runCacheRestore warns, emits miss outputs, and returns 0 when restoreCache throws', async () => {
  resetMockState()
  const logs: string[] = []
  const outputs: string[][] = []

  const code = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(
      ['--path', 'dist', '--key', 'my-key', '--restore-key', 'my-'],
      {
        appendOutput: lines => outputs.push([...lines]),
        loadModule: async () => ({
          restoreCache: async () => {
            throw new Error('service unreachable')
          },
          saveCache: async () => 1,
        }),
        log: msg => logs.push(msg),
        logError: () => {},
      },
    ),
  )

  assert.equal(code, 0)
  assert.match(
    logs[0]!,
    /cache restore skipped for key 'my-key' — service unreachable/,
  )
  assert.deepEqual(outputs, [
    ['cache-primary-key=my-key', 'cache-matched-key=', 'cache-hit=false'],
  ])
})

test('runCacheRestore handles cache miss with and without --fail-on-miss', async () => {
  resetMockState()
  const missLogs: string[] = []
  const missErrors: string[] = []
  const missOutputs: string[][] = []

  const softCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(['--path', 'dist', '--key', 'k1'], {
      appendOutput: lines => missOutputs.push([...lines]),
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => 1,
      }),
      log: msg => missLogs.push(msg),
      logError: msg => missErrors.push(msg),
    }),
  )
  assert.equal(softCode, 0)
  assert.deepEqual(missLogs, ['Cache not found for key: k1'])
  assert.deepEqual(missErrors, [])
  assert.deepEqual(missOutputs, [
    ['cache-primary-key=k1', 'cache-matched-key=', 'cache-hit=false'],
  ])

  const failLogs: string[] = []
  const failErrors: string[] = []
  const failOutputs: string[][] = []

  const failCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(['--path', 'dist', '--key', 'k1', '--fail-on-miss'], {
      appendOutput: lines => failOutputs.push([...lines]),
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => 1,
      }),
      log: msg => failLogs.push(msg),
      logError: msg => failErrors.push(msg),
    }),
  )
  assert.equal(failCode, 1)
  assert.deepEqual(failLogs, ['Cache not found for key: k1'])
  assert.match(failErrors[0]!, /cache miss with --fail-on-miss set/)
  assert.deepEqual(failOutputs, [
    ['cache-primary-key=k1', 'cache-matched-key=', 'cache-hit=false'],
  ])
})

test('runCacheRestore distinguishes exact hit from restore-key prefix hit', async () => {
  resetMockState()
  const exactLogs: string[] = []
  const exactOutputs: string[][] = []

  const exactCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(['--path', 'dist', '--key', 'Key-A'], {
      appendOutput: lines => exactOutputs.push([...lines]),
      loadModule: async () => ({
        restoreCache: async () => 'key-a',
        saveCache: async () => 1,
      }),
      log: msg => exactLogs.push(msg),
      logError: () => {},
    }),
  )
  assert.equal(exactCode, 0)
  assert.deepEqual(exactLogs, ['Cache restored from key: key-a'])
  assert.deepEqual(exactOutputs, [
    ['cache-primary-key=Key-A', 'cache-matched-key=key-a', 'cache-hit=true'],
  ])

  const prefixLogs: string[] = []
  const prefixOutputs: string[][] = []

  const prefixCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(
      ['--path', 'dist', '--key', 'Key-A', '--restore-key', 'Key-'],
      {
        appendOutput: lines => prefixOutputs.push([...lines]),
        loadModule: async () => ({
          restoreCache: async () => 'Key-older',
          saveCache: async () => 1,
        }),
        log: msg => prefixLogs.push(msg),
        logError: () => {},
      },
    ),
  )
  assert.equal(prefixCode, 0)
  assert.deepEqual(prefixLogs, [
    'Cache restored from key: Key-older (restore-key prefix match)',
  ])
  assert.deepEqual(prefixOutputs, [
    [
      'cache-primary-key=Key-A',
      'cache-matched-key=Key-older',
      'cache-hit=false',
    ],
  ])
})

test('runCacheRestore uses default deps (logger, GITHUB_OUTPUT, loadModule) when omitted', async t => {
  resetMockState()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-restore-test-'))
  const outputPath = path.join(dir, 'github-output.txt')
  const prevOutput = process.env['GITHUB_OUTPUT']
  process.env['GITHUB_OUTPUT'] = outputPath
  t.after(() => {
    if (prevOutput === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prevOutput
    }
    rmSync(dir, { recursive: true, force: true })
  })

  mockState.restoreImpl = async () => 'restored-key'
  const okCode = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    runCacheRestore(['--path', 'node_modules', '--key', 'restored-key']),
  )
  assert.equal(okCode, 0)
  assert.equal(mockState.restoreCalls.length, 1)
  assert.deepEqual(mockState.restoreCalls[0], {
    paths: ['node_modules'],
    primaryKey: 'restored-key',
    restoreKeys: [],
  })
  assert.deepEqual(mockState.logs, ['Cache restored from key: restored-key'])
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'cache-primary-key=restored-key\ncache-matched-key=restored-key\ncache-hit=true\n',
  )

  const errCode = await runCacheRestore(['--unknown-flag'])
  assert.equal(errCode, 1)
  assert.match(mockState.errors[0]!, /Unrecognized arguments/)

  hooks.deregister()
})

test('CLI entrypoint runs under isMainModule when invoked via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-restore-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const restoreScriptPath = fileURLToPath(
    new URL('../../../../.vowen/scripts/cache/restore.mts', import.meta.url),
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
const restoreUrl = pathToFileURL(${JSON.stringify(restoreScriptPath)}).href
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-restore-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export { cacheModeSkipReason } from ${JSON.stringify(modeUrl)}
          export async function restoreCache() { return 'cli-key' }
          export async function saveCache() { return 1 }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === restoreUrl && specifier === './client.mts') {
      return { shortCircuit: true, url: 'mock:cli-restore-client' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const outputPath = path.join(dir, 'github-output.txt')
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      restoreScriptPath,
      '--path',
      'dist',
      '--key',
      'cli-key',
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        ACTIONS_CACHE_MODE: '',
        GITHUB_OUTPUT: outputPath,
      },
      timeout: 15_000,
    },
  )
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /Cache restored from key: cli-key/)
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'cache-primary-key=cli-key\ncache-matched-key=cli-key\ncache-hit=true\n',
  )
})
