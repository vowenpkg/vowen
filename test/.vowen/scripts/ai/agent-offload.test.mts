import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { AgentRoute } from '../../../../.vowen/scripts/ai/agent-offload.mts'
import type { GaugeProvider } from '../../../../.vowen/scripts/spend/offload.mts'

interface OffloadMockState {
  selectedModel?: ((provider: GaugeProvider) => string) | undefined
}

const MOCK_KEY = Symbol.for('vowen.agent-offload.test.mocks')
const mockState: OffloadMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const TARGET_URL = pathToFileURL(path.join(AI_DIR, 'agent-offload.mts')).href
const MODEL_CHOICES_URL = pathToFileURL(
  path.join(AI_DIR, 'model/choices.mts'),
).href
const MOCK_QUERY = '?agent-offload-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.agent-offload.test.mocks')]
export function selectedModel(provider) {
  if (state.selectedModel) {
    return state.selectedModel(provider)
  }
  return provider === 'fireworks-ai'
    ? 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731'
    : 'synthetic/hf:openai/gpt-oss-120b'
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === MODEL_CHOICES_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${MODEL_CHOICES_URL}${MOCK_QUERY}`) {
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
  AGENT_ROUTES,
  modelForRoute,
  offloadCommand,
  providerOfModel,
  routeForAgent,
} = await import('../../../../.vowen/scripts/ai/agent-offload.mts')
const { PROVIDER_FIREWORKS, PROVIDER_SYNTHETIC } =
  await import('../../../../.vowen/scripts/spend/offload.mts')

describe('agent-offload', () => {
  beforeEach(() => {
    mockState.selectedModel = undefined
  })

  it('declares routes for mechanical agents and excludes security-reviewer', () => {
    const names = AGENT_ROUTES.map(route => route.agent)
    assert.deepEqual(names, [
      'code-reviewer',
      'fix',
      'refactor-cleaner',
      'pr-feedback',
      'pr-open',
      'pr-review',
    ])
    assert.equal(routeForAgent('security-reviewer'), undefined)
    assert.equal(routeForAgent('nonexistent-agent'), undefined)
    for (const route of AGENT_ROUTES) {
      assert.equal(routeForAgent(route.agent), route)
    }
    assert.equal(
      routeForAgent('fix')?.model,
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )
    assert.equal(
      routeForAgent('refactor-cleaner')?.model,
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )
    assert.equal(
      routeForAgent('pr-open')?.model,
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )
  })

  it('maps model id prefixes to gauge providers', () => {
    assert.equal(
      providerOfModel('fireworks-ai/accounts/fireworks/models/kimi-k2p7-code'),
      PROVIDER_FIREWORKS,
    )
    assert.equal(
      providerOfModel('synthetic/hf:zai-org/GLM-5.2'),
      PROVIDER_SYNTHETIC,
    )
    assert.equal(providerOfModel(''), undefined)
    assert.equal(providerOfModel('anthropic/claude-opus'), undefined)
  })

  it('resolves modelForRoute via selectedModel or falls back to route.model', () => {
    const codexRoute = routeForAgent('pr-review')
    assert.ok(codexRoute)
    assert.equal(modelForRoute(codexRoute), '')

    const customUnprefixedRoute: AgentRoute = {
      agent: 'custom',
      backend: 'opencode',
      model: 'local/custom-model',
      why: 'custom',
      writes: false,
    }
    assert.equal(modelForRoute(customUnprefixedRoute), 'local/custom-model')

    const seenProviders: GaugeProvider[] = []
    mockState.selectedModel = provider => {
      seenProviders.push(provider)
      return `${provider}/picked-model`
    }

    const opencodeRoute = routeForAgent('code-reviewer')
    assert.ok(opencodeRoute)
    assert.equal(modelForRoute(opencodeRoute), 'fireworks-ai/picked-model')

    const syntheticRoute: AgentRoute = {
      agent: 'synthetic-agent',
      backend: 'opencode',
      model: 'synthetic/hf:openai/gpt-oss-120b',
      why: 'synthetic',
      writes: false,
    }
    assert.equal(modelForRoute(syntheticRoute), 'synthetic/picked-model')
    assert.deepEqual(seenProviders, [PROVIDER_FIREWORKS, PROVIDER_SYNTHETIC])
  })

  it('builds codex and opencode offload commands with proper flag ordering', () => {
    const prReview = routeForAgent('pr-review')
    assert.ok(prReview)
    assert.deepEqual(offloadCommand(prReview, 'review this PR'), {
      args: [
        '--sandbox',
        'read-only',
        '--ask-for-approval',
        'never',
        'exec',
        'review this PR',
      ],
      bin: 'codex',
    })

    const prFeedback = routeForAgent('pr-feedback')
    assert.ok(prFeedback)
    assert.deepEqual(offloadCommand(prFeedback, 'address comments'), {
      args: [
        '--sandbox',
        'workspace-write',
        '--ask-for-approval',
        'never',
        'exec',
        'address comments',
      ],
      bin: 'codex',
    })

    mockState.selectedModel = () =>
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro'
    const fixRoute = routeForAgent('fix')
    assert.ok(fixRoute)
    assert.deepEqual(offloadCommand(fixRoute, 'apply fix'), {
      args: [
        'run',
        '-m',
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
        'apply fix',
      ],
      bin: 'opencode',
    })
  })
})
