import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { QuiescenceSignal } from '../../../../.vowen/scripts/git/quiescence.mts'

interface WorktreeProbesMockState {
  awaitQuiescence?:
    | ((cwd: string) => Promise<QuiescenceSignal | undefined>)
    | undefined
  isWin32?: (() => boolean) | undefined
  logs: Array<{ level: 'info' | 'warn'; message: string }>
  readQuiescenceCalls: string[]
  readQuiescenceSignal?: ((cwd: string) => QuiescenceSignal) | undefined
  safeDeleteCalls: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnImpl?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<unknown>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.worktree-probes.test.mocks')
const mockState: WorktreeProbesMockState = {
  logs: [],
  readQuiescenceCalls: [],
  safeDeleteCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'doctor/worktree-probes.mts'),
).href
const MOCK_QUERY = '?worktree-probes-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('constants/platform.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('constants/platform.mts')}'
const state = globalThis[Symbol.for('vowen.worktree-probes.test.mocks')]
export function isWin32() {
  return state.isWin32 ? state.isWin32() : real.isWin32()
}
`,
  ],
  [
    `${scriptUrl('fs/safe.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.worktree-probes.test.mocks')]
export async function safeDelete(target) {
  state.safeDeleteCalls.push(String(target))
}
`,
  ],
  [
    `${scriptUrl('logger/default.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.worktree-probes.test.mocks')]
const logger = {
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
}
export function getDefaultLogger() {
  return logger
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/child-process.mts')}'
const state = globalThis[Symbol.for('vowen.worktree-probes.test.mocks')]
export const isSpawnError = real.isSpawnError
export async function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  if (state.spawnImpl) {
    return state.spawnImpl(command, args, options)
  }
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`,
  ],
  [
    `${scriptUrl('git/quiescence.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('git/quiescence.mts')}'
const state = globalThis[Symbol.for('vowen.worktree-probes.test.mocks')]
export const isRepoQuiescent = real.isRepoQuiescent
export function readQuiescenceSignal(cwd) {
  state.readQuiescenceCalls.push(cwd)
  return state.readQuiescenceSignal
    ? state.readQuiescenceSignal(cwd)
    : { head: 'abc123456789', originMain: 'abc123456789', trackedDirty: 0, indexLocked: false }
}
export async function awaitQuiescence(cwd) {
  return state.awaitQuiescence ? state.awaitQuiescence(cwd) : undefined
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockedUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPER_SOURCES.has(mockedUrl)) {
        return { ...resolved, url: mockedUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { readyToLand, runWorktreeProbes } =
  await import('../../../../.vowen/scripts/doctor/worktree-probes.mts')

function resetMocks(): void {
  mockState.awaitQuiescence = undefined
  mockState.isWin32 = undefined
  mockState.logs.length = 0
  mockState.readQuiescenceCalls.length = 0
  mockState.readQuiescenceSignal = undefined
  mockState.safeDeleteCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnImpl = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wt-probes-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('runWorktreeProbes returns empty findings when node_modules is absent, real dir, or internal symlink', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  // Missing node_modules and no .git
  assert.deepEqual(await runWorktreeProbes({ cwd: dir, doFix: false }), [])
  assert.equal(mockState.readQuiescenceCalls.length, 0)

  // Regular node_modules directory
  const nm = path.join(dir, 'node_modules')
  mkdirSync(nm)
  assert.deepEqual(await runWorktreeProbes({ cwd: dir, doFix: false }), [])

  // Internal symlink inside repo
  rmSync(nm, { recursive: true, force: true })
  const internalTarget = path.join(dir, '.internal-nm')
  mkdirSync(internalTarget)
  symlinkSync('.internal-nm', nm)
  assert.deepEqual(await runWorktreeProbes({ cwd: dir, doFix: false }), [])
})

test('runWorktreeProbes reports foreign node_modules symlink when doFix is false', async t => {
  resetMocks()
  const root = makeTempDir(t)
  const repoDir = path.join(root, 'worktree')
  const foreignTarget = path.join(root, 'other-repo', 'node_modules')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(foreignTarget, { recursive: true })
  symlinkSync(foreignTarget, path.join(repoDir, 'node_modules'))

  const findings = await runWorktreeProbes({ cwd: repoDir, doFix: false })
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.fixable, true)
  assert.equal(findings[0]!.where, path.join(repoDir, 'node_modules'))
  assert.match(
    findings[0]!.saw,
    new RegExp(foreignTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  )
  assert.equal(mockState.safeDeleteCalls.length, 0)
  assert.equal(mockState.spawnCalls.length, 0)
})

test('runWorktreeProbes fixes foreign node_modules symlink on doFix=true and succeeds', async t => {
  resetMocks()
  mockState.isWin32 = () => false
  const root = makeTempDir(t)
  const repoDir = path.join(root, 'worktree')
  const foreignTarget = path.join(root, 'other-repo', 'node_modules')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(foreignTarget, { recursive: true })
  const nmPath = path.join(repoDir, 'node_modules')
  symlinkSync(foreignTarget, nmPath)

  const findings = await runWorktreeProbes({ cwd: repoDir, doFix: true })
  assert.deepEqual(findings, [])
  assert.deepEqual(mockState.safeDeleteCalls, [nmPath])
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'pnpm',
    args: ['install', '--frozen-lockfile'],
    options: { cwd: repoDir, shell: false, stdioString: true },
  })
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'info')
  assert.match(
    mockState.logs[0]!.message,
    /removed foreign node_modules symlink/,
  )
})

test('runWorktreeProbes reports reinstall failure for spawn errors and generic errors', async t => {
  resetMocks()
  mockState.isWin32 = () => true
  const root = makeTempDir(t)
  const repoDir = path.join(root, 'worktree')
  const foreignTarget = path.join(root, 'other-repo', 'node_modules')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(foreignTarget, { recursive: true })
  symlinkSync(foreignTarget, path.join(repoDir, 'node_modules'))

  // SpawnError with stderr + stdout
  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('pnpm failed'), {
      code: 1,
      stderr: 'ERR_PNPM_LOCKFILE',
      stdout: 'out details',
    })
  }
  const spawnFail = await runWorktreeProbes({ cwd: repoDir, doFix: true })
  assert.equal(spawnFail.length, 1)
  assert.equal(spawnFail[0]!.fixable, false)
  assert.match(spawnFail[0]!.saw, /pnpm exited non-zero:/)
  assert.match(spawnFail[0]!.saw, /ERR_PNPM_LOCKFILE/)
  assert.match(spawnFail[0]!.saw, /out details/)

  // SpawnError with undefined stderr + stdout
  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('pnpm failed empty'), {
      code: 2,
    })
  }
  const emptySpawnFail = await runWorktreeProbes({ cwd: repoDir, doFix: true })
  assert.equal(emptySpawnFail.length, 1)
  assert.match(emptySpawnFail[0]!.saw, /pnpm exited non-zero:/)

  // Non-spawn error
  mockState.spawnImpl = async () => {
    throw new Error('unexpected failure')
  }
  const genericFail = await runWorktreeProbes({ cwd: repoDir, doFix: true })
  assert.equal(genericFail.length, 1)
  assert.equal(genericFail[0]!.saw, 'unexpected failure')
})

test('runWorktreeProbes checks quiescence when .git exists and reports dirty/locked states', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, '.git'))

  // Clean & unlocked
  mockState.readQuiescenceSignal = () => ({
    head: 'abc',
    originMain: 'abc',
    trackedDirty: 0,
    indexLocked: false,
  })
  assert.deepEqual(await runWorktreeProbes({ cwd: dir, doFix: false }), [])
  assert.deepEqual(mockState.readQuiescenceCalls, [dir])

  // Tracked dirty only
  mockState.readQuiescenceSignal = () => ({
    head: 'abc',
    originMain: 'abc',
    trackedDirty: 3,
    indexLocked: false,
  })
  const dirtyFindings = await runWorktreeProbes({ cwd: dir, doFix: false })
  assert.equal(dirtyFindings.length, 1)
  assert.equal(dirtyFindings[0]!.fixable, false)
  assert.equal(dirtyFindings[0]!.where, dir)
  assert.equal(dirtyFindings[0]!.saw, 'repo not quiescent (3 tracked-dirty)')

  // Tracked dirty + index.lock held
  mockState.readQuiescenceSignal = () => ({
    head: 'abc',
    originMain: 'abc',
    trackedDirty: 1,
    indexLocked: true,
  })
  const lockedFindings = await runWorktreeProbes({ cwd: dir, doFix: false })
  assert.equal(lockedFindings.length, 1)
  assert.equal(
    lockedFindings[0]!.saw,
    'repo not quiescent (1 tracked-dirty / index.lock held)',
  )
})

test('readyToLand handles absent flag, settled head, empty head, and timeout', async () => {
  resetMocks()
  assert.equal(await readyToLand(['--fix'], '/tmp/repo'), true)
  assert.equal(mockState.logs.length, 0)

  mockState.awaitQuiescence = async () => ({
    head: '0123456789abcdef',
    originMain: '0123456789abcdef',
    trackedDirty: 0,
    indexLocked: false,
  })
  assert.equal(await readyToLand(['--await-quiescent'], '/tmp/repo'), true)
  assert.equal(mockState.logs[0]!.level, 'info')
  assert.match(mockState.logs[0]!.message, /stable HEAD 0123456789ab\)/)

  mockState.logs.length = 0
  mockState.awaitQuiescence = async () => ({
    head: '',
    originMain: '',
    trackedDirty: 0,
    indexLocked: false,
  })
  assert.equal(await readyToLand(['--await-quiescent'], '/tmp/repo'), true)
  assert.match(mockState.logs[0]!.message, /stable HEAD <none>\)/)

  mockState.logs.length = 0
  mockState.awaitQuiescence = async () => undefined
  assert.equal(await readyToLand(['--await-quiescent'], '/tmp/repo'), false)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /did not reach a stable/)
})
