import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.githubTokenMocks')
const mockState: {
  resolveGhToken: () => Promise<
    { source: 'cli' | 'env' | 'keychain'; token: string } | undefined
  >
} = {
  resolveGhToken: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-token-library') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubTokenMocks')]
          export function resolveGhToken(...args) {
            return state.resolveGhToken(...args)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/token.mts') &&
      specifier === '../auth/gh/token-library.mts'
    ) {
      return { shortCircuit: true, url: 'mock:github-token-library' }
    }
    return nextResolve(specifier, context)
  },
})

const { getGitHubToken, githubAuthHeader, resolveGitHubToken } =
  await import('../../../../.vowen/scripts/github/token.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('getGitHubToken prefers GITHUB_TOKEN, falls back to GH_TOKEN, and returns undefined when unset', t => {
  const originalGithubToken = process.env.GITHUB_TOKEN
  const originalGhToken = process.env.GH_TOKEN
  t.after(() => {
    if (originalGithubToken === undefined) {
      delete process.env.GITHUB_TOKEN
    } else {
      process.env.GITHUB_TOKEN = originalGithubToken
    }
    if (originalGhToken === undefined) {
      delete process.env.GH_TOKEN
    } else {
      process.env.GH_TOKEN = originalGhToken
    }
  })

  delete process.env.GITHUB_TOKEN
  delete process.env.GH_TOKEN
  assert.equal(getGitHubToken(), undefined)

  process.env.GH_TOKEN = 'gh-only-token'
  assert.equal(getGitHubToken(), 'gh-only-token')

  process.env.GITHUB_TOKEN = 'github-primary-token'
  assert.equal(getGitHubToken(), 'github-primary-token')
})

test('resolveGitHubToken delegates to resolveGhToken and unwraps token', async () => {
  mockState.resolveGhToken = async () => undefined
  assert.equal(await resolveGitHubToken(), undefined)

  mockState.resolveGhToken = async () => ({
    source: 'env',
    token: 'resolved-token-value',
  })
  assert.equal(await resolveGitHubToken(), 'resolved-token-value')
})

test('githubAuthHeader formats Bearer header when token is present and returns undefined otherwise', () => {
  assert.equal(githubAuthHeader(undefined), undefined)
  assert.equal(githubAuthHeader(''), undefined)
  assert.equal(
    githubAuthHeader('secret-tok'),
    'Authorization: Bearer secret-tok',
  )
})
