import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as PrCommitCountModule from '../../../../../../../template/base/universal/.git-hooks/_shared/push/pr-commit-count.mts'

interface SpawnResult {
  error?: Error | undefined
  status: number | null
  stderr?: string
  stdout?: string | undefined
}

interface MockState {
  spawnCalls: Array<{ args: string[]; cmd: string }>
  spawnSyncImpl?:
    | ((cmd: string, args: readonly string[]) => Partial<SpawnResult>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.push.pr-commit-count.test.mocks')
const mockState: MockState = {
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SHARED_DIR = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared',
)
const PR_COMMIT_COUNT_URL = pathToFileURL(
  path.join(SHARED_DIR, 'push/pr-commit-count.mts'),
).href
const RUNTIME_URL = pathToFileURL(path.join(SHARED_DIR, 'runtime.mts')).href
const MOCK_RUNTIME_URL = 'mock:push-pr-commit-count-runtime'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PR_COMMIT_COUNT_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RUNTIME_URL) {
        return { shortCircuit: true, url: MOCK_RUNTIME_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_RUNTIME_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(RUNTIME_URL)}
          const state = globalThis[Symbol.for('vowen.push.pr-commit-count.test.mocks')]
          export const normalizePath = real.normalizePath
          export const errorMessage = real.errorMessage
          export const getDefaultLogger = real.getDefaultLogger
          export const isDebugNs = real.isDebugNs
          export const debugNs = real.debugNs
          export const safeDeleteSync = real.safeDeleteSync
          export const joinAnd = real.joinAnd
          export function spawnSync(cmd, args = [], options = {}) {
            state.spawnCalls.push({ cmd, args: [...args] })
            const result = state.spawnSyncImpl ? state.spawnSyncImpl(cmd, args, options) : {}
            return {
              status: result.status ?? 1,
              stdout: 'stdout' in result ? result.stdout : '',
              stderr: result.stderr ?? '',
              error: result.error,
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { checkPrCommitCount, checkPrCommitSignatures } =
  (await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/pr-commit-count.mts')) as typeof PrCommitCountModule

const LOCAL_SHA = '1111111111111111111111111111111111111111'
const ZERO_SHA = '0000000000000000000000000000000000000000'
const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

test.beforeEach(() => {
  mockState.spawnCalls = []
  mockState.spawnSyncImpl = undefined
})

test('checkPrCommitCount skips non-branch refs and branch deletions', () => {
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/tags/v1.0.0'),
    undefined,
  )
  assert.equal(
    checkPrCommitCount('origin', ZERO_SHA, 'refs/heads/feat'),
    undefined,
  )
  assert.equal(mockState.spawnCalls.length, 0)
})

test('checkPrCommitCount ignores gh failures, malformed JSON, non-arrays, and unmatched PR entries', () => {
  mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '{invalid json' })
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '{"not":"array"}' })
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: JSON.stringify([
      { baseRefName: 'main', headRefName: 'other' },
      { headRefName: 'feat' },
    ]),
  })
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )
})

test('checkPrCommitCount reports uncountable or zero-commit PR branches', () => {
  mockState.spawnSyncImpl = cmd => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    return { status: 1, stdout: undefined }
  }
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    'PR branch feat: cannot count commits above main; fetch origin and retry.',
  )

  mockState.spawnSyncImpl = cmd => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    return { status: 0, stdout: 'not-a-number\n' }
  }
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    'PR branch feat: cannot count commits above main; fetch origin and retry.',
  )

  mockState.spawnSyncImpl = cmd => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    return { status: 0, stdout: '0\n' }
  }
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    'PR branch feat: expected at least one commit above main, found 0.',
  )
})

test('checkPrCommitCount allows single-commit PR without verifying signatures', () => {
  mockState.spawnSyncImpl = cmd => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    return { status: 0, stdout: '1\n' }
  }
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )
  assert.equal(mockState.spawnCalls.length, 2)
})

test('checkPrCommitCount validates multi-commit PR signatures and surfaces errors', () => {
  mockState.spawnSyncImpl = (cmd, args) => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    if (args[0] === 'rev-list' && args[1] === '--count') {
      return { status: 0, stdout: '2\n' }
    }
    if (args[0] === 'rev-list' && args[1] === '--reverse') {
      return { status: 0, stdout: `${SHA_A}\r\n${SHA_B}\r\n` }
    }
    if (args[0] === 'verify-commit') {
      return args[1] === SHA_A ? { status: 0 } : { status: 1 }
    }
    return { status: 1 }
  }

  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    `PR branch feat: commit ${SHA_B.slice(0, 12)} has no valid signature; sign each commit before pushing.`,
  )

  // All multi-commit signatures valid -> returns undefined
  mockState.spawnSyncImpl = (cmd, args) => {
    if (cmd === 'gh') {
      return {
        status: 0,
        stdout: JSON.stringify([{ baseRefName: 'main', headRefName: 'feat' }]),
      }
    }
    if (args[0] === 'rev-list' && args[1] === '--count') {
      return { status: 0, stdout: '2\n' }
    }
    if (args[0] === 'rev-list' && args[1] === '--reverse') {
      return { status: 0, stdout: `${SHA_A}\n${SHA_B}\n` }
    }
    if (args[0] === 'verify-commit') {
      return { status: 0 }
    }
    return { status: 1 }
  }
  assert.equal(
    checkPrCommitCount('origin', LOCAL_SHA, 'refs/heads/feat'),
    undefined,
  )
})

test('checkPrCommitSignatures handles rev-list failures and missing shas', () => {
  assert.equal(
    checkPrCommitSignatures('origin', 'main', LOCAL_SHA, 'feat', 1),
    undefined,
  )

  mockState.spawnSyncImpl = () => ({ status: 1, stdout: undefined })
  assert.equal(
    checkPrCommitSignatures('origin', 'main', LOCAL_SHA, 'feat', 2),
    'PR branch feat: cannot list commits; fetch origin and retry.',
  )

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: `${SHA_A}\n` })
  assert.equal(
    checkPrCommitSignatures('origin', 'main', LOCAL_SHA, 'feat', 2),
    'PR branch feat: cannot list commits; fetch origin and retry.',
  )

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '' })
  assert.equal(
    checkPrCommitSignatures('origin', 'main', LOCAL_SHA, 'feat', 1),
    undefined,
  )
})
