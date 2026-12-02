import assert from 'node:assert/strict'
import type { OutgoingHttpHeaders } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { MODEL_EQUIVALENCE } from '../../../../../.vowen/scripts/ai/model/choices.mts'
import {
  COPILOT_MODEL_ENV,
  PROVIDER_COPILOT,
} from '../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'

interface RoutingMockState {
  readCredential?: (slot: string) => Promise<string | undefined>
  transformBodyIfImage?: (
    body: Buffer,
    assess: unknown,
  ) => Promise<{ body: Buffer; transformed: boolean }>
}

const MOCK_KEY = Symbol.for('vowen.routing.test.mocks')
const mockState: RoutingMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const ROUTING_URL = pathToFileURL(
  path.join(AI_DIR, 'balancer/routing.mts'),
).href
const CREDS_URL = pathToFileURL(
  path.join(AI_DIR, 'provider/credentials.mts'),
).href
const PROXY_URL = pathToFileURL(path.join(AI_DIR, 'balancer/proxy.mts')).href
const TRANSPORT_URL = pathToFileURL(
  path.join(AI_DIR, 'balancer/transport.mts'),
).href

const MOCK_CREDS_URL = `${CREDS_URL}?routing-mock=1`
const MOCK_PROXY_URL = `${PROXY_URL}?routing-mock=1`

const MOCK_CREDS_SOURCE = `
export { storeCredentialCommand } from ${JSON.stringify(`${CREDS_URL}?real=1`)}
const state = globalThis[Symbol.for('vowen.routing.test.mocks')]
export async function readCredential(slot) {
  return state.readCredential ? state.readCredential(slot) : undefined
}
`

const MOCK_PROXY_SOURCE = `
import {
  providerWireModelId,
  transformBodyIfImage as realTransformBodyIfImage,
} from ${JSON.stringify(TRANSPORT_URL)}
export { providerWireModelId }
const state = globalThis[Symbol.for('vowen.routing.test.mocks')]
export async function transformBodyIfImage(body, assess) {
  if (state.transformBodyIfImage) {
    return state.transformBodyIfImage(body, assess)
  }
  return realTransformBodyIfImage(body, assess)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ROUTING_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CREDS_URL) {
        return { ...resolved, url: MOCK_CREDS_URL }
      }
      if (resolved.url === PROXY_URL) {
        return { ...resolved, url: MOCK_PROXY_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_CREDS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_CREDS_SOURCE,
      }
    }
    if (url === MOCK_PROXY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_PROXY_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  anthropicModelFamily,
  attachProviderCredential,
  buildImageRetryBody,
  looksLikeImageError,
  mapToPrimaryModel,
  reconnectCommandsFor,
} = await import('../../../../../.vowen/scripts/ai/balancer/routing.mts')

describe('routing', () => {
  beforeEach(() => {
    mockState.readCredential = undefined
    mockState.transformBodyIfImage = undefined
  })

  it('anthropicModelFamily extracts known families case-insensitively and returns undefined otherwise', () => {
    assert.equal(anthropicModelFamily('claude-fable-5-20260101'), 'fable')
    assert.equal(anthropicModelFamily('FABLE'), 'fable')
    assert.equal(anthropicModelFamily('claude-opus-4-6'), 'opus')
    assert.equal(anthropicModelFamily('opus'), 'opus')
    assert.equal(anthropicModelFamily('claude-sonnet-4-6'), 'sonnet')
    assert.equal(anthropicModelFamily('Sonnet'), 'sonnet')
    assert.equal(anthropicModelFamily('claude-haiku-4-5-20251001'), 'haiku')
    assert.equal(anthropicModelFamily('haiku'), 'haiku')
    assert.equal(anthropicModelFamily('gpt-4.1'), undefined)
    assert.equal(anthropicModelFamily(''), undefined)
  })

  it('mapToPrimaryModel maps copilot, odai, opencode rungs, and gauge providers', () => {
    assert.equal(
      mapToPrimaryModel('claude-sonnet-4-6', PROVIDER_COPILOT, {}),
      'gpt-4.1',
    )
    assert.equal(
      mapToPrimaryModel('claude-sonnet-4-6', PROVIDER_COPILOT, {
        [COPILOT_MODEL_ENV]: 'github-copilot/gpt-5',
      }),
      'gpt-5',
    )

    assert.equal(
      mapToPrimaryModel('claude-opus-4-6', PROVIDER_ODAI, {}),
      'local',
    )
    assert.equal(
      mapToPrimaryModel('claude-opus-4-6', PROVIDER_ODAI, {
        ODAI_LLAMA_MODEL: 'qwen3-coder',
      }),
      'qwen3-coder',
    )

    assert.equal(
      mapToPrimaryModel('non-anthropic-model', PROVIDER_FIREWORKS, {}),
      undefined,
    )

    assert.equal(
      mapToPrimaryModel('claude-fable-5', PROVIDER_OPENCODE_ZEN, {}),
      'claude-fable-5',
    )
    assert.equal(
      mapToPrimaryModel('claude-haiku-4-5', PROVIDER_OPENCODE_GO, {}),
      'gpt-6-luna',
    )

    assert.equal(
      mapToPrimaryModel('claude-fable-5', PROVIDER_FIREWORKS, {}),
      MODEL_EQUIVALENCE.leading[PROVIDER_FIREWORKS],
    )
    assert.equal(
      mapToPrimaryModel('claude-opus-4-6', PROVIDER_FIREWORKS, {}),
      MODEL_EQUIVALENCE.reasoning[PROVIDER_FIREWORKS],
    )
    assert.equal(
      mapToPrimaryModel('claude-sonnet-4-6', PROVIDER_SYNTHETIC, {}),
      MODEL_EQUIVALENCE.code[PROVIDER_SYNTHETIC],
    )
    assert.equal(
      mapToPrimaryModel('claude-haiku-4-5', 'openai', {}),
      MODEL_EQUIVALENCE.fast['openai'],
    )
  })

  it('mapToPrimaryModel defaults env to process.env when omitted', () => {
    const previous = process.env['ODAI_LLAMA_MODEL']
    try {
      process.env['ODAI_LLAMA_MODEL'] = 'default-env-llama'
      assert.equal(
        mapToPrimaryModel('claude-sonnet-4-6', PROVIDER_ODAI),
        'default-env-llama',
      )
    } finally {
      if (previous === undefined) {
        delete process.env['ODAI_LLAMA_MODEL']
      } else {
        process.env['ODAI_LLAMA_MODEL'] = previous
      }
    }
  })

  it('attachProviderCredential strips client auth and handles each provider credential slot', async () => {
    const copilotHeaders: OutgoingHttpHeaders = {
      authorization: 'Bearer client',
      'x-api-key': 'sk-ant-client',
    }
    assert.equal(
      await attachProviderCredential(copilotHeaders, PROVIDER_COPILOT),
      false,
    )
    assert.deepEqual(copilotHeaders, {})

    const missingFw: OutgoingHttpHeaders = {
      authorization: 'Bearer client',
      'x-api-key': 'sk-ant-client',
    }
    assert.equal(
      await attachProviderCredential(missingFw, PROVIDER_FIREWORKS),
      false,
    )
    assert.deepEqual(missingFw, {})

    const missingSyn: OutgoingHttpHeaders = { authorization: 'Bearer client' }
    assert.equal(
      await attachProviderCredential(missingSyn, PROVIDER_SYNTHETIC),
      false,
    )
    assert.deepEqual(missingSyn, {})

    const missingGo: OutgoingHttpHeaders = { 'x-api-key': 'sk-ant-client' }
    assert.equal(
      await attachProviderCredential(missingGo, PROVIDER_OPENCODE_GO),
      false,
    )
    assert.deepEqual(missingGo, {})

    const seenSlots: string[] = []
    mockState.readCredential = async slot => {
      seenSlots.push(slot)
      return `secret-${slot}`
    }

    const fwHeaders: OutgoingHttpHeaders = {
      authorization: 'Bearer client',
      'x-api-key': 'sk-ant-client',
    }
    assert.equal(
      await attachProviderCredential(fwHeaders, PROVIDER_FIREWORKS),
      true,
    )
    assert.deepEqual(fwHeaders, {
      'x-fireworks-api-key': 'secret-fireworksApiKey',
    })

    const synHeaders: OutgoingHttpHeaders = { 'x-api-key': 'sk-ant-client' }
    assert.equal(
      await attachProviderCredential(synHeaders, PROVIDER_SYNTHETIC),
      true,
    )
    assert.deepEqual(synHeaders, {
      authorization: 'Bearer secret-syntheticApiKey',
    })

    const goHeaders: OutgoingHttpHeaders = {}
    assert.equal(
      await attachProviderCredential(goHeaders, PROVIDER_OPENCODE_GO),
      true,
    )
    assert.deepEqual(goHeaders, {
      authorization: 'Bearer secret-opencodeGoApiKey',
    })

    const zenHeaders: OutgoingHttpHeaders = {}
    assert.equal(
      await attachProviderCredential(zenHeaders, PROVIDER_OPENCODE_ZEN),
      true,
    )
    assert.deepEqual(zenHeaders, {
      authorization: 'Bearer secret-opencodeZenApiKey',
    })

    assert.deepEqual(seenSlots, [
      'fireworksApiKey',
      'syntheticApiKey',
      'opencodeGoApiKey',
      'opencodeZenApiKey',
    ])

    const odaiHeaders: OutgoingHttpHeaders = {
      authorization: 'Bearer client',
      'x-api-key': 'sk-ant-client',
    }
    assert.equal(
      await attachProviderCredential(odaiHeaders, PROVIDER_ODAI),
      true,
    )
    assert.deepEqual(odaiHeaders, {})
  })

  it('reconnectCommandsFor returns reconnect instructions per provider', () => {
    assert.deepEqual(reconnectCommandsFor(PROVIDER_ANTHROPIC), [
      'pnpm run ai-balancer:auth anthropic',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_COPILOT), [
      'pnpm run ai-balancer:auth github-copilot',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_FIREWORKS), [
      'pnpm run ai-balancer:auth fireworks-ai --method browser',
      'pnpm run setup:credentials -- fireworks-api-key',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_SYNTHETIC), [
      'pnpm run setup:credentials -- synthetic-api-key',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_OPENCODE_GO), [
      'opencode /connect',
      'pnpm run setup:credentials -- opencode-go-api-key',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_OPENCODE_ZEN), [
      'opencode /connect',
      'pnpm run setup:credentials -- opencode-zen-api-key',
    ])
    assert.deepEqual(reconnectCommandsFor(PROVIDER_ODAI), [])
  })

  it('looksLikeImageError detects image-unsupported error messages only', () => {
    assert.equal(
      looksLikeImageError('This model does not support image inputs'),
      true,
    )
    assert.equal(looksLikeImageError('IMAGE content is unsupported'), true)
    assert.equal(looksLikeImageError('Images are not supported here'), true)
    assert.equal(looksLikeImageError('Model does not support tools'), false)
    assert.equal(looksLikeImageError('Image payload too large'), false)
  })

  it('buildImageRetryBody transforms image bodies for anthropic, non-mapped, OpenAI upstreams, and invalid transformed JSON', async () => {
    const imageBody = {
      messages: [
        {
          content: [
            {
              source: {
                data: 'AA==',
                media_type: 'image/png',
                type: 'base64',
              },
              type: 'image',
            },
          ],
          role: 'user',
        },
      ],
      model: 'claude-sonnet-4-6',
    }
    const assess = async () => 'a crisp test screenshot'

    const anthropicBuf = await buildImageRetryBody(
      imageBody,
      'claude-sonnet-4-6',
      PROVIDER_ANTHROPIC,
      assess,
    )
    assert.ok(anthropicBuf)
    const anthropicParsed = JSON.parse(anthropicBuf.toString('utf8')) as {
      messages: Array<{ content: Array<{ text?: string; type: string }> }>
    }
    assert.equal(anthropicParsed.messages[0]?.content[0]?.type, 'text')
    assert.match(
      anthropicParsed.messages[0]?.content[0]?.text ?? '',
      /a crisp test screenshot/,
    )

    const noModelBuf = await buildImageRetryBody(
      imageBody,
      undefined,
      PROVIDER_FIREWORKS,
      assess,
    )
    assert.ok(noModelBuf)
    const noModelParsed = JSON.parse(noModelBuf.toString('utf8')) as {
      messages: Array<{ role: string }>
    }
    assert.equal(noModelParsed.messages[0]?.role, 'user')

    const unmappedBuf = await buildImageRetryBody(
      imageBody,
      'custom-unknown-model',
      PROVIDER_FIREWORKS,
      assess,
    )
    assert.ok(unmappedBuf)
    assert.equal(
      (JSON.parse(unmappedBuf.toString('utf8')) as { model?: string }).model,
      'claude-sonnet-4-6',
    )

    const fwBuf = await buildImageRetryBody(
      imageBody,
      'claude-sonnet-4-6',
      PROVIDER_FIREWORKS,
      assess,
    )
    assert.ok(fwBuf)
    const fwParsed = JSON.parse(fwBuf.toString('utf8')) as {
      messages: Array<{
        content: Array<{ text?: string; type: string }>
        role: string
      }>
      model: string
    }
    assert.equal(
      fwParsed.model,
      MODEL_EQUIVALENCE.code[PROVIDER_FIREWORKS].slice(
        `${PROVIDER_FIREWORKS}/`.length,
      ),
    )
    assert.match(
      fwParsed.messages[0]?.content[0]?.text ?? '',
      /a crisp test screenshot/,
    )

    mockState.transformBodyIfImage = async () => ({
      body: Buffer.from('{not valid json'),
      transformed: true,
    })
    const invalidResult = await buildImageRetryBody(
      imageBody,
      'claude-sonnet-4-6',
      PROVIDER_FIREWORKS,
      assess,
    )
    assert.equal(invalidResult, undefined)
  })
})
