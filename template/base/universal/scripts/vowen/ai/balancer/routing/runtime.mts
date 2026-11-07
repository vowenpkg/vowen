import { BACKENDS } from '@fleet/lib-stable/ai/backends'
import { probeAiBackends } from '../../../ai-backends-status.mts'
import { loadPricing } from '../../../estimate-ai-cost.mts'
import { AGENT_ROUTES } from '../../agent-offload.mts'
import { listProviderModels } from '../../provider-models.mts'
import { contextWindowFor } from '../context-budget.mts'
import { costFor } from '../pick-image-assessor.mts'
import { ROUTING_HARNESSES, ROUTING_MODELS } from './catalog.mts'
import type { AssessorPricing } from '../pick-image-assessor.mts'
import type { BackendProbe } from '../../../ai-backends-status.mts'
import type {
  HarnessAvailability,
  HarnessId,
  ModelAvailability,
  RoutingAvailability,
} from './types.mts'

export interface RoutingAvailabilityDependencies {
  readonly codexModel?: (() => string | undefined) | undefined
  readonly listModels?: typeof listProviderModels | undefined
  readonly probeBackends?: typeof probeAiBackends | undefined
}

function canonicalCodexModel(): string | undefined {
  const backend = ROUTING_HARNESSES.find(harness => harness.id === 'codex')
  if (backend === undefined) {
    return undefined
  }
  const args = BACKENDS.codex.run('routing-prompt', 'routing-output').argv
  const modelIndex = args.indexOf('--model')
  return modelIndex < 0 ? undefined : args[modelIndex + 1]
}

function opencodeCapabilities(): HarnessAvailability['capabilities'] {
  const routes = AGENT_ROUTES.filter(route => route.backend === 'opencode')
  return [
    'command',
    'network',
    ...(routes.some(route => !route.writes) ? (['read'] as const) : []),
    ...(routes.some(route => route.writes) ? (['write'] as const) : []),
  ]
}

function providerProbeKey(provider: string): string {
  return provider === 'fireworks-ai' ? 'fireworks' : provider
}

function opencodeProviderReady(probe: BackendProbe, provider: string): boolean {
  const key = providerProbeKey(provider)
  return (
    probe.installed.has('opencode') &&
    probe.opencodeProviders.has(key) &&
    !probe.rejectedProviders.has(key)
  )
}

function harnessAvailability(
  probe: BackendProbe,
): ReadonlyMap<HarnessId, HarnessAvailability> {
  return new Map(
    ROUTING_HARNESSES.map(harness => {
      if (harness.id === 'codex') {
        return [
          harness.id,
          {
            installed: probe.installed.has('codex'),
            authenticated: probe.codexAuthed,
          },
        ] as const
      }
      if (harness.id === 'opencode') {
        return [
          harness.id,
          {
            installed: probe.installed.has('opencode'),
            authenticated:
              opencodeProviderReady(probe, 'fireworks-ai') ||
              opencodeProviderReady(probe, 'synthetic'),
            capabilities: opencodeCapabilities(),
            networkAccess: 'required',
          },
        ] as const
      }
      return [
        harness.id,
        {
          installed: probe.installed.has(harness.id),
          authenticated: harness.id === 'claude' ? probe.anthropicKeyed : false,
        },
      ] as const
    }),
  )
}

async function liveProviderModels(
  probe: BackendProbe,
  listModels: typeof listProviderModels,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const providers = ['fireworks-ai', 'synthetic'] as const
  const entries = await Promise.all(
    providers.map(
      async provider =>
        [
          provider,
          opencodeProviderReady(probe, provider)
            ? ((await listModels(provider)) ?? [])
            : [],
        ] as const,
    ),
  )
  return new Map(entries)
}

function modelAvailability(
  probe: BackendProbe,
  liveModels: ReadonlyMap<string, readonly string[]>,
  codexModel: string | undefined,
): ReadonlyMap<string, ModelAvailability> {
  const pricing = loadPricing()
  return new Map(
    ROUTING_MODELS.map(model => {
      const cost = costFor(model, pricing as AssessorPricing)
      const available =
        model.provider === 'openai'
          ? probe.installed.has('codex') &&
            probe.codexAuthed &&
            model.id === codexModel
          : (liveModels.get(model.provider)?.includes(model.id) ?? false)
      return [
        model.id,
        {
          available,
          contextWindow: contextWindowFor(model.id, { pricing }),
          inputCostPerMtok:
            cost.kind === 'metered'
              ? cost.inputPerMtok
              : cost.kind === 'plan'
                ? 0
                : undefined,
        },
      ] as const
    }),
  )
}

export async function probeRoutingAvailability(
  dependencies: RoutingAvailabilityDependencies = {},
): Promise<RoutingAvailability> {
  const probe = await (dependencies.probeBackends ?? probeAiBackends)()
  const liveModels = await liveProviderModels(
    probe,
    dependencies.listModels ?? listProviderModels,
  )
  return {
    harnesses: harnessAvailability(probe),
    models: modelAvailability(
      probe,
      liveModels,
      (dependencies.codexModel ?? canonicalCodexModel)(),
    ),
  }
}
