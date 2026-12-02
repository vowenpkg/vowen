import assert from 'node:assert/strict'
import type { OutgoingHttpHeaders } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { FailoverCandidate } from '../../../../../../.vowen/scripts/ai/balancer/failover/index.mts'
import type { replaceImageInputs } from '../../../../../../.vowen/scripts/ai/balancer/image/inputs.mts'
import type {
  BalancerUpstream,
  UpstreamAddress,
} from '../../../../../../.vowen/scripts/ai/balancer/transport.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_SYNTHETIC,
} from '../../../../../../.vowen/scripts/spend/offload.mts'
import { PROVIDER_COPILOT } from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'

interface FailoverCandidateMockState {
  attachAnthropicCredential?:
    | ((headers: OutgoingHttpHeaders) => Promise<boolean>)
    | undefined
  attachProviderCredential?:
    | ((
        headers: OutgoingHttpHeaders,
        primary: BalancerUpstream,
      ) => Promise<boolean>)
    | undefined
  copilotRequestHead?:
    | ((
        headers: OutgoingHttpHeaders,
        body?: unknown,
      ) => Promise<
        | {
            headers: OutgoingHttpHeaders
            upstream: UpstreamAddress
            path: string
          }
        | undefined
      >)
    | undefined
  transformBodyIfImage?:
    | ((
        body: Buffer,
        assess: Parameters<typeof replaceImageInputs>[1],
      ) => Promise<{ body: Buffer; transformed: boolean }>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.failover-candidate.test.mocks')
const mockState: FailoverCandidateMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const BALANCER_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/balancer')
const TARGET_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'failover/candidate.mts'),
).href
const COPILOT_REQUEST_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'copilot/request.mts'),
).href
const ANTHROPIC_CREDENTIAL_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'anthropic/credential.mts'),
).href
const ROUTING_URL = pathToFileURL(path.join(BALANCER_DIR, 'routing.mts')).href
const TRANSPORT_URL = pathToFileURL(
  path.join(BALANCER_DIR, 'transport.mts'),
).href
const MOCK_QUERY = '?failover-candidate-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${COPILOT_REQUEST_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.failover-candidate.test.mocks')]
export async function copilotRequestHead(headers, body) {
  return state.copilotRequestHead ? state.copilotRequestHead(headers, body) : undefined
}
`,
  ],
  [
    `${ANTHROPIC_CREDENTIAL_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.failover-candidate.test.mocks')]
export async function attachAnthropicCredential(headers) {
  return state.attachAnthropicCredential ? state.attachAnthropicCredential(headers) : false
}
`,
  ],
  [
    `${ROUTING_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.failover-candidate.test.mocks')]
export async function attachProviderCredential(headers, primary) {
  return state.attachProviderCredential ? state.attachProviderCredential(headers, primary) : false
}
`,
  ],
  [
    `${TRANSPORT_URL}${MOCK_QUERY}`,
    `
import * as real from '${TRANSPORT_URL}'
const state = globalThis[Symbol.for('vowen.failover-candidate.test.mocks')]
export const OPENAI_CHAT_PATHS = real.OPENAI_CHAT_PATHS
export const agentForUpstream = real.agentForUpstream
export const providerWireModelId = real.providerWireModelId
export const upstreamHostHeader = real.upstreamHostHeader
export async function transformBodyIfImage(body, assess) {
  if (state.transformBodyIfImage) {
    return state.transformBodyIfImage(body, assess)
  }
  return real.transformBodyIfImage(body, assess)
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

const { buildFailoverAttempt } =
  await import('../../../../../../.vowen/scripts/ai/balancer/failover/candidate.mts')

const noopAssess: Parameters<typeof replaceImageInputs>[1] = async () =>
  'image description'

function makeCandidate(
  overrides: Partial<FailoverCandidate> = {},
): FailoverCandidate {
  return {
    degradeImage: false,
    model: 'accounts/fireworks/models/deepseek-v3',
    primary: PROVIDER_FIREWORKS,
    upstream: { host: 'api.fireworks.ai', port: 443 },
    wireModel: 'fireworks-ai/accounts/fireworks/models/deepseek-v3',
    ...overrides,
  }
}

function makeParsedBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    model: 'claude-sonnet-4-5',
    max_tokens: 128,
    messages: [{ role: 'user', content: 'hello' }],
    ...overrides,
  }
}

describe('buildFailoverAttempt', () => {
  beforeEach(() => {
    mockState.attachAnthropicCredential = undefined
    mockState.attachProviderCredential = undefined
    mockState.copilotRequestHead = undefined
    mockState.transformBodyIfImage = undefined
  })

  it('rejects candidates or models referencing blocked providers', async () => {
    mockState.attachProviderCredential = async () => true
    const base = {
      assess: noopAssess,
      carriesImage: false,
      clientHeaders: { 'content-type': 'application/json' },
      clientPath: '/v1/messages',
    }

    assert.equal(
      await buildFailoverAttempt({
        ...base,
        candidate: makeCandidate({ primary: 'moonshot' as BalancerUpstream }),
        parsed: makeParsedBody(),
      }),
      undefined,
    )
    assert.equal(
      await buildFailoverAttempt({
        ...base,
        candidate: makeCandidate({ wireModel: 'kimi-k2' }),
        parsed: makeParsedBody(),
      }),
      undefined,
    )
    assert.equal(
      await buildFailoverAttempt({
        ...base,
        candidate: makeCandidate({
          upstream: { host: 'api.moonshot.ai', port: 443 },
        }),
        parsed: makeParsedBody(),
      }),
      undefined,
    )
    assert.equal(
      await buildFailoverAttempt({
        ...base,
        candidate: makeCandidate(),
        parsed: makeParsedBody({ model: 'kimi-latest' }),
      }),
      undefined,
    )
  })

  it('handles copilot candidates when auth head resolves or fails', async () => {
    const candidate = makeCandidate({
      primary: PROVIDER_COPILOT,
      upstream: { host: 'api.githubcopilot.com', port: 443 },
      wireModel: 'gpt-4.1',
    })

    mockState.copilotRequestHead = async () => undefined
    assert.equal(
      await buildFailoverAttempt({
        assess: noopAssess,
        candidate,
        carriesImage: false,
        clientHeaders: { authorization: 'Bearer old' },
        clientPath: '/v1/messages',
        parsed: makeParsedBody(),
      }),
      undefined,
    )

    const copilotUpstream = {
      host: 'api.individual.githubcopilot.com',
      port: 443,
    }
    mockState.copilotRequestHead = async headers => ({
      headers: { ...headers, authorization: 'Bearer gh-tok' },
      upstream: copilotUpstream,
      path: '/chat/completions',
    })
    const attempt = await buildFailoverAttempt({
      assess: noopAssess,
      candidate,
      carriesImage: false,
      clientHeaders: { 'content-type': 'application/json' },
      clientPath: '/v1/messages',
      parsed: makeParsedBody(),
    })

    assert.ok(attempt)
    assert.equal(attempt.path, '/chat/completions')
    assert.deepEqual(attempt.upstream, copilotUpstream)
    assert.equal(attempt.headers['authorization'], 'Bearer gh-tok')
    assert.equal(attempt.headers['host'], 'api.individual.githubcopilot.com')
    assert.equal(attempt.headers['content-length'], String(attempt.body.length))
    const sent = JSON.parse(attempt.body.toString('utf8')) as Record<
      string,
      unknown
    >
    assert.equal(sent['model'], 'gpt-4.1')
  })

  it('prepares Anthropic floor attempts intact and rejects when credential fails', async () => {
    const candidate = makeCandidate({
      model: 'claude-sonnet-4-5',
      primary: PROVIDER_ANTHROPIC,
      upstream: { host: '127.0.0.1', port: 9000 },
      wireModel: 'claude-sonnet-4-5',
    })

    mockState.attachAnthropicCredential = async () => false
    assert.equal(
      await buildFailoverAttempt({
        assess: noopAssess,
        candidate,
        carriesImage: false,
        clientHeaders: { 'x-api-key': 'ai-balancer' },
        clientPath: '/v1/messages?beta=true',
        parsed: makeParsedBody(),
      }),
      undefined,
    )

    mockState.attachAnthropicCredential = async headers => {
      headers['x-api-key'] = 'sk-ant-real'
      return true
    }
    const parsed = makeParsedBody()
    const attempt = await buildFailoverAttempt({
      assess: noopAssess,
      candidate,
      carriesImage: false,
      clientHeaders: { 'x-api-key': 'ai-balancer' },
      clientPath: '/v1/messages?beta=true',
      parsed,
    })

    assert.ok(attempt)
    assert.equal(attempt.path, '/v1/messages?beta=true')
    assert.equal(attempt.headers['x-api-key'], 'sk-ant-real')
    assert.equal(attempt.headers['host'], '127.0.0.1:9000')
    assert.deepEqual(JSON.parse(attempt.body.toString('utf8')), parsed)
  })

  it('handles Fireworks, Synthetic, unknown primaries, and missing provider credentials', async () => {
    mockState.attachProviderCredential = async () => false
    assert.equal(
      await buildFailoverAttempt({
        assess: noopAssess,
        candidate: makeCandidate(),
        carriesImage: false,
        clientHeaders: {},
        clientPath: '/v1/messages',
        parsed: makeParsedBody(),
      }),
      undefined,
    )

    mockState.attachProviderCredential = async (headers, primary) => {
      headers['authorization'] = `Bearer key-${primary}`
      return true
    }

    const fwAttempt = await buildFailoverAttempt({
      assess: noopAssess,
      candidate: makeCandidate(),
      carriesImage: false,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: makeParsedBody(),
    })
    assert.ok(fwAttempt)
    assert.equal(fwAttempt.path, '/inference/v1/chat/completions')
    const fwBody = JSON.parse(fwAttempt.body.toString('utf8')) as Record<
      string,
      unknown
    >
    assert.equal(fwBody['model'], 'accounts/fireworks/models/deepseek-v3')
    assert.equal(fwBody['context_length_exceeded_behavior'], 'error')

    const synAttempt = await buildFailoverAttempt({
      assess: noopAssess,
      candidate: makeCandidate({
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'api.synthetic.new', port: 443 },
        wireModel: 'synthetic/hf:zai-org/GLM-4.7',
      }),
      carriesImage: false,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: makeParsedBody(),
    })
    assert.ok(synAttempt)
    assert.equal(synAttempt.path, '/openai/v1/chat/completions')

    const fallbackAttempt = await buildFailoverAttempt({
      assess: noopAssess,
      candidate: makeCandidate({
        primary: 'custom-openai' as BalancerUpstream,
        upstream: { host: '127.0.0.1', port: 8089 },
        wireModel: 'custom-model',
      }),
      carriesImage: false,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: makeParsedBody(),
    })
    assert.ok(fallbackAttempt)
    assert.equal(fallbackAttempt.path, '/v1/chat/completions')
    const fallbackBody = JSON.parse(
      fallbackAttempt.body.toString('utf8'),
    ) as Record<string, unknown>
    assert.equal(fallbackBody['context_length_exceeded_behavior'], undefined)
  })

  it('degrades images when requested and falls back when transform skips or yields invalid JSON', async () => {
    mockState.attachAnthropicCredential = async () => true
    mockState.attachProviderCredential = async () => true

    // Not transformed (carriesImage=true, degradeImage=true, but no Anthropic image block left after OpenAI conversion)
    const imageParsed = makeParsedBody({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'AAAA',
              },
            },
          ],
        },
      ],
    })
    const untransformed = await buildFailoverAttempt({
      assess: noopAssess,
      candidate: makeCandidate({ degradeImage: true }),
      carriesImage: true,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: imageParsed,
    })
    assert.ok(untransformed)

    // Transformed via real transformBodyIfImage on Anthropic-shaped body
    const anthropicDegraded = await buildFailoverAttempt({
      assess: async () => 'A screenshot of a terminal',
      candidate: makeCandidate({
        degradeImage: true,
        primary: PROVIDER_ANTHROPIC,
        upstream: { host: 'api.anthropic.com', port: 443 },
        wireModel: 'claude-sonnet-4-5',
      }),
      carriesImage: true,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: imageParsed,
    })
    assert.ok(anthropicDegraded)
    assert.match(
      anthropicDegraded.body.toString('utf8'),
      /A screenshot of a terminal/,
    )

    // Invalid JSON from transformBodyIfImage falls back to candidateBody
    mockState.transformBodyIfImage = async () => ({
      body: Buffer.from('{invalid-json'),
      transformed: true,
    })
    const malformedFallback = await buildFailoverAttempt({
      assess: noopAssess,
      candidate: makeCandidate({ degradeImage: true }),
      carriesImage: true,
      clientHeaders: {},
      clientPath: '/v1/messages',
      parsed: makeParsedBody(),
    })
    assert.ok(malformedFallback)
    const fallbackBody = JSON.parse(
      malformedFallback.body.toString('utf8'),
    ) as Record<string, unknown>
    assert.equal(fallbackBody['model'], 'accounts/fireworks/models/deepseek-v3')
  })
})
