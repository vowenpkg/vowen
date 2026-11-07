/*
 * @file Canonical default keel install-age window — the ONE source for
 *   `minimumReleaseAge`. A dependency must meet this age unless an explicit
 *   update category selects an exact, dated package version with a shorter
 *   window. Unknown categories and ordinary dependencies keep this default:
 *
 *   - `.config/vowen/taze.config.mts` → `maturityPeriod: SOAK_DAYS` (imports
 *     this)
 *   - `pnpm-workspace.yaml` → `minimumReleaseAge: SOAK_MINUTES`, data file
 *   - `.npmrc` → `min-release-age=SOAK_DAYS`, data file
 *   - the multi-ecosystem update runners (`scripts/vowen/update/*.mts`) take it
 *     as their default soak threshold. The two DATA files can't import this module, so
 *     `scripts/vowen/check/soak-time-is-consistent.mts` asserts they match the
 *     constant, code-is-law parity gate.
 */

export const SOAK_DAYS = 7

// pnpm's `minimumReleaseAge` is expressed in MINUTES.
export const SOAK_MINUTES = SOAK_DAYS * 24 * 60
