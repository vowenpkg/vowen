import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as UpdateModule from '../../../../.vowen/scripts/lockstep/update.mts'
import type { ChainStepResult } from '../../../../.vowen/scripts/weekly-update/deterministic-chain.mts'

interface SpawnCall {
  args: readonly string[]
  cmd: string
  options: Record<string, unknown>
}

interface MockState {
  bumpResult: ChainStepResult
  spawnCalls: SpawnCall[]
  spawnCode: number
}

const MOCK_KEY = Symbol.for('vowen.lockstep.update.test.mocks')
const mockState: MockState = {
  bumpResult: { name: 'bump-lockstep', ok: true, summary: 'updated' },
  spawnCalls: [],
  spawnCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const UPDATE_PATH = path.join(SCRIPTS_DIR, 'lockstep/update.mts')
const UPDATE_URL = pathToFileURL(UPDATE_PATH).href

const MOCK_SPAWN_URL = 'mock:lockstep-update-spawn?update-test=1'
const MOCK_CHAIN_URL = 'mock:lockstep-update-chain?update-test=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_SPAWN_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.update.test.mocks')]
export async function spawn(cmd, args = [], options = {}) {
  state.spawnCalls.push({ cmd, args: [...args], options })
  return { code: state.spawnCode, signal: null, stdout: '', stderr: '' }
}
`,
  ],
  [
    MOCK_CHAIN_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.update.test.mocks')]
export async function bumpLockstep() {
  return state.bumpResult
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === UPDATE_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_SPAWN_URL }
      }
      if (specifier === '../weekly-update/deterministic-chain.mts') {
        return { shortCircuit: true, url: MOCK_CHAIN_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = (await import(UPDATE_URL)) as typeof UpdateModule

function resetState(t: test.TestContext): void {
  mockState.bumpResult = { name: 'bump-lockstep', ok: true, summary: 'updated' }
  mockState.spawnCalls = []
  mockState.spawnCode = 0
  t.after(() => {
    mockState.bumpResult = {
      name: 'bump-lockstep',
      ok: true,
      summary: 'updated',
    }
    mockState.spawnCalls = []
    mockState.spawnCode = 0
  })
}

test('main returns 1 without spawning lockstep check when bumpLockstep fails', async t => {
  resetState(t)
  mockState.bumpResult = { name: 'bump-lockstep', ok: false, summary: 'failed' }

  const exitCode = await main()
  assert.equal(exitCode, 1)
  assert.equal(mockState.spawnCalls.length, 0)
})

test('main runs pnpm run lockstep and returns its exit code when bumpLockstep succeeds', async t => {
  resetState(t)
  mockState.spawnCode = 0

  assert.equal(await main(), 0)
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: ['run', 'lockstep'],
      cmd: 'pnpm',
      options: {
        shell: process.platform === 'win32',
        stdio: 'inherit',
        throws: false,
      },
    },
  ])

  mockState.spawnCalls = []
  mockState.spawnCode = 2
  assert.equal(await main(), 2)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('CLI entrypoint handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-update-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const spawnMockPath = path.join(dir, 'spawn-mock.mjs')
  const chainMockPath = path.join(dir, 'chain-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    spawnMockPath,
    `export async function spawn(cmd, args) {
  process.stdout.write(JSON.stringify({ cmd, args }) + '\\n')
  return { code: Number(process.env.MOCK_SPAWN_CODE ?? '0'), signal: null, stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    chainMockPath,
    `export async function bumpLockstep() {
  return { name: 'bump-lockstep', ok: process.env.MOCK_BUMP_OK !== '0', summary: 'mock' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(UPDATE_URL)}
const spawnUrl = ${JSON.stringify(pathToFileURL(spawnMockPath).href)}
const chainUrl = ${JSON.stringify(pathToFileURL(chainMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: spawnUrl }
      }
      if (specifier === '../weekly-update/deterministic-chain.mts') {
        return { shortCircuit: true, url: chainUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, UPDATE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'update.mts')
  assert.match(manifest.description, /lockstep/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, UPDATE_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run lockstep:update/)

  const okRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, UPDATE_PATH],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout), {
    args: ['run', 'lockstep'],
    cmd: 'pnpm',
  })

  const failRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, UPDATE_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_BUMP_OK: '0' },
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
})

test.after(() => {
  hooks.deregister()
})
