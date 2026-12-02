import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type * as StagedGatesModule from '../../../../../../template/base/universal/.git-hooks/_shared/staged-gates.mts'

interface SpawnResult {
  error?: (Error & { code?: string | undefined }) | undefined
  signal?: string | null | undefined
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface MockState {
  gitImpl: ((...args: string[]) => string) | undefined
  gitLinesImpl: ((...args: string[]) => string[]) | undefined
  gitWithInputImpl:
    | ((
        args: readonly string[],
        stdin: string,
      ) => { status: number | undefined; stdout: string })
    | undefined
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnImpl:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => SpawnResult)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.staged-gates.test.mocks')
const mockState: MockState = {
  gitImpl: undefined,
  gitLinesImpl: undefined,
  gitWithInputImpl: undefined,
  spawnCalls: [],
  spawnImpl: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const STAGED_GATES_URL = new URL(
  '../../../../../../template/base/universal/.git-hooks/_shared/staged-gates.mts',
  import.meta.url,
).href
const RUNTIME_URL = new URL(
  '../../../../../../template/base/universal/.git-hooks/_shared/runtime.mts',
  import.meta.url,
).href

const MOCK_RUNTIME_URL = 'mock:staged-gates-runtime?v=1'
const MOCK_GIT_URL = 'mock:staged-gates-git?v=1'

const MOCK_SOURCES = new Map<string, string>([
  [
    MOCK_RUNTIME_URL,
    `
import * as real from '${RUNTIME_URL}'
const state = globalThis[Symbol.for('vowen.staged-gates.test.mocks')]
export const normalizePath = real.normalizePath
export const errorMessage = real.errorMessage
export const getDefaultLogger = real.getDefaultLogger
export const isDebugNs = real.isDebugNs
export const debugNs = real.debugNs
export const safeDeleteSync = real.safeDeleteSync
export const joinAnd = real.joinAnd
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  if (state.spawnImpl) {
    return state.spawnImpl(command, args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  ],
  [
    MOCK_GIT_URL,
    `
const state = globalThis[Symbol.for('vowen.staged-gates.test.mocks')]
export const git = (...args) => (state.gitImpl ? state.gitImpl(...args) : '')
export const gitOrThrow = (...args) => (state.gitImpl ? state.gitImpl(...args) : '')
export const gitLines = (...args) => (state.gitLinesImpl ? state.gitLinesImpl(...args) : [])
export const gitWithInput = (args, stdin) =>
  state.gitWithInputImpl ? state.gitWithInputImpl(args, stdin) : { status: 1, stdout: '' }
`,
  ],
])

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STAGED_GATES_URL) {
      if (specifier === './runtime.mts') {
        return { shortCircuit: true, url: MOCK_RUNTIME_URL }
      }
      if (specifier === './git.mts') {
        return { shortCircuit: true, url: MOCK_GIT_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  catastrophicDeletionFromCounts,
  catastrophicDeletionReason,
  checkOxlintRuleWiringStaged,
  mergeInProgress,
  runStagedTestsReminder,
  stagedIndexIsEmpty,
} = (await import(STAGED_GATES_URL)) as typeof StagedGatesModule

function setupRepoDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-staged-gates-'))
  t.after(() => {
    mockState.gitImpl = undefined
    mockState.gitLinesImpl = undefined
    mockState.gitWithInputImpl = undefined
    mockState.spawnCalls = []
    mockState.spawnImpl = undefined
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function captureStderr(t: test.TestContext): string[] {
  const chunks: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : chunk.toString())
    return true
  }) as typeof process.stderr.write
  t.after(() => {
    process.stderr.write = original
  })
  return chunks
}

test('checkOxlintRuleWiringStaged returns undefined when no wiring file or generator exists', t => {
  const repo = setupRepoDir(t)
  assert.equal(checkOxlintRuleWiringStaged(['src/index.mts'], repo), undefined)
  assert.equal(
    checkOxlintRuleWiringStaged(['.config/oxlintrc.json'], repo),
    undefined,
  )
  assert.equal(mockState.spawnCalls.length, 0)
})

test('checkOxlintRuleWiringStaged handles spawn error, pass, and drift messages', t => {
  const repo = setupRepoDir(t)
  const genDir = path.join(repo, '.vowen/scripts/sync')
  mkdirSync(genDir, { recursive: true })
  writeFileSync(path.join(genDir, 'oxlint-rules.mts'), '')

  mockState.spawnImpl = () => ({ error: new Error('ENOENT'), status: null })
  assert.equal(
    checkOxlintRuleWiringStaged(['.config/oxlint-plugin/rules/a.mts'], repo),
    undefined,
  )

  mockState.spawnImpl = () => ({ status: 0, stdout: '', stderr: '' })
  assert.equal(
    checkOxlintRuleWiringStaged(
      ['template/.config/oxlint-plugin/index.mts'],
      repo,
    ),
    undefined,
  )

  mockState.spawnImpl = () => ({
    status: 1,
    stderr: '  stderr drift  ',
    stdout: '',
  })
  assert.equal(
    checkOxlintRuleWiringStaged(
      ['template/.config/oxlint-plugin/test/a.test.mts'],
      repo,
    ),
    'stderr drift',
  )

  mockState.spawnImpl = () => ({
    status: 1,
    stderr: '',
    stdout: '  stdout drift  ',
  })
  assert.equal(
    checkOxlintRuleWiringStaged(['.config/oxlintrc.json'], repo),
    'stdout drift',
  )

  mockState.spawnImpl = () => ({ status: 2 })
  assert.equal(
    checkOxlintRuleWiringStaged(['.config/oxlintrc.json'], repo),
    'sync-oxlint-rules --check reported drift.',
  )
})

test('runStagedTestsReminder handles non-testable files, missing runner, timeouts, pass, and failures', t => {
  const repo = setupRepoDir(t)
  const stderrChunks = captureStderr(t)

  assert.equal(
    runStagedTestsReminder(['README.md', 'package.json'], repo),
    undefined,
  )
  assert.equal(runStagedTestsReminder(['src/app.mts'], repo), undefined)

  const runnerDir = path.join(repo, '.vowen/scripts')
  mkdirSync(runnerDir, { recursive: true })
  writeFileSync(path.join(runnerDir, 'test.mts'), '')

  // Default timeout argument + passing run
  mockState.spawnImpl = () => ({ status: 0, stdout: '', stderr: '' })
  assert.equal(runStagedTestsReminder(['src/app.mts'], repo), undefined)
  assert.equal(mockState.spawnCalls[0]?.options['timeout'], 60_000)

  // Timeout via SIGKILL
  mockState.spawnImpl = () => ({ signal: 'SIGKILL', status: null })
  assert.equal(runStagedTestsReminder(['src/app.mts'], repo, 5000), undefined)
  assert.ok(stderrChunks.some(c => c.includes('skipped after 5s budget')))

  // Timeout via ETIMEDOUT error
  const timeoutErr = Object.assign(new Error('timed out'), {
    code: 'ETIMEDOUT',
  })
  mockState.spawnImpl = () => ({ error: timeoutErr, status: null })
  assert.equal(runStagedTestsReminder(['src/app.tsx'], repo, 2000), undefined)

  // Non-timeout spawn error fails open
  mockState.spawnImpl = () => ({ error: new Error('ENOENT'), status: null })
  assert.equal(runStagedTestsReminder(['src/app.cjs'], repo, 1000), undefined)

  // Clean non-zero exits surface stdout, stderr, or fallback message
  mockState.spawnImpl = () => ({
    status: 1,
    stdout: ' failing test ',
    stderr: '',
  })
  assert.equal(
    runStagedTestsReminder(['src/app.js'], repo, 1000),
    'failing test',
  )

  mockState.spawnImpl = () => ({
    status: 1,
    stdout: '',
    stderr: ' stderr fail ',
  })
  assert.equal(
    runStagedTestsReminder(['src/app.js'], repo, 1000),
    'stderr fail',
  )

  mockState.spawnImpl = () => ({ status: 1 })
  assert.equal(
    runStagedTestsReminder(['src/app.js'], repo, 1000),
    'vitest related reported failing tests for the staged delta.',
  )
})

test('catastrophicDeletionFromCounts checks floor and ratio thresholds', () => {
  assert.equal(
    catastrophicDeletionFromCounts(50, 1000),
    '50 files staged for deletion (≥ 50)',
  )
  assert.equal(
    catastrophicDeletionFromCounts(4, 5),
    '4 of 5 tracked files staged for deletion (> 75%)',
  )
  assert.equal(
    catastrophicDeletionFromCounts(1, 0),
    '1 of 0 tracked files staged for deletion (> 75%)',
  )
  assert.equal(catastrophicDeletionFromCounts(0, 0), undefined)
  assert.equal(catastrophicDeletionFromCounts(3, 4), undefined)
})

test('catastrophicDeletionReason distinguishes benign untracking from clobberish deletions', t => {
  const repo = setupRepoDir(t)
  writeFileSync(path.join(repo, 'ignored.log'), 'keep')

  // No staged deletions
  mockState.gitLinesImpl = () => []
  assert.equal(catastrophicDeletionReason(), undefined)

  // Only benign untracked ignored file
  mockState.gitLinesImpl = (...args) =>
    args[0] === 'diff' ? ['ignored.log'] : ['ignored.log']
  mockState.gitWithInputImpl = () => ({ status: 0, stdout: 'ignored.log\n' })
  mockState.gitImpl = () => repo
  assert.equal(catastrophicDeletionReason(), undefined)

  // Clobberish deletions (missing from disk) exceed ratio
  mockState.gitLinesImpl = (...args) =>
    args[0] === 'diff'
      ? ['ignored.log', 'a.mts', 'b.mts', 'c.mts', 'd.mts']
      : ['ignored.log', 'a.mts', 'b.mts', 'c.mts', 'd.mts']
  assert.equal(
    catastrophicDeletionReason(),
    '4 of 5 tracked files staged for deletion (> 75%)',
  )
})

test('mergeInProgress detects MERGE_HEAD / CHERRY_PICK_HEAD / REVERT_HEAD markers', t => {
  const repo = setupRepoDir(t)
  const cherryPickPath = path.join(repo, 'CHERRY_PICK_HEAD')

  mockState.gitImpl = (...args) =>
    args[2] === 'CHERRY_PICK_HEAD' ? cherryPickPath : path.join(repo, args[2]!)
  assert.equal(mergeInProgress(), false)

  writeFileSync(cherryPickPath, 'deadbeef\n')
  assert.equal(mergeInProgress(), true)

  mockState.gitImpl = () => ''
  assert.equal(mergeInProgress(), false)
})

test('stagedIndexIsEmpty checks git diff --cached --quiet status', t => {
  setupRepoDir(t)
  mockState.spawnImpl = () => ({ status: 0 })
  assert.equal(stagedIndexIsEmpty(), true)

  mockState.spawnImpl = () => ({ status: 1 })
  assert.equal(stagedIndexIsEmpty(), false)

  mockState.spawnImpl = () => ({ status: 128 })
  assert.equal(stagedIndexIsEmpty(), false)
})
