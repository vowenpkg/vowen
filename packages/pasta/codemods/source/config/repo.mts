/**
 * @file Vowen-convention config reader: a per-repo override (`.config/repo`)
 *   layered over the synced vowen default (`.config/vowen`). A thin wrapper
 *   over the generic `config/layers` reader that returns the named `{ vowen,
 *   repo }` shape Socket callers use, plus the `{ vowen, repo }` array-merge
 *   convenience. The generic, convention-agnostic primitives
 *   (`readConfigLayers`, `mergeConfigArray`) live in `config/layers`. Lives in
 *   the published lib because it is the only import root the
 *   `.git-hooks/_shared` and `.claude/hooks/_shared` trees (which do not
 *   cross-import) plus `.config/*` can all reach.
 */

import { mergeConfigArray, readConfigLayers } from './layers.mjs'

// vowen convention: the synced default lives in `.config/vowen`, a per-repo
// override in `.config/repo`. Lowest precedence first.
export const VOWEN_LAYER_DIRS: readonly string[] = [
  '.config/vowen',
  '.config/repo',
]

export interface RepoConfigTiers<T> {
  // The synced vowen default from `.config/vowen/<name>.json`, or undefined
  // when the file is absent or unparseable.
  vowen: T | undefined
  // The per-repo override from `.config/repo/<name>.json`, or undefined when
  // absent or unparseable.
  repo: T | undefined
}

export interface ResolveRepoConfigOptions {
  // Directory the `.config/*` paths resolve against. Defaults to the git root
  // discovered from `cwd` (or `cwd` itself when not in a repo).
  repoRoot?: string | undefined
  // Starting directory for git-root discovery when `repoRoot` is not given.
  // Defaults to the current working directory.
  cwd?: string | undefined
}

/**
 * Concatenate one array-valued key across the vowen + repo tiers. vowen entries
 * first, then repo entries. Convenience over `mergeConfigArray` for the `{
 * vowen, repo }` shape.
 *
 * @param tiers - The `{ vowen, repo }` from `resolveRepoConfig`.
 * @param key - The array-valued property to concatenate.
 *
 * @returns Vowen entries followed by repo entries; `[]` when neither is an
 *   array.
 *
 * @unused No internal or Socket consumers.
 */
export function mergeRepoConfigArray<
  T extends Record<string, unknown>,
  K extends keyof T,
>(
  tiers: RepoConfigTiers<T>,
  key: K,
): Array<T[K] extends Array<infer E> ? E : never> {
  return mergeConfigArray<T, K>([tiers.vowen, tiers.repo], key)
}

/**
 * Vowen-convention reader: a repo override (`.config/repo`) layered over the
 * synced vowen default (`.config/vowen`). A thin wrapper over
 * `readConfigLayers` that returns the named `{ vowen, repo }` shape callers
 * already use; either tier is `undefined` when absent or unparseable.
 *
 * @example
 *   ;```typescript
 *   const { vowen, repo } = resolveRepoConfig<VitestTiers>('vitest')
 *   const nonIsolated = [
 *     ...(vowen?.nonIsolated ?? []),
 *     ...(repo?.nonIsolated ?? []),
 *   ]
 *   ```
 *
 * @param name - Base name of the config file (no directory, no `.json`).
 * @param options - `repoRoot` / `cwd` for path resolution.
 *
 * @returns `{ vowen, repo }` parsed tiers; either may be `undefined`.
 */
export function resolveRepoConfig<T = unknown>(
  name: string,
  options?: ResolveRepoConfigOptions | undefined,
): RepoConfigTiers<T> {
  const opts = { __proto__: null, ...options } as ResolveRepoConfigOptions
  // Read each tier through a single-dir call so the position-to-name mapping
  // stays unambiguous when only one tier exists (readConfigLayers drops absent
  // layers, which would otherwise shift positions).
  const base = { cwd: opts.cwd, rootDir: opts.repoRoot }
  const { 0: vowen } = readConfigLayers<T>(name, {
    ...base,
    dirs: [VOWEN_LAYER_DIRS[0]!],
  })
  const { 0: repo } = readConfigLayers<T>(name, {
    ...base,
    dirs: [VOWEN_LAYER_DIRS[1]!],
  })
  return { vowen, repo }
}
