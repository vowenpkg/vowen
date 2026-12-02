import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CredentialName } from '../../../../.vowen/scripts/ai/provider/credentials.mts'

interface AnthropicKeyMockState {
  readCredential?:
    | ((name: CredentialName) => Promise<string | undefined>)
    | undefined
  readOpencodeApiKey?: ((provider: string) => string | undefined) | undefined
}

const MOCK_KEY = Symbol.for('vowen.anthropic-key.test.mocks')
const mockState: AnthropicKeyMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const TARGET_URL = pathToFileURL(path.join(AI_DIR, 'anthropic-key.mts')).href
const CREDENTIALS_URL = pathToFileURL(
  path.join(AI_DIR, 'provider/credentials.mts'),
).href
const OPENCODE_AUTH_URL = pathToFileURL(
  path.join(AI_DIR, 'opencode/auth.mts'),
).href
const MOCK_QUERY = '?anthropic-key-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${CREDENTIALS_URL}${MOCK_QUERY}`,
    `
import * as real from '${CREDENTIALS_URL}'
const state = globalThis[Symbol.for('vowen.anthropic-key.test.mocks')]
export const CREDENTIAL_SLOTS = real.CREDENTIAL_SLOTS
export async function readCredential(name) {
  return state.readCredential ? state.readCredential(name) : undefined
}
`,
  ],
  [
    `${OPENCODE_AUTH_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.anthropic-key.test.mocks')]
export function readOpencodeApiKey(provider) {
  return state.readOpencodeApiKey ? state.readOpencodeApiKey(provider) : undefined
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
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

const {
  OPENCODE_ANTHROPIC_PROVIDER,
  anthropicKeySources,
  looksLikeAnthropicApiKey,
  resolveAnthropicApiKey,
} = await import('../../../../.vowen/scripts/ai/anthropic-key.mts')
const { CREDENTIAL_SLOTS } =
  await import('../../../../.vowen/scripts/ai/provider/credentials.mts')

const VALID_ENV_KEY = 'sk-ant-env-12345678901234567890'
const VALID_KEYCHAIN_KEY = 'sk-ant-keychain-123456789012345'
const VALID_OPENCODE_KEY = 'sk-ant-opencode-123456789012345'
const ENV_VAR = CREDENTIAL_SLOTS.anthropicApiKey.envVar

describe('anthropic-key', () => {
  beforeEach(() => {
    mockState.readCredential = undefined
    mockState.readOpencodeApiKey = undefined
  })

  it('validates Anthropic API key shape', () => {
    assert.equal(OPENCODE_ANTHROPIC_PROVIDER, 'anthropic')
    assert.equal(looksLikeAnthropicApiKey(`sk-ant-${'a'.repeat(14)}`), true)
    assert.equal(looksLikeAnthropicApiKey(`sk-ant-${'a'.repeat(13)}`), false)
    assert.equal(looksLikeAnthropicApiKey('oauth-token-123456789012345'), false)
    assert.equal(looksLikeAnthropicApiKey(''), false)
  })

  it('resolves key in priority order: env > keychain > opencode', async () => {
    const seenCreds: string[] = []
    const seenProviders: string[] = []
    mockState.readCredential = async name => {
      seenCreds.push(name)
      return VALID_KEYCHAIN_KEY
    }
    mockState.readOpencodeApiKey = provider => {
      seenProviders.push(provider)
      return VALID_OPENCODE_KEY
    }

    assert.deepEqual(
      await resolveAnthropicApiKey({ [ENV_VAR]: VALID_ENV_KEY }),
      { key: VALID_ENV_KEY, source: 'env' },
    )
    assert.deepEqual(seenCreds, [])
    assert.deepEqual(seenProviders, [])

    assert.deepEqual(
      await resolveAnthropicApiKey({ [ENV_VAR]: 'oauth-not-an-api-key' }),
      { key: VALID_KEYCHAIN_KEY, source: 'keychain' },
    )
    assert.deepEqual(seenCreds, ['anthropicApiKey'])
    assert.deepEqual(seenProviders, [])

    mockState.readCredential = async () => 'short'
    assert.deepEqual(await resolveAnthropicApiKey({}), {
      key: VALID_OPENCODE_KEY,
      source: 'opencode',
    })
    assert.deepEqual(seenProviders, ['anthropic'])

    mockState.readCredential = async () => undefined
    mockState.readOpencodeApiKey = () => 'bad-key'
    assert.equal(await resolveAnthropicApiKey({}), undefined)
  })

  it('reports all usable sources without exposing keys', async () => {
    mockState.readCredential = async () => VALID_KEYCHAIN_KEY
    mockState.readOpencodeApiKey = () => VALID_OPENCODE_KEY

    assert.deepEqual(await anthropicKeySources({ [ENV_VAR]: VALID_ENV_KEY }), [
      'env',
      'keychain',
      'opencode',
    ])

    mockState.readCredential = async () => 'invalid-key'
    mockState.readOpencodeApiKey = () => undefined
    assert.deepEqual(await anthropicKeySources({ [ENV_VAR]: '' }), [])
  })

  it('uses process.env by default when no env argument is passed', async t => {
    const hadPrev = Object.prototype.hasOwnProperty.call(process.env, ENV_VAR)
    const prevValue = process.env[ENV_VAR]
    t.after(() => {
      if (hadPrev) {
        process.env[ENV_VAR] = prevValue
      } else {
        delete process.env[ENV_VAR]
      }
    })

    process.env[ENV_VAR] = VALID_ENV_KEY
    assert.deepEqual(await resolveAnthropicApiKey(), {
      key: VALID_ENV_KEY,
      source: 'env',
    })
    assert.deepEqual(await anthropicKeySources(), ['env'])
  })
})
