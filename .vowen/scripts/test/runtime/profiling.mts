/**
 * @file Identify runtime profiling that changes timing measurements.
 */
export const RUNTIME_PROFILING_MARKERS = [
  '--cpu-prof',
  '--heap-prof',
  '--inspect',
  '--prof',
  'profile-preload.mts',
]

export function hasRuntimeProfiling(inputs: readonly string[]): boolean {
  return inputs.some(value =>
    RUNTIME_PROFILING_MARKERS.some(marker => value.includes(marker)),
  )
}
