import assert from 'node:assert/strict'
import type { OutgoingHttpHeaders } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ResolvedAnthropicKey } from '../../../../../../.vowen/scripts/ai/anthropic-key.mts'

interface CredentialMockState {
  resolveAnthropicApiKey?:
    | (() => Promise<ResolvedAnthropicKey | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.anthropic-credential.test.mocks')
const mockState: CredentialMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const TARGET_URL = pathToFileURL(
  path.join(AI_DIR, 'balancer/anthropic/credential.mts'),
).href
const ANTHROPIC_KEY_URL = pathToFileURL(
  path.join(AI_DIR, 'anthropic-key.mts'),
).href
const MOCK_QUERY = '?anthropic-credential-mock=1'
const MOCK_URL = `${ANTHROPIC_KEY_URL}${MOCK_QUERY}`

const MOCK_SOURCE = `
const state = globalThis[Symbol.for('vowen.anthropic-credential.test.mocks')]
export async function resolveAnthropicApiKey() {
  return state.resolveAnthropicApiKey ? state.resolveAnthropicApiKey() : undefined
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === ANTHROPIC_KEY_URL) {
        return { ...resolved, url: MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { attachAnthropicCredential, BALANCER_AUTH_SENTINEL } =
  await import('../../../../../../.vowen/scripts/ai/balancer/anthropic/credential.mts')

describe('anthropic-credential', () => {
  beforeEach(() => {
    mockState.resolveAnthropicApiKey = undefined
  })

  it('returns true untouched when neither sentinel header is present', async () => {
    let called = false
    mockState.resolveAnthropicApiKey = async () => {
      called = true
      return { key: 'sk-ant-should-not-be-used', source: 'env' }
    }

    const emptyHeaders: OutgoingHttpHeaders = {}
    assert.equal(await attachAnthropicCredential(emptyHeaders), true)
    assert.deepEqual(emptyHeaders, {})

    const realHeaders: OutgoingHttpHeaders = {
      authorization: 'Bearer real-token',
      'x-api-key': 'sk-ant-real-key',
    }
    assert.equal(await attachAnthropicCredential(realHeaders), true)
    assert.deepEqual(realHeaders, {
      authorization: 'Bearer real-token',
      'x-api-key': 'sk-ant-real-key',
    })
    assert.equal(called, false)
  })

  it('strips sentinel header and keeps an already-present real sibling credential', async () => {
    let called = false
    mockState.resolveAnthropicApiKey = async () => {
      called = true
      return { key: 'sk-ant-should-not-be-used', source: 'env' }
    }

    const withRealAuth: OutgoingHttpHeaders = {
      authorization: 'Bearer real-oauth-token',
      'x-api-key': BALANCER_AUTH_SENTINEL,
    }
    assert.equal(await attachAnthropicCredential(withRealAuth), true)
    assert.deepEqual(withRealAuth, {
      authorization: 'Bearer real-oauth-token',
    })

    const withRealKey: OutgoingHttpHeaders = {
      authorization: `Bearer ${BALANCER_AUTH_SENTINEL}`,
      'x-api-key': 'sk-ant-existing-real-key',
    }
    assert.equal(await attachAnthropicCredential(withRealKey), true)
    assert.deepEqual(withRealKey, {
      'x-api-key': 'sk-ant-existing-real-key',
    })
    assert.equal(called, false)
  })

  it('strips both sentinel headers and attaches resolved key', async () => {
    mockState.resolveAnthropicApiKey = async () => ({
      key: 'sk-ant-resolved-key-1234567890',
      source: 'keychain',
    })

    const headersKeyOnly: OutgoingHttpHeaders = {
      'x-api-key': BALANCER_AUTH_SENTINEL,
    }
    assert.equal(await attachAnthropicCredential(headersKeyOnly), true)
    assert.deepEqual(headersKeyOnly, {
      'x-api-key': 'sk-ant-resolved-key-1234567890',
    })

    const headersBoth: OutgoingHttpHeaders = {
      authorization: `Bearer ${BALANCER_AUTH_SENTINEL}`,
      'x-api-key': BALANCER_AUTH_SENTINEL,
    }
    assert.equal(await attachAnthropicCredential(headersBoth), true)
    assert.deepEqual(headersBoth, {
      'x-api-key': 'sk-ant-resolved-key-1234567890',
    })
  })

  it('returns false with sentinel headers removed when no key resolves', async () => {
    mockState.resolveAnthropicApiKey = async () => undefined

    const headers: OutgoingHttpHeaders = {
      authorization: `Bearer ${BALANCER_AUTH_SENTINEL}`,
      'content-type': 'application/json',
    }
    assert.equal(await attachAnthropicCredential(headers), false)
    assert.deepEqual(headers, {
      'content-type': 'application/json',
    })
  })
})
