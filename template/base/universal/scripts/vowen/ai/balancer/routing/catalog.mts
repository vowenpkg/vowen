import { BACKENDS } from '@fleet/lib-stable/ai/backends'

import { MODEL_CATALOG } from '../../model-catalog.mts'
import { OFFLOAD_PROVIDERS } from '../../../offload-providers.mts'
import type { GaugeProvider } from '../../../spend/offload.mts'
import type { ProviderCatalog } from '../../model-catalog.mts'
import type {
  HarnessId,
  HarnessRecord,
  ModelPolicy,
  RoutingCandidate,
} from './types.mts'
export const ROUTING_FALLBACK_DESTINATIONS = ['current', 'subagent'] as const
export const ROUTING_CAPABILITIES: ReadonlySet<string> = new Set([
  'browser',
  'command',
  'network',
  'read',
  'write',
] as const)

export const ROUTING_HARNESSES: readonly HarnessRecord[] = Object.values(
  BACKENDS,
).map(backend => ({
  __proto__: null,
  id: backend.name,
  probe: backend.name,
  hybrid: backend.hybrid,
}))

export const ROUTING_MODELS: readonly ModelPolicy[] = Object.entries(
  MODEL_CATALOG,
).flatMap(([provider, catalog]) =>
  catalog.models.map((model, index) => ({
    __proto__: null,
    id: model.id,
    provider: provider as GaugeProvider,
    catalogPriority: index,
    suitable: model.note,
    unsuitable:
      'work outside the capabilities and policy of its registered harness',
    allowedHarnesses: [providerHarness(provider, catalog)],
    requiredCapabilities: [],
  })),
)

function providerHarness(
  provider: string,
  catalog: ProviderCatalog,
): HarnessId {
  const route = OFFLOAD_PROVIDERS.find(entry => {
    return (
      entry.id === provider ||
      (entry.modelPrefix.length > 0 &&
        catalog.models.every(model => model.id.startsWith(entry.modelPrefix)))
    )
  })
  if (route === undefined || BACKENDS[route.cli] === undefined) {
    throw new Error(`No registered routing backend for provider: ${provider}`)
  }
  return route.cli
}

export function validateRoutingCatalog(
  options?:
    | {
        harnesses?: readonly HarnessRecord[] | undefined
        models?: readonly ModelPolicy[] | undefined
      }
    | undefined,
): void {
  const configuration = {
    __proto__: null,
    ...options,
  }
  const { harnesses = ROUTING_HARNESSES, models = ROUTING_MODELS } =
    configuration

  validateRoutingModels(models, routingHarnessIds(harnesses))
}

function routingHarnessIds(harnesses: readonly HarnessRecord[]): Set<string> {
  const harnessIds = new Set<string>()
  for (const harness of harnesses) {
    if (harnessIds.has(harness.id)) {
      throw new Error(`Duplicate routing harness: ${harness.id}`)
    }
    harnessIds.add(harness.id)
    const backend = BACKENDS[harness.id]
    if (
      backend === undefined ||
      harness.probe !== harness.id ||
      harness.hybrid !== backend.hybrid
    ) {
      throw new Error(`Unknown routing backend: ${harness.id}`)
    }
  }
  return harnessIds
}

function canonicalRoutingModels(): Map<
  string,
  { readonly harness: HarnessId; readonly provider: string }
> {
  return new Map(
    Object.entries(MODEL_CATALOG).flatMap(([provider, catalog]) => {
      const harness = providerHarness(provider, catalog)
      return catalog.models.map(
        model => [model.id, { harness, provider }] as const,
      )
    }),
  )
}

function validateRoutingModels(
  models: readonly ModelPolicy[],
  harnessIds: ReadonlySet<string>,
): void {
  const canonicalModels = canonicalRoutingModels()
  const modelIds = new Set<string>()
  for (const model of models) {
    if (modelIds.has(model.id)) {
      throw new Error(`Duplicate routing model: ${model.id}`)
    }
    modelIds.add(model.id)
    const canonical = canonicalModels.get(model.id)
    if (
      canonical === undefined ||
      canonical.provider !== model.provider ||
      model.allowedHarnesses.length !== 1 ||
      model.allowedHarnesses[0] !== canonical.harness
    ) {
      throw new Error(`Unknown canonical routing model: ${model.id}`)
    }
    if (
      model.suitable.trim().length === 0 ||
      model.unsuitable.trim().length === 0
    ) {
      throw new Error(`Incomplete routing fitness: ${model.id}`)
    }
    if (model.allowedHarnesses.some(id => !harnessIds.has(id))) {
      throw new Error(`Unknown harness on routing model: ${model.id}`)
    }
    if (
      model.requiredCapabilities.some(
        capability => !ROUTING_CAPABILITIES.has(capability),
      )
    ) {
      throw new Error(`Unknown routing capability on model: ${model.id}`)
    }
  }
}

export function routingCandidates(): RoutingCandidate[] {
  validateRoutingCatalog()
  return ROUTING_MODELS.flatMap(model =>
    model.allowedHarnesses.map(harnessId => {
      const harness = ROUTING_HARNESSES.find(entry => entry.id === harnessId)!
      return {
        __proto__: null,
        id: `${harness.id}:${model.id}`,
        harness,
        model,
      }
    }),
  )
}
