import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as CancelRunModule from '../../../../../.vowen/scripts/registry/npm/cancel-run.mts'

interface MockState {
  calls: Array<{ path: string; options: Record<string, unknown> }>
  impl: (endpoint: string, options: Record<string, unknown>) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.cancelRunMocks')
const mockState: MockState = {
  calls: [],
  impl: async () => ({}),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/cancel-run.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cancel-run-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cancelRunMocks')]
          export async function requestGithubDispatchApi(endpoint, options = {}) {
            state.calls.push({ path: endpoint, options })
            return await state.impl(endpoint, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === targetUrl &&
      specifier === '../github-dispatch.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cancel-run-github-dispatch' }
    }
    return nextResolve(specifier, context)
  },
})

const { cancelNpmRun } =
  (await import('../../../../../.vowen/scripts/registry/npm/cancel-run.mts')) as typeof CancelRunModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('cancelNpmRun rejects invalid repositories and non-positive or unsafe run IDs', async () => {
  const invalidCases = [
    { repository: '', runId: 1, dryRun: true },
    { repository: 'owner-only', runId: 1, dryRun: true },
    { repository: 'owner/repo/extra', runId: 1, dryRun: true },
    { repository: 'owner/repo', runId: 0, dryRun: true },
    { repository: 'owner/repo', runId: -5, dryRun: true },
    { repository: 'owner/repo', runId: 1.5, dryRun: true },
    {
      repository: 'owner/repo',
      runId: Number.MAX_SAFE_INTEGER + 1,
      dryRun: true,
    },
  ]
  for (const config of invalidCases) {
    await assert.rejects(
      () => cancelNpmRun(config),
      /Cancellation target requires a repository and positive run ID\./u,
    )
  }
})

test('cancelNpmRun returns a dry-run summary without issuing any request', async () => {
  mockState.calls.length = 0
  let called = false
  const message = await cancelNpmRun({
    dryRun: true,
    repository: 'vowen/example-repo_1',
    request: async () => {
      called = true
      return {}
    },
    runId: 42,
  })
  assert.equal(message, '[dry-run] Cancel vowen/example-repo_1 run 42.')
  assert.equal(called, false)
  assert.equal(mockState.calls.length, 0)
})

test('cancelNpmRun uses an injected request function when dryRun is false', async () => {
  const calls: Array<{ endpoint: string; options: Record<string, unknown> }> =
    []
  const message = await cancelNpmRun({
    dryRun: false,
    repository: 'vowen/vowen',
    request: (async (endpoint: string, options: Record<string, unknown>) => {
      calls.push({ endpoint, options })
      return {}
    }) as NonNullable<Parameters<typeof cancelNpmRun>[0]['request']>,
    runId: 9001,
  })
  assert.equal(message, 'Cancellation requested for vowen/vowen run 9001.')
  assert.deepEqual(calls, [
    {
      endpoint: 'repos/vowen/vowen/actions/runs/9001/cancel',
      options: { method: 'POST', timeoutMs: 60_000 },
    },
  ])
})

test('cancelNpmRun falls back to requestGithubDispatchApi when request is omitted', async () => {
  mockState.calls.length = 0
  mockState.impl = async () => ({ ok: true })
  const message = await cancelNpmRun({
    dryRun: false,
    repository: 'vowen/vowen',
    runId: 777,
  })
  assert.equal(message, 'Cancellation requested for vowen/vowen run 777.')
  assert.deepEqual(mockState.calls, [
    {
      path: 'repos/vowen/vowen/actions/runs/777/cancel',
      options: { method: 'POST', timeoutMs: 60_000 },
    },
  ])
})
