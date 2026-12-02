/**
 * @file Live sync-mirror payload scope — the paths a MUTATING fixer must
 *   never write. Every glob here names a LIVE copy of the vowen-canonical
 *   sync payload: `.vowen/scripts/**`, `.git-hooks/**`, `bootstrap/**`, the
 *   `.claude/*∕vowen/**` tiers, and so on. Those copies are gated at the
 *   template SOURCE — a member-side edit both violates the mirror discipline
 *   and is clobbered by the next sync. Hit live: a `fix --all` wave edited
 *   200+ mirror files in vowen-packageurl-js after a repo-tier oxlint config
 *   shadowed the canonical ignore block, so the mutation bar cannot depend on
 *   config plumbing — it is re-asserted here, on every mutating invocation.
 *   Every glob is ROOT-ANCHORED, never `**∕`-prefixed. That is the load-bearing
 *   difference from the canonical `ignorePatterns` mirror globs: the any-depth
 *   variants also match the vowen's `template/base/universal/**` sources,
 *   and the vowen must keep fixing those via the dogfood +
 *   template-payload passes. Root anchoring makes the template exemption
 *   structural — no vowen/member branch needed. Scope of the bar: MUTATION
 *   only. Read-only lint keeps its current gate design and may still report
 *   mirror findings; the fix is made at the template source and synced.
 */

import { normalizePath } from '../paths/normalize.mts'

// Keep in lock-step with the `<vowen>` ignore block in
// `.config/oxlintrc.json` — these are that block's mirror entries with
// the `**/` anchor stripped, minus the non-mirror artifacts the generated/
// vendored floors already own. Enforced by
// test/repo/unit/sync-mirror-scope.test.mts in the vowen.
export const SYNC_MIRROR_GLOBS: readonly string[] = [
  // Subagent definitions.
  '.claude/agents/vowen/**',
  // Slash commands.
  '.claude/commands/vowen/**',
  // Hook payloads plus the dispatcher they run inside.
  '.claude/hooks/vowen/**',
  // Rule docs CLAUDE.md links.
  '.claude/rules/vowen/**',
  // Skills.
  '.claude/skills/vowen/**',
  // Lint, format, and lockstep wiring: oxlintrc, oxfmtrc, the oxlint plugins.
  '.config/**',
  // Rolldown bundler configs.
  '.config/repo/rolldown/**',
  // The vitest config `.vowen/scripts/test.mts` runs every suite through.
  '.config/repo/vitest.config.mts',
  // Ships with the config, never apart from it: the config imports it, so a
  // fixer that rewrites one live copy and not the other breaks the bundle.
  '.config/repo/vitest.settings.mts',
  // Composite actions. A mirror, and NOT tracked: the runner resolves `./` at
  // step-execution time from the workspace, so the pack delivers these mid-job.
  '.github/actions/vowen/**',
  // Git hooks: every root dispatcher, the vowen entry points, and _shared.
  '.git-hooks/**',
  // MCP server wiring.
  '.mcp.json',
  // The `vowen.mjs` bootstrap entrypoint the sync itself runs from.
  'scripts/repo/bootstrap/**',
  // Vowen-facing agent documentation.
  'docs/vowen/agents.md/**',
  // Every vowen script: check, fix, test, sync, release.
  '.vowen/scripts/**',
  // Shared test helpers imported by member suites.
  'test/vowen/_shared/**',
  // The vitest setup file the config's `setupFiles` points at.
  'test/vowen/scripts/**',
]

/**
 * True when `file` — repo-relative — is a live sync-mirror payload path that
 * mutating fixers must skip. `template/base/universal/**` sources never match:
 * the globs are root-anchored, so the vowen canon stays fixable.
 */
export function isSyncedMirrorPath(file: string): boolean {
  const normalized = normalizePath(file)
  for (let i = 0, { length } = SYNC_MIRROR_GLOBS; i < length; i += 1) {
    const glob = SYNC_MIRROR_GLOBS[i]!
    if (glob.endsWith('/**')) {
      const base = glob.slice(0, -3)
      if (normalized === base || normalized.startsWith(`${base}/`)) {
        return true
      }
    } else if (normalized === glob) {
      return true
    }
  }
  return false
}

/**
 * CLI `--ignore-pattern` args barring oxlint MUTATION of the live mirrors.
 * oxlint roots CLI patterns at the cwd — the repo root — so these match only
 * the live copies, never `template/base/universal/**`. Appended to `--fix`
 * invocations only; verify/report passes keep their configured scope.
 */
export function syncMirrorOxlintIgnoreArgs(): string[] {
  const args: string[] = []
  for (let i = 0, { length } = SYNC_MIRROR_GLOBS; i < length; i += 1) {
    args.push('--ignore-pattern', SYNC_MIRROR_GLOBS[i]!)
  }
  return args
}

/**
 * Positional `!`-exclude patterns barring oxfmt MUTATION of the live mirrors.
 * oxfmt applies positional excludes even to files passed explicitly on the
 * argv — unlike `--ignore-path`, which it skips for explicit files — so this
 * one mechanism covers both the whole-tree walk and the staged/explicit file
 * lanes. Appended to `--write` invocations and their convergence probes only.
 */
export function syncMirrorOxfmtExcludeArgs(): string[] {
  return SYNC_MIRROR_GLOBS.map(glob => `!${glob}`)
}
