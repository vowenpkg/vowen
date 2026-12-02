import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  HarnessRecord,
  ModelPolicy,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ROUTING_CAPABILITIES,
  ROUTING_FALLBACK_DESTINATIONS,
  ROUTING_HARNESSES,
  ROUTING_MODELS,
  routingCandidates,
  validateRoutingCatalog,
} =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/catalog.mts')
const { OFFLOAD_PROVIDERS } =
  await import('../../../../../../.vowen/scripts/offload/providers.mts')

test('routing catalog exports valid default harnesses, models, and candidates', () => {
  assert.deepEqual(ROUTING_FALLBACK_DESTINATIONS, ['current', 'subagent'])
  assert.deepEqual([...ROUTING_CAPABILITIES].toSorted(), [
    'browser',
    'command',
    'network',
    'read',
    'write',
  ])
  assert.ok(ROUTING_HARNESSES.length > 0)
  assert.ok(ROUTING_MODELS.length > 0)

  validateRoutingCatalog()
  const candidates = routingCandidates()
  assert.equal(candidates.length, ROUTING_MODELS.length)
  for (const candidate of candidates) {
    assert.equal(candidate.id, `${candidate.harness.id}:${candidate.model.id}`)
  }
})

test('validateRoutingCatalog rejects duplicate or unknown harnesses', () => {
  const firstHarness = ROUTING_HARNESSES[0]!

  assert.throws(
    () =>
      validateRoutingCatalog({
        harnesses: [firstHarness, firstHarness],
      }),
    /Duplicate routing harness:/,
  )

  const unknownHarness: HarnessRecord = {
    hybrid: false,
    id: 'unknown-backend' as HarnessRecord['id'],
    probe: 'unknown-backend' as HarnessRecord['probe'],
  }
  assert.throws(
    () => validateRoutingCatalog({ harnesses: [unknownHarness] }),
    /Unknown routing backend:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        harnesses: [{ ...firstHarness, probe: 'codex' }],
      }),
    /Unknown routing backend:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        harnesses: [{ ...firstHarness, hybrid: !firstHarness.hybrid }],
      }),
    /Unknown routing backend:/,
  )
})

test('validateRoutingCatalog rejects duplicate, non-canonical, incomplete, or misconfigured models', () => {
  const firstModel = ROUTING_MODELS[0]!

  assert.throws(
    () => validateRoutingCatalog({ models: [firstModel, firstModel] }),
    /Duplicate routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [{ ...firstModel, id: 'non-canonical-model' }],
      }),
    /Unknown canonical routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [{ ...firstModel, provider: 'openai' }],
      }),
    /Unknown canonical routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [
          {
            ...firstModel,
            allowedHarnesses: [firstModel.allowedHarnesses[0]!, 'codex'],
          },
        ],
      }),
    /Unknown canonical routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [{ ...firstModel, allowedHarnesses: ['claude'] }],
      }),
    /Unknown canonical routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [{ ...firstModel, suitable: '   ' }],
      }),
    /Incomplete routing fitness:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [{ ...firstModel, unsuitable: '' }],
      }),
    /Incomplete routing fitness:/,
  )

  const requiredHarnessId = firstModel.allowedHarnesses[0]!
  assert.throws(
    () =>
      validateRoutingCatalog({
        harnesses: ROUTING_HARNESSES.filter(h => h.id !== requiredHarnessId),
        models: [firstModel],
      }),
    /Unknown harness on routing model:/,
  )

  assert.throws(
    () =>
      validateRoutingCatalog({
        models: [
          {
            ...firstModel,
            requiredCapabilities: [
              'bogus-cap' as ModelPolicy['requiredCapabilities'][number],
            ],
          },
        ],
      }),
    /Unknown routing capability on model:/,
  )
})

test('validateRoutingCatalog throws when a catalog provider has no registered backend', () => {
  const mutableProviders = OFFLOAD_PROVIDERS as Array<
    (typeof OFFLOAD_PROVIDERS)[number]
  >
  const saved = [...mutableProviders]
  try {
    mutableProviders.length = 0
    assert.throws(
      () => validateRoutingCatalog(),
      /No registered routing backend for provider:/,
    )
  } finally {
    mutableProviders.splice(0, mutableProviders.length, ...saved)
  }
})
