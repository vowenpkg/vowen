import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { GitHubConfigRow } from '../../../../../.vowen/scripts/registry/cargo/trusted-publisher.mts'

interface HttpJsonCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface HttpMockState {
  calls: HttpJsonCall[]
  handler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.cargoTrustedPublisherHttp')

const mockState: HttpMockState = {
  calls: [],
  handler: async () => ({}),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-trusted-publisher-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherHttp')]
          export async function httpJson(requestUrl, options) {
            state.calls.push({ url: requestUrl, options })
            return state.handler(requestUrl, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/cargo/trusted-publisher-http.mts',
      ) &&
      specifier === '../../http-request.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:cargo-trusted-publisher-http-request',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CRATES_TRUSTED_PUBLISHER_TIMEOUT_MS,
  TRUSTPUB_GITHUB_CONFIGS_URL,
  cratesTrustedPublisherHeaders,
  fetchCratesGitHubConfigs,
} =
  await import('../../../../../.vowen/scripts/registry/cargo/trusted-publisher-http.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.calls.length = 0
  mockState.handler = async () => ({})
}

test('cratesTrustedPublisherHeaders returns null-prototype auth headers', () => {
  const headers = cratesTrustedPublisherHeaders('secret-token')
  assert.equal(Object.getPrototypeOf(headers), null)
  assert.deepEqual(
    { ...headers },
    {
      accept: 'application/json',
      authorization: 'secret-token',
      'user-agent': 'vowen-publish (github.com/example-org/vowen)',
    },
  )
})

test('fetchCratesGitHubConfigs queries encoded crate URL and returns array configs', async () => {
  resetMocks()
  const rows: GitHubConfigRow[] = [
    {
      crate: 'my crate/1',
      environment: 'publish:cargo',
      id: 42,
      repository_name: 'vowen',
      repository_owner: 'example-org',
      workflow_filename: 'publish-cargo.yml',
    },
  ]
  mockState.handler = async () => ({ github_configs: rows })

  const result = await fetchCratesGitHubConfigs('my crate/1', 'tok-123')
  assert.deepEqual(result, rows)
  assert.equal(mockState.calls.length, 1)
  assert.equal(
    mockState.calls[0]!.url,
    `${TRUSTPUB_GITHUB_CONFIGS_URL}?crate=my%20crate%2F1`,
  )
  const options = mockState.calls[0]!.options as {
    followRedirects: boolean
    headers: Record<string, string>
    timeout: number
  }
  assert.equal(options.followRedirects, false)
  assert.equal(options.timeout, CRATES_TRUSTED_PUBLISHER_TIMEOUT_MS)
  assert.equal(options.timeout, 20_000)
  assert.equal(options.headers['authorization'], 'tok-123')
  assert.equal(options.headers['accept'], 'application/json')
})

test('fetchCratesGitHubConfigs returns empty array when github_configs is absent or non-array', async () => {
  resetMocks()
  mockState.handler = async () => ({})
  assert.deepEqual(await fetchCratesGitHubConfigs('demo', 'tok'), [])

  mockState.handler = async () => ({ github_configs: 'invalid' })
  assert.deepEqual(await fetchCratesGitHubConfigs('demo', 'tok'), [])
})

test('fetchCratesGitHubConfigs propagates httpJson errors', async () => {
  resetMocks()
  mockState.handler = async () => {
    throw new Error('HTTP 401')
  }
  await assert.rejects(
    () => fetchCratesGitHubConfigs('demo', 'bad-tok'),
    /HTTP 401/,
  )
})
