/*
 * @file AOT-safe `process.env` reads for the statusline render entry:
 *   `@fleet/lib-stable/env/rewire` is not perry-compilable, so the
 *   one function the renderer needs is inlined here.
 */

/**
 * Read `process.env` off the global `process`, or `undefined` off Node.
 */
export function safeProcessEnv():
  | Record<string, string | undefined>
  | undefined {
  return typeof process !== 'undefined' && process ? process.env : undefined
}
