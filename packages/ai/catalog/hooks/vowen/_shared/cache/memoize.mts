/*
 * @file Process-lifetime memoization for hook helpers.
 *
 *   A hook process handles exactly one tool call, so a result derived from that
 *   call's payload cannot go stale within the process: every guard in a
 *   dispatcher run asks the same question about the same unchanged file. The
 *   cache therefore has no eviction and no TTL - the process exit IS the
 *   eviction, and adding a size cap would only make a bounded, single-call
 *   cache behave unpredictably.
 *
 *   Do not reach for this where the underlying value can change mid-process. A
 *   memoized read of a file the hook itself writes returns the pre-write bytes
 *   for the rest of the run.
 */

/**
 * Wrap `fn` so each distinct `keyOf(...)` runs it once per process.
 *
 * The key is derived rather than taken from the arguments directly, because
 * the callers here key on a subset: two guards asking about the same edit pass
 * different payload objects that carry the same file path and diff.
 *
 * A cached `undefined` is a real answer and is returned as one - the map is
 * consulted with `has`, not by testing the value, so a helper whose miss case
 * is `undefined` does not re-run on every call.
 */
export function memoizeByKey<Args extends readonly unknown[], Result>(
  fn: (...args: Args) => Result,
  keyOf: (...args: Args) => string,
): (...args: Args) => Result {
  const cache = new Map<string, Result>()
  return (...args: Args): Result => {
    const key = keyOf(...args)
    if (cache.has(key)) {
      return cache.get(key) as Result
    }
    const result = fn(...args)
    cache.set(key, result)
    return result
  }
}
