import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  BrowseTask,
  BrowseTaskOptions,
} from '../../../../../.vowen/scripts/browser/browse/task.mts'

interface NativeLoginMockState {
  closeCalls: number
  closeShouldReject: boolean
  handoffCalls: Array<{ reason: string; timeoutMs?: number | undefined }>
  handoffResult: unknown
  openBrowseCalls: BrowseTaskOptions[]
  verifyCalls: Array<{ account: string; task: BrowseTask }>
  verifyError?: Error | undefined
  whoamiResult: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.nativeLoginMocks')
const mockState: NativeLoginMockState = {
  closeCalls: 0,
  closeShouldReject: false,
  handoffCalls: [],
  handoffResult: { outcome: 'continued' },
  openBrowseCalls: [],
  verifyCalls: [],
  whoamiResult: 'alice',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/native-login.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-login-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeLoginMocks')]
          export async function openBrowseTask(options) {
            state.openBrowseCalls.push(options)
            return {
              tabId: 42,
              async call() {
                return {}
              },
              async close() {
                state.closeCalls += 1
                if (state.closeShouldReject) {
                  throw new Error('close failed')
                }
              },
              async handoff(reason, timeoutMs) {
                state.handoffCalls.push({ reason, timeoutMs })
                return state.handoffResult
              },
              async navigate() {
                return {}
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:native-login-auth-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeLoginMocks')]
          export async function npmWhoami() {
            return state.whoamiResult
          }
        `,
      }
    }
    if (url === 'mock:native-login-browse-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeLoginMocks')]
          export function browseHandoffContinued(value) {
            return (
              typeof value === 'object' &&
              value !== null &&
              Reflect.get(value, 'outcome') === 'continued'
            )
          }
          export async function verifyNpmBrowseIdentity(task, account) {
            state.verifyCalls.push({ task, account })
            if (state.verifyError) {
              throw state.verifyError
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:native-login-browse-task' }
      }
      if (specifier === './auth-identity.mts') {
        return { shortCircuit: true, url: 'mock:native-login-auth-identity' }
      }
      if (specifier === './npm-browse-identity.mts') {
        return {
          shortCircuit: true,
          url: 'mock:native-login-browse-identity',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NPM_OTP_POLL_INTERVAL_MS,
  NPM_OTP_POLL_TIMEOUT_MS,
  nativeNpmGrantUrl,
  openNativeNpmGrantUrl,
  redactNativeNpmGrantOutput,
} = await import('../../../../../.vowen/scripts/registry/npm/native-login.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.closeCalls = 0
  mockState.closeShouldReject = false
  mockState.handoffCalls = []
  mockState.handoffResult = { outcome: 'continued' }
  mockState.openBrowseCalls = []
  mockState.verifyCalls = []
  mockState.verifyError = undefined
  mockState.whoamiResult = 'alice'
}

test('nativeNpmGrantUrl accepts exact npm CLI grant URLs and normalizes hostname', () => {
  assert.equal(NPM_OTP_POLL_INTERVAL_MS, 500)
  assert.equal(NPM_OTP_POLL_TIMEOUT_MS, 600_000)

  const cli = nativeNpmGrantUrl('https://npmjs.com/auth/cli/abc-123_X.y')
  assert.equal(cli?.href, 'https://www.npmjs.com/auth/cli/abc-123_X.y')

  const login = nativeNpmGrantUrl(
    'https://npmjs.com/login?next=%2Flogin%2Fcli%2Ftok_123',
  )
  assert.equal(
    login?.href,
    'https://www.npmjs.com/login?next=%2Flogin%2Fcli%2Ftok_123',
  )
})

test('nativeNpmGrantUrl rejects invalid, non-HTTPS, non-npm, credentialed, or mismatched URLs', () => {
  const rejected = [
    'not a url',
    'https://WWW.NPMJS.COM/auth/cli/abc',
    'http://www.npmjs.com/auth/cli/abc',
    'https://evil.npmjs.com/auth/cli/abc',
    'https://user:pass@www.npmjs.com/auth/cli/abc',
    'https://www.npmjs.com:8443/auth/cli/abc',
    'https://www.npmjs.com/auth/cli/abc#frag',
    'https://www.npmjs.com/auth/cli/abc?extra=1',
    'https://www.npmjs.com/auth/other/abc',
    'https://www.npmjs.com/login',
    'https://www.npmjs.com/login?next=%2Fprofile',
    'https://www.npmjs.com/login?next=%2Flogin%2Fcli%2Ftok&extra=1',
  ]
  for (const candidate of rejected) {
    assert.equal(nativeNpmGrantUrl(candidate), undefined, candidate)
  }
})

test('openNativeNpmGrantUrl opens browser task, verifies identity, and passes options', async () => {
  resetMocks()
  const task = await openNativeNpmGrantUrl(
    'https://npmjs.com/auth/cli/grant-1',
    {
      browserId: 'chrome-main',
      taskName: '@vowen/pkg',
    },
  )
  assert.equal(task.tabId, 42)
  assert.deepEqual(mockState.openBrowseCalls, [
    {
      allowedOrigins: ['https://www.npmjs.com'],
      browserId: 'chrome-main',
      group: 'npm-staged-approval',
      keepVisible: true,
      targetUrl: 'https://www.npmjs.com/auth/cli/grant-1',
      timeoutMs: NPM_OTP_POLL_TIMEOUT_MS,
    },
  ])
  assert.equal(mockState.handoffCalls.length, 1)
  assert.match(mockState.handoffCalls[0]!.reason, /@vowen\/pkg/u)
  assert.equal(mockState.handoffCalls[0]!.timeoutMs, NPM_OTP_POLL_TIMEOUT_MS)
  assert.equal(mockState.verifyCalls.length, 1)
  assert.equal(mockState.verifyCalls[0]!.account, 'alice')
  assert.equal(mockState.closeCalls, 0)

  resetMocks()
  await openNativeNpmGrantUrl(
    'https://www.npmjs.com/login?next=%2Flogin%2Fcli%2Fgrant-2',
  )
  assert.equal('browserId' in mockState.openBrowseCalls[0]!, false)
  assert.match(mockState.handoffCalls[0]!.reason, /the staged publish/u)
})

test('openNativeNpmGrantUrl validates identity, URL, handoff, and closes task on failure', async () => {
  resetMocks()
  mockState.whoamiResult = undefined
  await assert.rejects(
    () => openNativeNpmGrantUrl('https://www.npmjs.com/auth/cli/grant-1'),
    /npm CLI identity is unavailable/u,
  )
  assert.equal(mockState.openBrowseCalls.length, 0)

  resetMocks()
  await assert.rejects(
    () => openNativeNpmGrantUrl('https://evil.example/auth/cli/grant-1'),
    /Cannot open npm approval/u,
  )
  assert.equal(mockState.openBrowseCalls.length, 0)

  resetMocks()
  mockState.handoffResult = { outcome: 'cancelled' }
  await assert.rejects(
    () => openNativeNpmGrantUrl('https://www.npmjs.com/auth/cli/grant-1'),
    /npm approval handoff did not continue/u,
  )
  assert.equal(mockState.closeCalls, 1)

  resetMocks()
  mockState.verifyError = new Error('identity mismatch')
  mockState.closeShouldReject = true
  await assert.rejects(
    () => openNativeNpmGrantUrl('https://www.npmjs.com/auth/cli/grant-1'),
    /identity mismatch/u,
  )
  assert.equal(mockState.closeCalls, 1)
})

test('redactNativeNpmGrantOutput scrubs auth/login grants and registry authId URLs', () => {
  const input = [
    'Open https://www.npmjs.com/auth/cli/secret-token-123 to continue.',
    'Or https://npmjs.com/login?next=%2Flogin%2Fcli%2Fsecret-2',
    'Poll https://registry.npmjs.org/-/v1/done?authId=abc-xyz',
    'Keep https://www.npmjs.com/package/@vowen/core untouched.',
  ].join('\n')

  const redacted = redactNativeNpmGrantOutput(input)
  assert.equal(
    redacted,
    [
      'Open [redacted npm authentication grant] to continue.',
      'Or [redacted npm authentication grant]',
      'Poll [redacted npm authentication grant]',
      'Keep https://www.npmjs.com/package/@vowen/core untouched.',
    ].join('\n'),
  )
})
