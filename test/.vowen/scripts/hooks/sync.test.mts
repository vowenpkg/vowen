import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface RunMainCall {
  main: unknown
  meta: unknown
}

interface SyncMockState {
  isMainModuleResult: boolean
  isWin32Result: boolean
  runMainCalls: RunMainCall[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.hooksSyncMocks')

const mockState: SyncMockState = {
  isMainModuleResult: true,
  isWin32Result: false,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hooks-sync-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hooksSyncMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:hooks-sync-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hooksSyncMocks')]
          export function isWin32() {
            return state.isWin32Result
          }
        `,
      }
    }
    if (url === 'mock:hooks-sync-is-main-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hooksSyncMocks')]
          export function isMainModule() {
            return state.isMainModuleResult
          }
        `,
      }
    }
    if (url === 'mock:hooks-sync-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hooksSyncMocks')]
          export function runMain(mainFn, meta) {
            state.runMainCalls.push({ main: mainFn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/hooks/sync.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:hooks-sync-child-process' }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:hooks-sync-platform' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:hooks-sync-is-main-module' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:hooks-sync-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/hooks/sync.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.isWin32Result = false
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

test('entrypoint invokes runMain with main and script metadata when main module', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.main, main)
  assert.deepEqual(mockState.runMainCalls[0]!.meta, {
    describe: 'syncs repository and global Claude hooks',
    help: 'Usage: pnpm run hooks:sync',
    json: 'result',
  })
})

test('main runs repo and global sync commands in order and returns 0 on success', async () => {
  resetMocks()
  const exitCode = await main()

  assert.equal(exitCode, 0)
  assert.deepEqual(mockState.spawnCalls, [
    {
      command: 'pnpm',
      args: ['run', 'hooks:repo:sync'],
      options: {
        cwd: REPO_ROOT,
        shell: false,
        stdio: 'inherit',
        throws: false,
      },
    },
    {
      command: 'pnpm',
      args: ['run', 'hooks:global:sync'],
      options: {
        cwd: REPO_ROOT,
        shell: false,
        stdio: 'inherit',
        throws: false,
      },
    },
  ])
})

test('main stops early and returns non-zero exit code when first command fails', async () => {
  resetMocks()
  mockState.isWin32Result = true
  mockState.spawnHandler = async () => ({
    code: 2,
    signal: null,
    stdout: '',
    stderr: '',
  })

  const exitCode = await main()

  assert.equal(exitCode, 2)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'pnpm',
    args: ['run', 'hooks:repo:sync'],
    options: {
      cwd: REPO_ROOT,
      shell: true,
      stdio: 'inherit',
      throws: false,
    },
  })
})

test('main returns exit code from second command when first succeeds and second fails', async () => {
  resetMocks()
  let callIndex = 0
  mockState.spawnHandler = async () => {
    callIndex += 1
    return {
      code: callIndex === 1 ? 0 : 7,
      signal: null,
      stdout: '',
      stderr: '',
    }
  }

  const exitCode = await main()

  assert.equal(exitCode, 7)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1]!.args, ['run', 'hooks:global:sync'])
})

test('CLI entrypoint responds to --describe and runs real main wiring via --import registerHooks', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hooks-sync-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const preloadPath = path.join(tmpDir, 'preload.mjs')
  const recordPath = path.join(tmpDir, 'calls.json')
  writeFileSync(
    preloadPath,
    `
import { writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

const recordPath = ${JSON.stringify(recordPath)}
const calls = []

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function spawn(command, args = [], options = {}) {
            globalThis.__vowenSyncCalls.push({ command, args, cwd: options.cwd })
            return Promise.resolve({ code: 0, signal: null, stdout: '', stderr: '' })
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/hooks/sync.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cli-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

globalThis.__vowenSyncCalls = calls
process.on('beforeExit', () => {
  writeFileSync(recordPath, JSON.stringify(calls))
})
`,
    'utf8',
  )

  const syncScriptPath = path.join(REPO_ROOT, '.vowen/scripts/hooks/sync.mts')
  const preloadUrl = pathToFileURL(preloadPath).href

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, syncScriptPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  assert.match(
    describeResult.stdout,
    /syncs repository and global Claude hooks/u,
  )

  const runResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, syncScriptPath],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0)
  const recordedCalls = JSON.parse(readFileSync(recordPath, 'utf8')) as Array<{
    command: string
    args: string[]
    cwd: string
  }>
  assert.deepEqual(recordedCalls, [
    { command: 'pnpm', args: ['run', 'hooks:repo:sync'], cwd: REPO_ROOT },
    { command: 'pnpm', args: ['run', 'hooks:global:sync'], cwd: REPO_ROOT },
  ])
})
