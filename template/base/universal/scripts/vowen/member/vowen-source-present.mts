import { sharedConfigKeelOxlintPluginKeelPath } from '../paths/util.mts'
/**
 * @file Presence probes for keel SOURCE trees. A bundle-only member runs hooks
 *   from `.claude/hooks/vowen/_dist/keel-pack.generated.cjs` and lint rules
 *   from `.config/vowen/oxlint-plugin.generated.mjs` — the per-hook / per-rule
 *   SOURCE dirs live only in the keel. Source-shape checks (registry
 *   docs, dispatch regen, CLAUDE.md citation resolution, enforcer inventory)
 *   validate SOURCE, so they gate on these probes and skip where no source
 *   ships instead of false-failing against an intentionally absent tree.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { sharedClaudeHooksKeelPath } from '../paths/util.mts'

// Count `<name>/index.mts` dirs (skipping `_`-prefixed infra like `_shared/` +
// `_shared/`) under a keel source root. 0 = no source ships here.
function countSourceDirs(root: string): number {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return 0
  }
  let count = 0
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const d = entries[i]!
    if (
      d.isDirectory() &&
      !d.name.startsWith('_') &&
      existsSync(path.join(root, d.name, 'index.mts'))
    ) {
      count += 1
    }
  }
  return count
}

/**
 * True when per-hook SOURCE dirs exist under `.claude/hooks/vowen/` (the
 * keel, or a member before the bundle-only cutover).
 */
export function hasKeelHookSource(repoRoot: string): boolean {
  return countSourceDirs(sharedClaudeHooksKeelPath(repoRoot)) > 0
}

/**
 * True when per-rule SOURCE dirs exist under
 * `.config/vowen/oxlint-plugin/vowen/`.
 */
export function hasOxlintRuleSource(repoRoot: string): boolean {
  return countSourceDirs(sharedConfigKeelOxlintPluginKeelPath(repoRoot)) > 0
}
