import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { BackendProbe } from '../../../../../../.vowen/scripts/ai/backends/status.mts'

interface RuntimeMockState {
  listModels: (provider: string) => Promise<string[] | undefined>
  probeBackends: () => Promise<BackendProbe>
}

const MOCK_KEY = Symbol.for('vowen.test.routingRuntimeMocks')
const defaultProbe: BackendProbe = {
  anthropicKeyed: true,
  codexAuthed: true,
  installed: new Set(['claude', 'codex', 'kimi', 'opencode']),
  odaiBin: undefined,
  opencodeProviders: new Set(['fireworks', 'synthetic']),
  rejectedProviders: new Set(),
}
const mockState: RuntimeMockState = {
  listModels: async () => undefined,
  probeBackends: async () => defaultProbe,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const OFFLOAD_PROVIDERS_URL = new URL(
  '../../../../../../.vowen/scripts/offload/providers.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:routing-runtime-backends-status') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.routingRuntimeMocks')]
          export async function probeAiBackends() {
            return await state.probeBackends()
          }
        `,
      }
    }
    if (url === 'mock:routing-runtime-provider-models') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.routingRuntimeMocks')]
          export async function listProviderModels(provider) {
            return await state.listModels(provider)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ai/balancer/routing/runtime.mts',
      )
    ) {
      if (specifier === '../../../ai-backends-status.mts') {
        return {
          shortCircuit: true,
          url: 'mock:routing-runtime-backends-status',
        }
      }
      if (specifier === '../../provider/models.mts') {
        return {
          shortCircuit: true,
          url: 'mock:routing-runtime-provider-models',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { BACKENDS } =
  await import('../../../../../../.vowen/scripts/ai/backends/index.mts')
const { ROUTING_HARNESSES, ROUTING_MODELS } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/catalog.mts')
const { probeRoutingAvailability } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/runtime.mts')

test.after(() => {
  hooks.deregister()
})

test('probeRoutingAvailability uses default dependencies and handles empty model list responses', async t => {
  const prevCodexModel = process.env['CODEX_MODEL']
  t.after(() => {
    if (prevCodexModel === undefined) {
      delete process.env['CODEX_MODEL']
    } else {
      process.env['CODEX_MODEL'] = prevCodexModel
    }
  })

  process.env['CODEX_MODEL'] = 'gpt-6-luna'
  mockState.probeBackends = async () => ({
    anthropicKeyed: true,
    codexAuthed: true,
    installed: new Set(['claude', 'codex', 'opencode']),
    odaiBin: undefined,
    opencodeProviders: new Set(['fireworks']),
    rejectedProviders: new Set(),
  })
  mockState.listModels = async () => undefined

  const availability = await probeRoutingAvailability()

  assert.deepEqual(availability.harnesses.get('codex'), {
    installed: true,
    authenticated: true,
  })
  assert.deepEqual(availability.harnesses.get('claude'), {
    installed: true,
    authenticated: true,
  })
  assert.deepEqual(availability.harnesses.get('kimi'), {
    installed: false,
    authenticated: false,
  })
  const opencode = availability.harnesses.get('opencode')
  assert.equal(opencode?.installed, true)
  assert.equal(opencode?.authenticated, true)
  assert.equal(opencode?.networkAccess, 'required')
  assert.ok(opencode?.capabilities?.includes('read'))
  assert.ok(opencode?.capabilities?.includes('write'))

  assert.equal(availability.models.get('gpt-6-luna')?.available, true)
  assert.equal(availability.models.get('gpt-6-sol')?.available, false)
  assert.equal(
    availability.models.get(
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )?.available,
    false,
  )
})

test('probeRoutingAvailability evaluates explicit dependencies, rejected providers, and model availability', async () => {
  const fireworksId = ROUTING_MODELS.find(
    model => model.provider === 'fireworks-ai',
  )!.id
  const syntheticId = ROUTING_MODELS.find(
    model => model.provider === 'synthetic',
  )!.id

  const availability = await probeRoutingAvailability({
    codexModel: () => 'gpt-6-sol',
    listModels: async provider =>
      provider === 'synthetic' ? [syntheticId] : [fireworksId],
    probeBackends: async () => ({
      anthropicKeyed: false,
      codexAuthed: false,
      installed: new Set(['opencode']),
      odaiBin: '/usr/local/bin/odai',
      opencodeProviders: new Set(['fireworks', 'synthetic']),
      rejectedProviders: new Set(['fireworks']),
    }),
  })

  assert.deepEqual(availability.harnesses.get('codex'), {
    installed: false,
    authenticated: false,
  })
  assert.deepEqual(availability.harnesses.get('claude'), {
    installed: false,
    authenticated: false,
  })
  assert.equal(availability.harnesses.get('opencode')?.authenticated, true)

  assert.equal(availability.models.get(fireworksId)?.available, false)
  assert.equal(availability.models.get(syntheticId)?.available, true)
  assert.equal(availability.models.get(syntheticId)?.inputCostPerMtok, 0)
  assert.equal(availability.models.get('gpt-6-sol')?.available, false)
})

test('probeRoutingAvailability reports opencode unauthenticated when opencode is absent or providers fail', async () => {
  const availability = await probeRoutingAvailability({
    codexModel: () => undefined,
    listModels: async () => ['unused'],
    probeBackends: async () => ({
      anthropicKeyed: false,
      codexAuthed: true,
      installed: new Set(['codex']),
      odaiBin: undefined,
      opencodeProviders: new Set(['fireworks', 'synthetic']),
      rejectedProviders: new Set(),
    }),
  })

  assert.equal(availability.harnesses.get('opencode')?.installed, false)
  assert.equal(availability.harnesses.get('opencode')?.authenticated, false)
  assert.equal(availability.models.get('gpt-6-luna')?.available, false)
  assert.equal(
    availability.models.get(
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )?.available,
    false,
  )
})

test('probeRoutingAvailability handles missing codex harness and missing --model flag in canonicalCodexModel', async t => {
  t.mock.method(BACKENDS.codex, 'run', () => ({
    argv: ['exec', '--full-auto'],
    outMode: 'file' as const,
  }))
  const noFlagAvailability = await probeRoutingAvailability({
    listModels: async () => [],
    probeBackends: async () => ({
      anthropicKeyed: false,
      codexAuthed: true,
      installed: new Set(['codex']),
      odaiBin: undefined,
      opencodeProviders: new Set(),
      rejectedProviders: new Set(),
    }),
  })
  assert.equal(noFlagAvailability.models.get('gpt-6-luna')?.available, false)

  const mutableHarnesses = ROUTING_HARNESSES as Array<
    (typeof ROUTING_HARNESSES)[number]
  >
  const codexIndex = mutableHarnesses.findIndex(
    harness => harness.id === 'codex',
  )
  assert.ok(codexIndex >= 0)
  const [removed] = mutableHarnesses.splice(codexIndex, 1)
  t.after(() => {
    if (removed !== undefined) {
      mutableHarnesses.splice(codexIndex, 0, removed)
    }
  })

  const missingHarnessAvailability = await probeRoutingAvailability({
    listModels: async () => [],
    probeBackends: async () => ({
      anthropicKeyed: false,
      codexAuthed: true,
      installed: new Set(['codex']),
      odaiBin: undefined,
      opencodeProviders: new Set(),
      rejectedProviders: new Set(),
    }),
  })
  assert.equal(missingHarnessAvailability.harnesses.has('codex'), false)
  assert.equal(
    missingHarnessAvailability.models.get('gpt-6-luna')?.available,
    false,
  )
})
