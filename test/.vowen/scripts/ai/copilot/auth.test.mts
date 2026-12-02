import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CredentialName } from '../../../../../.vowen/scripts/ai/provider/credentials.mts'

interface CopilotAuthMockState {
  readCredential?:
    | ((name: CredentialName) => Promise<string | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.copilot-auth.test.mocks')
const mockState: CopilotAuthMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const TARGET_URL = pathToFileURL(path.join(AI_DIR, 'copilot/auth.mts')).href
const CREDENTIALS_URL = pathToFileURL(
  path.join(AI_DIR, 'provider/credentials.mts'),
).href
const MOCK_QUERY = '?copilot-auth-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.copilot-auth.test.mocks')]
export async function readCredential(name) {
  return state.readCredential ? state.readCredential(name) : undefined
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CREDENTIALS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CREDENTIALS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  COPILOT_API_VERSION,
  COPILOT_DEFAULT_URL,
  COPILOT_USER_AGENT,
  COPILOT_USER_API_VERSION,
  copilotApiEndpoint,
  copilotRequestHeaders,
  isCopilotToken,
  parseCopilotCredential,
  resolveCopilotAuthorization,
} = await import('../../../../../.vowen/scripts/ai/copilot/auth.mts')

describe('copilot-auth', () => {
  beforeEach(() => {
    mockState.readCredential = undefined
  })

  it('exports Copilot API version and origin constants', () => {
    assert.equal(COPILOT_API_VERSION, '2026-08-01')
    assert.equal(COPILOT_USER_API_VERSION, '2025-04-01')
    assert.equal(COPILOT_USER_AGENT, 'vowen/ai-balancer')
    assert.equal(COPILOT_DEFAULT_URL, 'https://api.githubcopilot.com')
  })

  it('validates allowed Copilot HTTPS origins and rejects malformed or unsafe URLs', () => {
    assert.equal(
      copilotApiEndpoint('https://api.githubcopilot.com'),
      'https://api.githubcopilot.com',
    )
    assert.equal(
      copilotApiEndpoint('https://tenant.ghe.com/'),
      'https://tenant.ghe.com',
    )

    assert.throws(
      () => copilotApiEndpoint('not-a-url'),
      /Copilot returned an invalid API endpoint\./,
    )

    for (const bad of [
      'https://evil.example.com',
      'http://api.githubcopilot.com',
      'https://user@api.githubcopilot.com',
      'https://:pass@api.githubcopilot.com',
      'https://api.githubcopilot.com:8443',
      'https://api.githubcopilot.com/?q=1',
      'https://api.githubcopilot.com/#hash',
      'https://api.githubcopilot.com/v1',
    ]) {
      assert.throws(
        () => copilotApiEndpoint(bad),
        /Copilot returned an unsupported API endpoint\./,
      )
    }
  })

  it('validates Copilot token strings', () => {
    assert.equal(isCopilotToken('gho_validToken123'), true)
    assert.equal(isCopilotToken('a'.repeat(16_384)), true)
    assert.equal(isCopilotToken('a'.repeat(16_385)), false)
    assert.equal(isCopilotToken(''), false)
    assert.equal(isCopilotToken(null), false)
    assert.equal(isCopilotToken(123), false)
    assert.equal(isCopilotToken('bad token'), false)
    assert.equal(isCopilotToken('bad\ntoken'), false)
    assert.equal(isCopilotToken('bad\x00token'), false)
    assert.equal(isCopilotToken('bad\x7ftoken'), false)
    assert.equal(isCopilotToken('bad{token'), false)
    assert.equal(isCopilotToken('bad}token'), false)
  })

  it('parses bare tokens and JSON OAuth device credentials', () => {
    assert.deepEqual(parseCopilotCredential('gho_abc123'), {
      type: 'oauth',
      methodID: 'device',
      access: 'gho_abc123',
      refresh: 'gho_abc123',
      expires: 0,
    })
    assert.equal(parseCopilotCredential(''), undefined)
    assert.equal(parseCopilotCredential('has space'), undefined)
    assert.equal(parseCopilotCredential('{not-json'), undefined)
    assert.equal(parseCopilotCredential('{}'), undefined)

    const base = {
      type: 'oauth',
      methodID: 'device',
      access: 'gho_valid',
      refresh: 'gho_valid',
      expires: 0,
    }
    assert.deepEqual(parseCopilotCredential(JSON.stringify(base)), base)

    assert.deepEqual(
      parseCopilotCredential(
        JSON.stringify({
          ...base,
          metadata: { apiEndpoint: 'https://enterprise.ghe.com/' },
        }),
      ),
      {
        ...base,
        metadata: { apiEndpoint: 'https://enterprise.ghe.com' },
      },
    )

    for (const invalid of [
      { ...base, type: 'api' },
      { ...base, methodID: 'web' },
      { ...base, expires: 1 },
      { ...base, access: 'bad token', refresh: 'bad token' },
      { ...base, refresh: 'gho_different' },
      { ...base, metadata: 'bad' },
      { ...base, metadata: { apiEndpoint: 123 } },
      { ...base, metadata: { apiEndpoint: 'https://evil.example.com' } },
    ]) {
      assert.equal(parseCopilotCredential(JSON.stringify(invalid)), undefined)
    }
  })

  it('resolves Copilot authorization from default credential store or custom reader', async () => {
    const seen: CredentialName[] = []
    mockState.readCredential = async name => {
      seen.push(name)
      return undefined
    }
    assert.equal(await resolveCopilotAuthorization(), undefined)
    assert.deepEqual(seen, ['githubCopilotToken'])

    mockState.readCredential = async () => 'gho_store_token'
    assert.deepEqual(await resolveCopilotAuthorization(), {
      baseURL: COPILOT_DEFAULT_URL,
      headers: {
        authorization: 'Bearer gho_store_token',
        'user-agent': COPILOT_USER_AGENT,
        'openai-intent': 'conversation-edits',
        'x-github-api-version': COPILOT_API_VERSION,
      },
    })

    assert.equal(
      await resolveCopilotAuthorization({ read: async () => '{bad' }),
      undefined,
    )

    assert.deepEqual(
      await resolveCopilotAuthorization({
        read: async () =>
          JSON.stringify({
            type: 'oauth',
            methodID: 'device',
            access: 'gho_ghe',
            refresh: 'gho_ghe',
            expires: 0,
            metadata: { apiEndpoint: 'https://corp.ghe.com/' },
          }),
      }),
      {
        baseURL: 'https://corp.ghe.com',
        headers: {
          authorization: 'Bearer gho_ghe',
          'user-agent': COPILOT_USER_AGENT,
          'openai-intent': 'conversation-edits',
          'x-github-api-version': COPILOT_API_VERSION,
        },
      },
    )
  })

  it('builds request headers for initiator, interaction type, id, and vision', () => {
    const uuidRe =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    // Non-object / non-array message bodies default to user initiator with generated UUID.
    const nonObjectHeaders = copilotRequestHeaders(null)
    assert.equal(nonObjectHeaders['x-initiator'], 'user')
    assert.equal(nonObjectHeaders['x-interaction-type'], 'conversation-agent')
    assert.match(nonObjectHeaders['x-interaction-id']!, uuidRe)
    assert.equal(nonObjectHeaders['copilot-vision-request'], undefined)

    assert.equal(
      copilotRequestHeaders({ messages: 'not-array' })['x-initiator'],
      'user',
    )

    // Empty or non-user last messages are agent-initiated.
    assert.equal(
      copilotRequestHeaders({ messages: [] })['x-initiator'],
      'agent',
    )
    assert.equal(
      copilotRequestHeaders({ messages: ['not-object'] })['x-initiator'],
      'agent',
    )
    assert.equal(
      copilotRequestHeaders({
        messages: [{ role: 'assistant', content: 'reply' }],
      })['x-initiator'],
      'agent',
    )

    // Tool-result-only user turns stay agent-initiated; mixed or text user turns are user-initiated.
    assert.equal(
      copilotRequestHeaders({
        input: [
          {
            role: 'user',
            content: [{ type: 'tool_result', content: [{ type: 'text' }] }],
          },
        ],
      })['x-initiator'],
      'agent',
    )
    assert.equal(
      copilotRequestHeaders({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: 'hi' }, { type: 'tool_result' }],
          },
        ],
      })['x-initiator'],
      'user',
    )
    assert.equal(
      copilotRequestHeaders({
        messages: [{ role: 'user', content: [] }],
      })['x-initiator'],
      'user',
    )

    // Vision detection across direct image types and nested tool_result content.
    for (const partType of ['image', 'image_url', 'input_image']) {
      assert.equal(
        copilotRequestHeaders({
          messages: [{ role: 'user', content: [{ type: partType }] }],
        })['copilot-vision-request'],
        'true',
      )
    }
    assert.equal(
      copilotRequestHeaders({
        input: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                content: [{ type: 'image' }],
              },
            ],
          },
        ],
      })['copilot-vision-request'],
      'true',
    )
    assert.equal(
      copilotRequestHeaders({
        messages: [{ role: 'user', content: 'plain string' }],
      })['copilot-vision-request'],
      undefined,
    )

    // Interaction kinds, explicit initiator, and interactionId sanitization.
    assert.deepEqual(
      copilotRequestHeaders(
        { messages: [{ role: 'user', content: 'hi' }] },
        {
          kind: 'title',
          interactionId: 'session-123',
        },
      ),
      {
        'x-initiator': 'agent',
        'x-interaction-type': 'conversation-background',
        'x-interaction-id': 'session-123',
      },
    )
    assert.equal(
      copilotRequestHeaders(
        { messages: [{ role: 'user', content: 'hi' }] },
        { kind: 'compaction' },
      )['x-interaction-type'],
      'conversation-compaction',
    )
    assert.equal(
      copilotRequestHeaders(
        { messages: [{ role: 'user', content: 'hi' }] },
        { kind: 'subagent' },
      )['x-interaction-type'],
      'conversation-subagent',
    )
    assert.equal(
      copilotRequestHeaders(
        { messages: [{ role: 'user', content: 'hi' }] },
        { initiator: 'agent' },
      )['x-initiator'],
      'agent',
    )

    // Oversized or control-character interactionId falls back to a random UUID.
    assert.match(
      copilotRequestHeaders({}, { interactionId: 'a'.repeat(257) })[
        'x-interaction-id'
      ]!,
      uuidRe,
    )
    assert.match(
      copilotRequestHeaders({}, { interactionId: 'bad\nid' })[
        'x-interaction-id'
      ]!,
      uuidRe,
    )
  })
})
