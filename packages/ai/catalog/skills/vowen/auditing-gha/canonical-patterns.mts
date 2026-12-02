/**
 * @file Canonical vowen GitHub Actions allowlist — the single source of truth.
 *   The auditing-gha skill (run.mts) PUTs this set to every vowen repo's
 *   selected-actions settings, and the gha-allowlist-matches-template-uses
 *   vowen check enforces both directions between this set and the template's
 *   workflow surface: every synced `uses:` must match a pattern — a miss
 *   plan-fails every strict-allowlist repo as a startup_failure — and every
 *   pattern must have a named consumer, local or declared below. Data only,
 *   no imports and no side effects, so any consumer can import it freely.
 */

// Every entry is referenced by at least one workflow or composite in this
// repo's template tree, or carries a named external consumer in
// EXTERNALLY_CONSUMED_PATTERNS below. Removing an entry breaks its consumer
// at plan time; adding one requires a real consumer plus an auditing-gha
// --conform pass across the vowen roster so repo settings pick it up.
// Both requirements are enforced by
// .vowen/scripts/check/gha-allowlist-matches-template-uses.mts.
//
// Third-party patterns — dtolnay/, hendrikmuhs/, HaaLeo/, pnpm/action-setup,
// softprops/, Swatinem/ — were removed in favor of hand-rolled composites
// under .github/actions/vowen/. Anything new third-party should be ported to
// a composite rather than added to this list. A repo whose own workflows need
// more, like decmpfs's rust and docker set, carries repo-level superset
// entries; conform preserves them and never prunes.
//
// 2026-07-24 pruning, org-wide code-search verified: actions/setup-python@*,
// depot/build-push-action@*, and github/codeql-action/upload-sarif@* had no
// consumer in any vowen-roster repo's workflows and were removed. Conform is
// additive-only, so existing repo settings kept their entries; re-add here
// with a named consumer if a workflow needs one again.
//
// Sorted alphabetically.
export const CANONICAL_PATTERNS: readonly string[] = [
  'actions/attest-build-provenance@*',
  'actions/create-github-app-token@*',
  'actions/deploy-pages@*',
  'actions/upload-pages-artifact@*',
  'depot/setup-action@*',
  'github/codeql-action/analyze@cdf488f595d80d6e07e03d4674febd5ab45fa938',
  'github/codeql-action/init@cdf488f595d80d6e07e03d4674febd5ab45fa938',
]

// Canonical patterns whose only consumers are vowen members' OWN workflows —
// files that live in member repos, not in this repo's template tree, so the
// gha-allowlist-matches-template-uses check cannot see them locally. Each
// entry names a concrete consumer as `owner/repo path` so the claim stays
// auditable; consumers verified via org-wide code search on 2026-07-24. The
// check fails a declaration that goes stale — a pattern listed here that the
// template tree now references, or one that is no longer canonical.
export const EXTERNALLY_CONSUMED_PATTERNS: Readonly<Record<string, string>> = {
  // gh-aw emits this minter into every member's compiled weekly-update lock, so
  // the consumer is generated in member repos and never appears in this
  // template tree. The three app-token composites PORT the action rather than
  // `uses:` it, which is why the local scan finds nothing. Removing the pattern
  // is what caused the 2026-07-21 plan-failure wave; an org-wide code search on
  // 2026-08-03 found 27 live `uses:` sites across member workflows.
  'actions/create-github-app-token@*':
    'example-org/vowen-cli .github/workflows/weekly-update.lock.yml',
  'actions/deploy-pages@*': 'example-org/meander .github/workflows/pages.yml',
  'actions/upload-pages-artifact@*':
    'example-org/meander .github/workflows/pages.yml',
}
