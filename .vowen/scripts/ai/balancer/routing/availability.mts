import type {
  HarnessAvailability,
  HarnessId,
  HarnessRecord,
  ModelAvailability,
  ModelPolicy,
  RoutingAvailability,
} from './types.mts'

export type AvailabilityProbe = (
  harness: HarnessRecord,
) => Promise<HarnessAvailability>

export type ModelAvailabilityProbe = (
  model: ModelPolicy,
) => Promise<ModelAvailability>

export async function detectHarnessAvailability(
  harnesses: readonly HarnessRecord[],
  probe: AvailabilityProbe,
): Promise<ReadonlyMap<HarnessId, HarnessAvailability>> {
  const entries = await Promise.all(
    harnesses.map(async harness => [harness.id, await probe(harness)] as const),
  )
  return new Map(entries)
}

export async function detectRoutingAvailability(
  harnesses: readonly HarnessRecord[],
  models: readonly ModelPolicy[],
  harnessProbe: AvailabilityProbe,
  modelProbe: ModelAvailabilityProbe,
): Promise<RoutingAvailability> {
  const result = await Promise.all([
    detectHarnessAvailability(harnesses, harnessProbe),
    Promise.all(
      models.map(async model => [model.id, await modelProbe(model)] as const),
    ),
  ])
  const { 0: harnessesById, 1: modelRows } = result
  return {
    harnesses: harnessesById,
    models: new Map(modelRows),
  }
}
