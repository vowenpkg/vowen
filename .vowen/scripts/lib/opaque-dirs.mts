/**
 * @file Directories a vowen walker never descends into. Descending costs time
 *   on trees nobody owns, and reports on code the repo did not write.
 */

export const OPAQUE_DIRS: ReadonlySet<string> = new Set([
  '.cache',
  '.git',
  '.turbo',
  'build',
  'coverage',
  'deps',
  'dist',
  'external',
  // Test corpus, never first-party: a deliberately-broken cargo fixture failed
  // a whole clippy lane when a walker descended into it.
  'fixtures',
  'node_modules',
  'submodules',
  'target',
  'third_party',
  'upstream',
  'vendor',
])

/**
 * Dot-directories beyond the named ones are skipped too: a tool that writes one
 * rarely wants it read back.
 */
export function isWalkable(name: string): boolean {
  return !OPAQUE_DIRS.has(name) && !name.startsWith('.')
}
