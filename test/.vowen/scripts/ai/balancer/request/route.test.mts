import assert from 'node:assert/strict'
import process from 'node:process'
import test, { mock } from 'node:test'

import { PROVIDER_COPILOT } from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'
import { BLOCKED_PROVIDER_MESSAGE } from '../../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'
import { resolveBalancerRoute } from '../../../../../../.vowen/scripts/ai/balancer/request/route.mts'
import type { BalancerRouteConfig } from '../../../../../../.vowen/scripts/ai/balancer/request/route.mts'
import { PROVIDER_UPSTREAMS } from '../../../../../../.vowen/scripts/ai/balancer/transport.mts'
import { IMAGE_ASSESSOR_MODEL } from '../../../../../../.vowen/scripts/ai/model/choices.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../../.vowen/scripts/spend/offload.mts'

const DEFAULT_UPSTREAM = { host: 'api.anthropic.com', port: 443 }

function imageBody(model = 'claude-sonnet-4-6'): {
  body: Buffer
  parsed: Record<string, unknown>
} {
  const parsed: Record<string, unknown> = {
    max_tokens: 128,
    messages: [
      {
        content: [
          {
            source: {
              data: 'ZmFrZQ==',
              media_type: 'image/png',
              type: 'base64',
            },
            type: 'image',
          },
          { text: 'describe', type: 'text' },
        ],
        role: 'user',
      },
    ],
    model,
  }
  return { body: Buffer.from(JSON.stringify(parsed)), parsed }
}

function textBody(model = 'claude-sonnet-4-6'): {
  body: Buffer
  parsed: Record<string, unknown>
} {
  const parsed: Record<string, unknown> = {
    max_tokens: 128,
    messages: [{ content: 'hello', role: 'user' }],
    model,
  }
  return { body: Buffer.from(JSON.stringify(parsed)), parsed }
}

function makeConfig(
  overrides: Partial<BalancerRouteConfig> = {},
): BalancerRouteConfig {
  const { body, parsed } = textBody()
  return {
    assess: async () => 'image caption',
    body,
    carriesImage: false,
    family: 'sonnet',
    hasInjectedUpstream: false,
    isAnthropicRequest: true,
    model: 'claude-sonnet-4-6',
    parsed,
    primary: PROVIDER_FIREWORKS,
    upstream: DEFAULT_UPSTREAM,
    ...overrides,
  }
}

test('resolveBalancerRoute rejects blocked vendor references', async () => {
  await assert.rejects(
    () =>
      resolveBalancerRoute(
        makeConfig({
          model: 'kimi-k2',
        }),
      ),
    { message: BLOCKED_PROVIDER_MESSAGE },
  )
  await assert.rejects(
    () =>
      resolveBalancerRoute(
        makeConfig({
          upstream: { host: 'api.moonshot.ai', port: 443 },
        }),
      ),
    { message: BLOCKED_PROVIDER_MESSAGE },
  )
})

test('resolveBalancerRoute offloads Anthropic requests to Fireworks and Synthetic', async () => {
  const fw = await resolveBalancerRoute(makeConfig())
  assert.equal(fw.kind, 'openai-offload')
  assert.equal(fw.transformed, false)
  assert.deepEqual(fw.upstream, PROVIDER_UPSTREAMS[PROVIDER_FIREWORKS])
  const fwJson = JSON.parse(fw.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(fwJson['model'], 'accounts/fireworks/models/gpt-oss-120b')
  assert.equal(fwJson['context_length_exceeded_behavior'], 'error')

  const { body, parsed } = textBody('claude-haiku-4-5')
  const syn = await resolveBalancerRoute(
    makeConfig({
      body,
      family: 'haiku',
      model: 'claude-haiku-4-5',
      parsed,
      primary: PROVIDER_SYNTHETIC,
    }),
  )
  assert.equal(syn.kind, 'openai-offload')
  assert.equal(syn.transformed, false)
  assert.deepEqual(syn.upstream, PROVIDER_UPSTREAMS[PROVIDER_SYNTHETIC])
  const synJson = JSON.parse(syn.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(synJson['model'], 'hf:openai/gpt-oss-120b')
  assert.equal(synJson['context_length_exceeded_behavior'], undefined)
})

test('resolveBalancerRoute swaps to a vision seat on Fireworks and Synthetic when carrying an image', async () => {
  const { body, parsed } = imageBody('claude-sonnet-4-6')
  let assessed = 0
  const fw = await resolveBalancerRoute(
    makeConfig({
      assess: async () => {
        assessed += 1
        return 'should not run'
      },
      body,
      carriesImage: true,
      parsed,
      primary: PROVIDER_FIREWORKS,
    }),
  )
  assert.equal(assessed, 0)
  assert.equal(fw.kind, 'openai-offload')
  assert.equal(fw.transformed, false)
  const fwJson = JSON.parse(fw.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(fwJson['model'], 'accounts/fireworks/models/qwen3p7-plus')

  const syn = await resolveBalancerRoute(
    makeConfig({
      body,
      carriesImage: true,
      parsed,
      primary: PROVIDER_SYNTHETIC,
    }),
  )
  assert.equal(syn.kind, 'openai-offload')
  assert.equal(syn.transformed, false)
  const synJson = JSON.parse(syn.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(synJson['model'], 'hf:Qwen/Qwen3.6-27B')
})

test('resolveBalancerRoute keeps image intact when roleModel natively reads images', async t => {
  const prev = process.env['ODAI_LLAMA_MODEL']
  process.env['ODAI_LLAMA_MODEL'] = IMAGE_ASSESSOR_MODEL
  t.after(() => {
    if (prev === undefined) {
      delete process.env['ODAI_LLAMA_MODEL']
    } else {
      process.env['ODAI_LLAMA_MODEL'] = prev
    }
  })

  const { body, parsed } = imageBody('claude-sonnet-4-6')
  const route = await resolveBalancerRoute(
    makeConfig({
      body,
      carriesImage: true,
      parsed,
      primary: PROVIDER_ODAI,
    }),
  )
  assert.equal(route.kind, 'openai-offload')
  assert.equal(route.transformed, false)
  const json = JSON.parse(route.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(json['model'], IMAGE_ASSESSOR_MODEL)
})

test('resolveBalancerRoute degrades image via OCR when no vision seat exists, and handles no-op / parse errors', async t => {
  const { body, parsed } = imageBody('claude-sonnet-4-6')
  const goRoute = await resolveBalancerRoute(
    makeConfig({
      assess: async () => 'terminal screenshot',
      body,
      carriesImage: true,
      parsed,
      primary: PROVIDER_OPENCODE_GO,
    }),
  )
  assert.equal(goRoute.kind, 'openai-offload')
  assert.equal(goRoute.transformed, true)
  assert.deepEqual(goRoute.upstream, PROVIDER_UPSTREAMS[PROVIDER_OPENCODE_GO])
  const goJson = JSON.parse(goRoute.forwarded.toString('utf8')) as {
    messages: Array<{
      content: Array<{ text?: string; type: string }> | string
    }>
    model: string
  }
  assert.equal(goJson.model, 'grok-4.6')
  assert.match(JSON.stringify(goJson.messages), /terminal screenshot/)

  // carriesImage true but body has no base64 image -> transformBodyIfImage returns transformed: false
  const textOnly = textBody('claude-sonnet-4-6')
  const noTransform = await resolveBalancerRoute(
    makeConfig({
      body: textOnly.body,
      carriesImage: true,
      parsed: textOnly.parsed,
      primary: PROVIDER_OPENCODE_ZEN,
    }),
  )
  assert.equal(noTransform.kind, 'openai-offload')
  assert.equal(noTransform.transformed, false)

  // Defensive JSON.parse catch inside ocrDegradedBody
  const originalParse = JSON.parse
  let parseCalls = 0
  const parseStub = mock.method(
    JSON,
    'parse',
    (
      text: string,
      reviver?: (this: unknown, key: string, value: unknown) => unknown,
    ) => {
      parseCalls += 1
      if (parseCalls === 2) {
        throw new SyntaxError('unexpected parse failure')
      }
      return originalParse(text, reviver) as unknown
    },
  )
  t.after(() => parseStub.mock.restore())

  const catchFallback = await resolveBalancerRoute(
    makeConfig({
      assess: async () => 'diagram',
      body,
      carriesImage: true,
      parsed,
      primary: PROVIDER_OPENCODE_GO,
    }),
  )
  assert.equal(catchFallback.kind, 'openai-offload')
  assert.equal(catchFallback.transformed, false)
})

test('resolveBalancerRoute handles github-copilot offload for gpt-4.1 and non-Anthropic models', async () => {
  const { body, parsed } = imageBody('claude-sonnet-4-6')
  const copilotClaude = await resolveBalancerRoute(
    makeConfig({
      body,
      carriesImage: true,
      family: 'sonnet',
      isAnthropicRequest: false,
      model: 'claude-sonnet-4-6',
      parsed,
      primary: PROVIDER_COPILOT,
    }),
  )
  assert.equal(copilotClaude.kind, 'openai-offload')
  assert.equal(copilotClaude.transformed, false)
  assert.deepEqual(copilotClaude.upstream, PROVIDER_UPSTREAMS[PROVIDER_COPILOT])
  const claudeJson = JSON.parse(
    copilotClaude.forwarded.toString('utf8'),
  ) as Record<string, unknown>
  assert.equal(claudeJson['model'], 'gpt-4.1')

  const nonAnthropicImg = imageBody('gpt-4o')
  const copilotOcr = await resolveBalancerRoute(
    makeConfig({
      assess: async () => 'chart',
      body: nonAnthropicImg.body,
      carriesImage: true,
      family: undefined,
      isAnthropicRequest: true,
      model: 'gpt-4o',
      parsed: nonAnthropicImg.parsed,
      primary: PROVIDER_COPILOT,
    }),
  )
  assert.equal(copilotOcr.kind, 'openai-offload')
  assert.equal(copilotOcr.transformed, true)
  const ocrJson = JSON.parse(copilotOcr.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(ocrJson['model'], 'gpt-4o')
})

test('resolveBalancerRoute handles aliasFallbackRoute when mapToPrimaryModel returns undefined', async () => {
  const { body, parsed } = textBody('glm-fast-latest')
  const fwAlias = await resolveBalancerRoute(
    makeConfig({
      body,
      family: undefined,
      isAnthropicRequest: true,
      model: 'glm-fast-latest',
      parsed,
      primary: PROVIDER_FIREWORKS,
    }),
  )
  assert.equal(fwAlias.kind, 'alias-intact')
  assert.equal(fwAlias.forwarded, body)
  assert.equal(fwAlias.transformed, false)
  assert.deepEqual(fwAlias.upstream, PROVIDER_UPSTREAMS[PROVIDER_FIREWORKS])

  const synPassthrough = await resolveBalancerRoute(
    makeConfig({
      body,
      family: undefined,
      isAnthropicRequest: true,
      model: 'glm-fast-latest',
      parsed,
      primary: PROVIDER_SYNTHETIC,
      upstream: DEFAULT_UPSTREAM,
    }),
  )
  assert.equal(synPassthrough.kind, 'passthrough')
  assert.equal(synPassthrough.forwarded, body)
  assert.equal(synPassthrough.transformed, false)
  assert.deepEqual(synPassthrough.upstream, DEFAULT_UPSTREAM)
})

test('resolveBalancerRoute handles aliasIntactRoute with and without context-window suffixes', async () => {
  const plain = textBody('glm-fast-latest')
  const plainRoute = await resolveBalancerRoute(
    makeConfig({
      body: plain.body,
      family: undefined,
      hasInjectedUpstream: false,
      isAnthropicRequest: false,
      model: 'glm-fast-latest',
      parsed: plain.parsed,
      primary: PROVIDER_FIREWORKS,
    }),
  )
  assert.equal(plainRoute.kind, 'alias-intact')
  assert.equal(plainRoute.forwarded, plain.body)
  assert.equal(plainRoute.transformed, false)
  assert.deepEqual(plainRoute.upstream, PROVIDER_UPSTREAMS[PROVIDER_FIREWORKS])

  const suffixed = textBody('glm-fast-latest[1m]')
  const suffixedRoute = await resolveBalancerRoute(
    makeConfig({
      body: suffixed.body,
      family: undefined,
      hasInjectedUpstream: false,
      isAnthropicRequest: false,
      model: 'glm-fast-latest[1m]',
      parsed: suffixed.parsed,
      primary: PROVIDER_OPENCODE_ZEN,
    }),
  )
  assert.equal(suffixedRoute.kind, 'alias-intact')
  assert.equal(suffixedRoute.transformed, false)
  assert.deepEqual(
    suffixedRoute.upstream,
    PROVIDER_UPSTREAMS[PROVIDER_OPENCODE_ZEN],
  )
  const json = JSON.parse(suffixedRoute.forwarded.toString('utf8')) as Record<
    string,
    unknown
  >
  assert.equal(json['model'], 'glm-fast-latest')
})

test('resolveBalancerRoute handles passthroughRoute with and without images', async () => {
  const plain = textBody('claude-sonnet-4-6')
  const noImage = await resolveBalancerRoute(
    makeConfig({
      body: plain.body,
      carriesImage: false,
      primary: PROVIDER_ANTHROPIC,
    }),
  )
  assert.equal(noImage.kind, 'passthrough')
  assert.equal(noImage.forwarded, plain.body)
  assert.equal(noImage.transformed, false)
  assert.deepEqual(noImage.upstream, DEFAULT_UPSTREAM)

  const img = imageBody('claude-sonnet-4-6')
  const anthropicIntact = await resolveBalancerRoute(
    makeConfig({
      body: img.body,
      carriesImage: true,
      isAnthropicRequest: true,
      parsed: img.parsed,
      primary: PROVIDER_ANTHROPIC,
    }),
  )
  assert.equal(anthropicIntact.kind, 'passthrough')
  assert.equal(anthropicIntact.forwarded, img.body)
  assert.equal(anthropicIntact.transformed, false)

  const nonAnthropicImgOcr = await resolveBalancerRoute(
    makeConfig({
      assess: async () => 'ocr text',
      body: img.body,
      carriesImage: true,
      isAnthropicRequest: false,
      model: 'custom-model',
      parsed: img.parsed,
      primary: PROVIDER_ANTHROPIC,
    }),
  )
  assert.equal(nonAnthropicImgOcr.kind, 'passthrough')
  assert.equal(nonAnthropicImgOcr.transformed, true)
  assert.match(nonAnthropicImgOcr.forwarded.toString('utf8'), /ocr text/)

  // Missing model/parsed or injected upstream falls through to passthrough with no image transform
  const injectedNoTransform = await resolveBalancerRoute(
    makeConfig({
      body: plain.body,
      carriesImage: true,
      hasInjectedUpstream: true,
      isAnthropicRequest: false,
      model: undefined,
      parsed: undefined,
      primary: PROVIDER_FIREWORKS,
    }),
  )
  assert.equal(injectedNoTransform.kind, 'passthrough')
  assert.equal(injectedNoTransform.forwarded, plain.body)
  assert.equal(injectedNoTransform.transformed, false)
})
