import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as RangeModule from '../../../../../../../template/base/universal/.git-hooks/_shared/push/range.mts'

interface SpawnResult {
  error?: Error | undefined
  status: number | null
  stderr: string
  stdout: string
}

interface LogEntry {
  level: 'debug' | 'error' | 'fail' | 'info' | 'substep' | 'success' | 'warn'
  message: string
}

interface MockState {
  logs: LogEntry[]
  spawnCalls: Array<{ args: string[]; cmd: string }>
  spawnSyncImpl?:
    | ((cmd: string, args: readonly string[]) => Partial<SpawnResult>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.push.range.test.mocks')
const mockState: MockState = {
  logs: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SHARED_DIR = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared',
)
const RANGE_URL = pathToFileURL(path.join(SHARED_DIR, 'push/range.mts')).href
const GIT_URL = pathToFileURL(path.join(SHARED_DIR, 'git.mts')).href
const RUNTIME_URL = pathToFileURL(path.join(SHARED_DIR, 'runtime.mts')).href
const CHECK_OUTPUT_URL = pathToFileURL(
  path.join(SHARED_DIR, 'check-output.mts'),
).href
const MOCK_RUNTIME_URL = 'mock:push-range-runtime'
const MOCK_CHECK_OUTPUT_URL = 'mock:push-range-check-output'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RANGE_URL || context.parentURL === GIT_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RUNTIME_URL) {
        return { shortCircuit: true, url: MOCK_RUNTIME_URL }
      }
      if (resolved.url === CHECK_OUTPUT_URL) {
        return { shortCircuit: true, url: MOCK_CHECK_OUTPUT_URL }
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
          import { format } from 'node:util'
          const state = globalThis[Symbol.for('vowen.push.range.test.mocks')]
          export const normalizePath = real.normalizePath
          export const errorMessage = real.errorMessage
          export const isDebugNs = real.isDebugNs
          export const debugNs = real.debugNs
          export const safeDeleteSync = real.safeDeleteSync
          export const joinAnd = real.joinAnd
          export function spawnSync(cmd, args = [], options = {}) {
            state.spawnCalls.push({ cmd, args: [...args] })
            const result = state.spawnSyncImpl ? state.spawnSyncImpl(cmd, args, options) : {}
            return {
              status: result.status ?? 1,
              stdout: result.stdout ?? '',
              stderr: result.stderr ?? '',
              error: result.error,
            }
          }
          const logger = {
            debug: (...args) => state.logs.push({ level: 'debug', message: format(...args) }),
            error: (...args) => state.logs.push({ level: 'error', message: format(...args) }),
            fail: (...args) => state.logs.push({ level: 'fail', message: format(...args) }),
            info: (...args) => state.logs.push({ level: 'info', message: format(...args) }),
            substep: (...args) => state.logs.push({ level: 'substep', message: format(...args) }),
            success: (...args) => state.logs.push({ level: 'success', message: format(...args) }),
            warn: (...args) => state.logs.push({ level: 'warn', message: format(...args) }),
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === MOCK_CHECK_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.push.range.test.mocks')]
          export function debugCheck(...args) {
            state.logs.push({ level: 'debug', message: args.map(String).join(' ') })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { ZERO_SHA, computeRange } =
  (await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/range.mts')) as typeof RangeModule

const LOCAL_SHA = '1111111111111111111111111111111111111111'
const REMOTE_SHA = '2222222222222222222222222222222222222222'

test.beforeEach(() => {
  mockState.logs = []
  mockState.spawnCalls = []
  mockState.spawnSyncImpl = undefined
})

test('computeRange skips tags and branch deletions', () => {
  assert.equal(
    computeRange('origin', 'refs/tags/v1.0.0', LOCAL_SHA, ZERO_SHA),
    undefined,
  )
  assert.deepEqual(mockState.logs, [
    { level: 'debug', message: 'Skipping tag push: refs/tags/v1.0.0' },
  ])
  assert.equal(mockState.spawnCalls.length, 0)

  assert.equal(
    computeRange('origin', 'refs/heads/feature', ZERO_SHA, REMOTE_SHA),
    undefined,
  )
  assert.equal(mockState.spawnCalls.length, 0)
})

test('computeRange resolves new branch via symbolic-ref when available', () => {
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'symbolic-ref' && args[1] === 'refs/remotes/origin/HEAD') {
      return { status: 0, stdout: 'refs/remotes/origin/develop\n' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'origin/develop') {
      return { status: 0, stdout: REMOTE_SHA }
    }
    return { status: 1 }
  }

  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, ZERO_SHA),
    `origin/develop..${LOCAL_SHA}`,
  )
  assert.equal(mockState.logs.length, 0)
})

test('computeRange falls back to main, master, or localSha when symbolic-ref is unset on new branch', () => {
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'rev-parse' && args[1] === 'origin/main') {
      return { status: 0 }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, ZERO_SHA),
    `origin/main..${LOCAL_SHA}`,
  )

  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'rev-parse' && args[1] === 'origin/master') {
      return { status: 0 }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, ZERO_SHA),
    `origin/master..${LOCAL_SHA}`,
  )

  mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, ZERO_SHA),
    LOCAL_SHA,
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'No push baseline is available; scanning all reachable commits',
    },
  ])
})

test('computeRange handles fast-forward and force-push / missing remote object on existing branch', () => {
  // Fast-forward: remoteSha exists and is ancestor of localSha
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'cat-file' && args[1] === '-e' && args[2] === REMOTE_SHA) {
      return { status: 0 }
    }
    if (
      args[0] === 'merge-base' &&
      args[1] === '--is-ancestor' &&
      args[2] === REMOTE_SHA &&
      args[3] === LOCAL_SHA
    ) {
      return { status: 0 }
    }
    return { status: 1 }
  }
  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, REMOTE_SHA),
    `${REMOTE_SHA}..${LOCAL_SHA}`,
  )

  // Missing remote object -> fallback to remote default branch
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'cat-file') {
      return { status: 1 }
    }
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: 'refs/remotes/upstream/main\n' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'upstream/main') {
      return { status: 0 }
    }
    return { status: 1 }
  }
  assert.equal(
    computeRange('upstream', 'refs/heads/feat', LOCAL_SHA, REMOTE_SHA),
    `upstream/main..${LOCAL_SHA}`,
  )

  // Non-ancestor (force-push) with no remote default ref -> warn and scan localSha
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'cat-file') {
      return { status: 0 }
    }
    if (args[0] === 'merge-base') {
      return { status: 1 }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(
    computeRange('origin', 'refs/heads/feat', LOCAL_SHA, REMOTE_SHA),
    LOCAL_SHA,
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message:
        'No force-push baseline is available; scanning all reachable commits',
    },
  ])
})
