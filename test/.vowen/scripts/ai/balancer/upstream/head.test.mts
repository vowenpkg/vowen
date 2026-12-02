import assert from 'node:assert/strict'
import type { OutgoingHttpHeaders } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { PROVIDER_COPILOT } from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'
import {
  OPENAI_CHAT_PATHS,
  PROVIDER_MESSAGES_PATHS,
} from '../../../../../../.vowen/scripts/ai/balancer/transport.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../../.vowen/scripts/spend/offload.mts'

interface UpstreamHeadMockState {
  attachAnthropicCredential?: (headers: OutgoingHttpHeaders) => Promise<boolean>
  attachProviderCredential?: (
    headers: OutgoingHttpHeaders,
    primary: string,
  ) => Promise<boolean>
  copilotRequestHead?: (
    headers: OutgoingHttpHeaders,
    body?: unknown,
    kind?: 'conversation' | 'compaction',
  ) => Promise<
    | {
        headers: OutgoingHttpHeaders
        upstream: { host: string; port: number }
        path: string
      }
    | undefined
  >
}

const MOCK_KEY = Symbol.for('vowen.upstream-head.test.mocks')
const mockState: UpstreamHeadMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const BALANCER_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/balancer')
const TARGET_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'upstream/head.mts'),
).href
const ANTHROPIC_CRED_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'anthropic/credential.mts'),
).href
const COPILOT_REQ_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'copilot/request.mts'),
).href
const ROUTING_URL = pathToFileURL(path.join(BALANCER_DIR, 'routing.mts')).href

const MOCK_ANTHROPIC_CRED_URL =
  'vowen-mock://upstream-head/anthropic-credential.mts'
const MOCK_COPILOT_REQ_URL = 'vowen-mock://upstream-head/copilot-request.mts'
const MOCK_ROUTING_URL = 'vowen-mock://upstream-head/routing.mts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === ANTHROPIC_CRED_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_ANTHROPIC_CRED_URL }
      }
      if (resolved.url === COPILOT_REQ_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_COPILOT_REQ_URL }
      }
      if (resolved.url === ROUTING_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_ROUTING_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_ANTHROPIC_CRED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.upstream-head.test.mocks')]
export async function attachAnthropicCredential(headers) {
  return state.attachAnthropicCredential ? state.attachAnthropicCredential(headers) : true
}
`,
      }
    }
    if (url === MOCK_COPILOT_REQ_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.upstream-head.test.mocks')]
export async function copilotRequestHead(headers, body, kind) {
  return state.copilotRequestHead ? state.copilotRequestHead(headers, body, kind) : undefined
}
`,
      }
    }
    if (url === MOCK_ROUTING_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.upstream-head.test.mocks')]
export async function attachProviderCredential(headers, primary) {
  return state.attachProviderCredential ? state.attachProviderCredential(headers, primary) : true
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { buildUpstreamHead } =
  await import('../../../../../../.vowen/scripts/ai/balancer/upstream/head.mts')

describe('buildUpstreamHead', () => {
  beforeEach(() => {
    mockState.attachAnthropicCredential = undefined
    mockState.attachProviderCredential = undefined
    mockState.copilotRequestHead = undefined
  })

  it('handles passthrough route with missing and present Anthropic credentials and optional contentLength', async () => {
    mockState.attachAnthropicCredential = async () => false
    const missing = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778', 'x-api-key': 'ai-balancer' },
      contentLength: undefined,
      primary: PROVIDER_FIREWORKS,
      requestPath: '/v1/messages?beta=true',
      routeKind: 'passthrough',
      upstream: { host: 'api.anthropic.com', port: 443 },
    })
    assert.deepEqual(missing, {
      kind: 'credential-missing',
      provider: 'anthropic',
    })

    mockState.attachAnthropicCredential = async headers => {
      headers['x-api-key'] = 'real-anthropic-key'
      return true
    }
    const clientHeaders = { host: 'localhost:7778', 'content-length': '10' }
    const ok = await buildUpstreamHead({
      clientHeaders,
      contentLength: 42,
      primary: PROVIDER_ANTHROPIC,
      requestPath: '/v1/messages?beta=true',
      routeKind: 'passthrough',
      upstream: { host: '127.0.0.1', port: 9000 },
    })
    assert.equal(ok.kind, 'head')
    if (ok.kind === 'head') {
      assert.equal(ok.path, '/v1/messages?beta=true')
      assert.deepEqual(ok.upstream, { host: '127.0.0.1', port: 9000 })
      assert.equal(ok.headers['host'], '127.0.0.1:9000')
      assert.equal(ok.headers['content-length'], '42')
      assert.equal(ok.headers['x-api-key'], 'real-anthropic-key')
    }
    // Original clientHeaders must not be mutated
    assert.equal(clientHeaders.host, 'localhost:7778')
  })

  it('handles copilot primary when credential is missing or head resolves', async () => {
    mockState.copilotRequestHead = async () => undefined
    const missing = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_COPILOT,
      requestPath: '/v1/messages',
      routeKind: 'openai-offload',
      upstream: { host: 'api.githubcopilot.com', port: 443 },
    })
    assert.deepEqual(missing, {
      kind: 'credential-missing',
      provider: PROVIDER_COPILOT,
    })

    const received: Array<{
      headers: OutgoingHttpHeaders
      body: unknown
      kind: string | undefined
    }> = []
    mockState.copilotRequestHead = async (headers, body, kind) => {
      received.push({ headers, body, kind })
      return {
        headers: { ...headers, authorization: 'Bearer copilot-tok' },
        path: '/chat/completions',
        upstream: { host: 'api.enterprise.githubcopilot.com', port: 443 },
      }
    }
    const payload = { model: 'gpt-5' }
    const ok = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      copilotKind: 'compaction',
      contentLength: 15,
      primary: PROVIDER_COPILOT,
      requestBody: payload,
      requestPath: '/v1/messages',
      routeKind: 'openai-offload',
      upstream: { host: 'api.githubcopilot.com', port: 443 },
    })
    assert.equal(received.length, 1)
    assert.equal(received[0]?.body, payload)
    assert.equal(received[0]?.kind, 'compaction')
    assert.equal(received[0]?.headers['host'], 'api.githubcopilot.com')
    assert.equal(received[0]?.headers['content-length'], '15')
    assert.deepEqual(ok, {
      kind: 'head',
      headers: {
        host: 'api.githubcopilot.com',
        'content-length': '15',
        authorization: 'Bearer copilot-tok',
      },
      path: '/chat/completions',
      upstream: { host: 'api.enterprise.githubcopilot.com', port: 443 },
    })
  })

  it('handles non-copilot provider credentials and primaryBoundPath routing', async () => {
    mockState.attachProviderCredential = async () => false
    const missing = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_SYNTHETIC,
      requestPath: '/v1/messages',
      routeKind: 'openai-offload',
      upstream: { host: 'api.synthetic.new', port: 443 },
    })
    assert.deepEqual(missing, {
      kind: 'credential-missing',
      provider: PROVIDER_SYNTHETIC,
    })

    mockState.attachProviderCredential = async (headers, primary) => {
      headers['x-bound'] = primary
      return true
    }

    // 1. Non-/v1/messages path passes through unchanged
    const nonMessages = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_FIREWORKS,
      requestPath: '/v1/models?limit=10',
      routeKind: 'openai-offload',
      upstream: { host: 'api.fireworks.ai', port: 443 },
    })
    assert.equal(nonMessages.kind, 'head')
    if (nonMessages.kind === 'head') {
      assert.equal(nonMessages.path, '/v1/models?limit=10')
      assert.equal(nonMessages.headers['host'], 'api.fireworks.ai')
    }

    // 2. /v1/messages with openai-offload maps via OPENAI_CHAT_PATHS
    const offload = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_FIREWORKS,
      requestPath: '/v1/messages?beta=true',
      routeKind: 'openai-offload',
      upstream: { host: 'api.fireworks.ai', port: 443 },
    })
    assert.equal(offload.kind, 'head')
    if (offload.kind === 'head') {
      assert.equal(offload.path, OPENAI_CHAT_PATHS[PROVIDER_FIREWORKS])
    }

    // 3. /v1/messages with alias route maps via PROVIDER_MESSAGES_PATHS
    const alias = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_FIREWORKS,
      requestPath: '/v1/messages',
      routeKind: 'alias',
      upstream: { host: 'api.fireworks.ai', port: 443 },
    })
    assert.equal(alias.kind, 'head')
    if (alias.kind === 'head') {
      assert.equal(alias.path, PROVIDER_MESSAGES_PATHS[PROVIDER_FIREWORKS])
    }

    // 4. /v1/messages when provider lacks entry in PROVIDER_MESSAGES_PATHS falls back to requestPath
    const fallbackPath = await buildUpstreamHead({
      clientHeaders: { host: 'localhost:7778' },
      contentLength: undefined,
      primary: PROVIDER_ODAI,
      requestPath: '/v1/messages?beta=true',
      routeKind: 'alias',
      upstream: { host: '127.0.0.1', port: 8080 },
    })
    assert.equal(fallbackPath.kind, 'head')
    if (fallbackPath.kind === 'head') {
      assert.equal(fallbackPath.path, '/v1/messages?beta=true')
      assert.equal(fallbackPath.headers['host'], '127.0.0.1:8080')
    }
  })
})
