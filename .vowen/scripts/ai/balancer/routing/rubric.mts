import type { RoutingCandidate, TaskDescriptor } from './types.mts'

export function routingCriteria(
  candidate: RoutingCandidate,
  task: TaskDescriptor,
): string {
  return [
    `suitable=${candidate.model.suitable}`,
    `unsuitable=${candidate.model.unsuitable}`,
    `catalogPriority=${candidate.model.catalogPriority}`,
    `hybridHarness=${String(candidate.harness.hybrid)}`,
    `taskClass=${task.taskClass}`,
    `duration=${task.duration}`,
  ].join('; ')
}
