// MIT licensed. See LICENSE in the generated library.

/**
 * @file Private internals for `perf/*` modules — the shared in-process metrics
 *   array. Every recording function (timer, checkpoint, memory tracker) appends
 *   here; readers (`metrics`, `report`) consume the same array.
 */

/**
 * Global metrics collection, populated only in debug mode.
 */
export const performanceMetrics = []
