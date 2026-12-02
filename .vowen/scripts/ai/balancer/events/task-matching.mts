import type { EventOwner, OrchestrationEvent } from './types.mts'

export function matchingEventOwner(
  event: OrchestrationEvent,
  owners: readonly EventOwner[],
): EventOwner | undefined {
  return owners.find(
    owner =>
      owner.active &&
      owner.typedInbox &&
      owner.repository === event.repository &&
      (event.explicitRecipient !== undefined
        ? event.explicitRecipient === owner.id
        : event.ownerId === owner.id || event.taskId === owner.taskId),
  )
}
