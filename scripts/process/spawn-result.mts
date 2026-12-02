/**
 * Preserve the operating-system error attached to a failed synchronous spawn.
 */
export function throwIfSpawnFailed(result) {
  if (result.error) throw result.error
  return result
}
