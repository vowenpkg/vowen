import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegistryMockState {
  stageConflictCalls: Array<{ name: string; version: string }>
  stageConflictLines: string[]
  stagedAuthCalls: string[]
  stagedAuthLines: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.publishFailureMocks')
const mockState: RegistryMockState = {
  stageConflictCalls: [],
  stageConflictLines: [],
  stagedAuthCalls: [],
  stagedAuthLines: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-failure-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.publishFailureMocks')]
          export async function diagnoseStageConflict(name, version) {
            state.stageConflictCalls.push({ name, version })
            return [...state.stageConflictLines]
          }
          export async function diagnoseStagedAuthFailure(name) {
            state.stagedAuthCalls.push(name)
            return [...state.stagedAuthLines]
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './registry.mts' &&
      context.parentURL?.endsWith('/publish-failure.mts')
    ) {
      return { shortCircuit: true, url: 'mock:publish-failure-registry' }
    }
    return nextResolve(specifier, context)
  },
})

const { definitiveFailureIn, diagnosePublishFailure, formatDefinitiveFailure } =
  await import('../../../../../.vowen/scripts/registry/npm/publish-failure.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('definitiveFailureIn returns undefined for empty or inconclusive output', () => {
  assert.equal(definitiveFailureIn(''), undefined)
  assert.equal(
    definitiveFailureIn('Publishing package...\nUnknown failure occurred'),
    undefined,
  )
})

test('definitiveFailureIn matches every documented signature and trims the line', () => {
  const cases: Array<{ line: string; label: string }> = [
    {
      line: '  ERR_PNPM_STAGE_REGISTRY_ERROR: HTTP 409 conflict  ',
      label: 'the registry refused the staged upload',
    },
    {
      line: 'ERR_PNPM_FAILED_TO_PUBLISH: 422 Unprocessable',
      label: 'the registry refused the publish',
    },
    {
      line: 'ERR_PNPM_AUTH_TOKEN_EXCHANGE failed with 404',
      label: 'OIDC token exchange failed',
    },
    {
      line: 'ERR_PNPM_AUTH_TOKEN_FETCH timeout',
      label: 'OIDC token exchange failed',
    },
    {
      line: 'ERR_PNPM_AUTH_TOKEN_MALFORMED_JSON bad body',
      label: 'OIDC token exchange failed',
    },
    {
      line: 'ERR_PNPM_AUTH_TOKEN_JSON_INTERRUPTED truncated',
      label: 'OIDC token exchange failed',
    },
    {
      line: 'npm error code E401',
      label: 'registry authentication failed',
    },
    {
      line: 'npm error code EOTP',
      label: 'registry authentication failed',
    },
    {
      line: 'npm error code ENEEDAUTH',
      label: 'registry authentication failed',
    },
    {
      line: 'npm error code E403',
      label: 'registry refused the request',
    },
    {
      line: 'npm error code E404',
      label: 'registry refused the request',
    },
    {
      line: 'WARN  Skipped OIDC token exchange',
      label: 'OIDC was skipped',
    },
    {
      line: 'Unable to authenticate to registry',
      label: 'registry authentication failed',
    },
    {
      line: 'This command requires you to NEED AUTH first',
      label: 'registry authentication failed',
    },
    {
      line: 'PUT https://registry.npmjs.org/pkg -> 403 Forbidden',
      label: 'registry refused the request',
    },
    {
      line: 'PUT https://registry.npmjs.org/pkg -> 404 Not Found',
      label: 'registry refused the request',
    },
  ]

  for (const entry of cases) {
    const found = definitiveFailureIn(`prelude\r\n${entry.line}\r\npostlude`)
    assert.ok(found, `expected match for ${entry.line}`)
    assert.equal(found.label, entry.label)
    assert.equal(found.line, entry.line.trim())
    assert.ok(found.remedy.length > 0)
  }
})

test('definitiveFailureIn applies cause-order priority within a line and line-order across lines', () => {
  const sameLine = definitiveFailureIn(
    'Skipped OIDC ERR_PNPM_AUTH_TOKEN_EXCHANGE [E401] Unable to authenticate',
  )
  assert.equal(sameLine?.label, 'OIDC token exchange failed')

  const earlierLineWins = definitiveFailureIn(
    'WARN Skipped OIDC\nERR_PNPM_FAILED_TO_PUBLISH: 500',
  )
  assert.equal(earlierLineWins?.label, 'OIDC was skipped')
})

test('formatDefinitiveFailure formats header, saw, fix, and suppression notice', () => {
  const lines = formatDefinitiveFailure({
    label: 'OIDC token exchange failed',
    line: 'ERR_PNPM_AUTH_TOKEN_EXCHANGE 404',
    remedy: 'Register a trusted publisher.',
  })
  assert.deepEqual(lines, [
    'Definitive cause: OIDC token exchange failed.',
    '  Saw: ERR_PNPM_AUTH_TOKEN_EXCHANGE 404',
    '  Fix: Register a trusted publisher.',
    '  (Stale-stage and trusted-publisher guesses are suppressed — the',
    '  command already reported the cause above, so a guess would only',
    '  compete with it.)',
  ])
})

test('diagnosePublishFailure suppresses heuristics on definitive error and respects mode otherwise', async () => {
  mockState.stageConflictCalls = []
  mockState.stagedAuthCalls = []
  mockState.stageConflictLines = ['stage conflict line']
  mockState.stagedAuthLines = ['auth failure line']

  const definitive = await diagnosePublishFailure({
    name: '@vowen/pkg',
    output: 'npm error code E401',
    version: '1.2.3',
  })
  assert.equal(
    definitive[0],
    'Definitive cause: registry authentication failed.',
  )
  assert.deepEqual(mockState.stageConflictCalls, [])
  assert.deepEqual(mockState.stagedAuthCalls, [])

  const stagedDefault = await diagnosePublishFailure({
    name: '@vowen/pkg',
    output: 'something ambiguous happened',
    version: '1.2.3',
  })
  assert.deepEqual(stagedDefault, ['stage conflict line', 'auth failure line'])
  assert.deepEqual(mockState.stageConflictCalls, [
    { name: '@vowen/pkg', version: '1.2.3' },
  ])
  assert.deepEqual(mockState.stagedAuthCalls, ['@vowen/pkg'])

  mockState.stageConflictCalls = []
  mockState.stagedAuthCalls = []
  const direct = await diagnosePublishFailure({
    mode: 'direct',
    name: '@vowen/pkg',
    output: 'something ambiguous happened',
    version: '1.2.3',
  })
  assert.deepEqual(direct, ['auth failure line'])
  assert.deepEqual(mockState.stageConflictCalls, [])
  assert.deepEqual(mockState.stagedAuthCalls, ['@vowen/pkg'])
})
