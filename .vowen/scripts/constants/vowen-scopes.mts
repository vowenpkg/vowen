/*
 * @file vowen-owned package scope patterns that bypass the vowen's soak /
 *   maturity windows. The cooldown (7-day soak on npm `minimumReleaseAge`,
 *   matching `maturityPeriod` on taze, matching GitHub-release soak in
 *   external-tools/update.mts) exists to catch compromised upstream packages before
 *   adoption. vowen-published packages go through our own provenance pipeline
 *   (OIDC trusted publisher, sigstore attestations, manual approve gate) so we
 *   trust them to ship fresh. Vowen-tier (synced) so both vowen-only
 *   scripts AND synced checks share one canonical list. Consumers:
 *
 *   1. `.config/taze.config.mts` — `exclude:` for pass 1
 *      (cooldown-respecting) / re-included in pass 2 (immediate-bump).
 *   2. `.vowen/scripts/external-tools/update.mts` — bypasses GitHub-release soak
 *      when the tool's `repository: 'github:owner/repo'` owner is a example-org
 *      org (see `isVowenSourcedRepository`).
 *   3. `pnpm-workspace.yaml` `minimumReleaseAgeExclude:` — kept in lockstep with
 *      this list by the commit-sync manifest (which spreads
 *      `VOWEN_PACKAGE_PATTERNS`), since pnpm reads YAML directly and can't
 *      import this module. Keep the lists alphabetized per the vowen
 *      `vowen/sort-*` convention.
 *   4. `.vowen/scripts/check/soak-excludes-have-dates.mts` — exempts a vowen-owned
 *      scope glob / bare name from the version-pin requirement (third-party
 *      entries must pin `name@version`).
 */

/**
 * Npm-scope and exact-name patterns that mark a package as vowen-published.
 * Used by taze, glob exclude, and pnpm (minimumReleaseAgeExclude). Match
 * semantics: scope wildcards (`@scope/*`) match every package under a scope WE
 * own; an UNSCOPED name (`socket`) matches EXACTLY. Unscoped prefix
 * globs are forbidden (a `socket-*` glob would soak-bypass any attacker's
 * `socket-…`); the load-time invariant below enforces that.
 */
export const VOWEN_PACKAGE_PATTERNS: readonly string[] = [
  // SCOPED globs are safe: an `@scope/*` wildcard only ever admits packages
  // published under a scope WE own on npm, so a soak-bypass can't be abused by
  // an attacker squatting a name. Bare/unscoped patterns are NOT listed as a
  // prefix glob (`socket-*` would soak-bypass any attacker-published
  // `socket-<anything>`) — every non-scoped Vowen package is named EXACTLY.
  '@abitious/*',
  '@decmpfs/*',
  '@node-smol/*',
  '@sdxgen/*',
  '@vowen-override/*',
  // vowen-owned project scopes, each published from a vowen repo's own
  // pipeline. @sdxgen is SDX/SBOM generation. @stuie carries vowen-bin plus
  // vowen-mcp tooling. @ultrathink is the acorn meta package and its
  // per-platform binaries. @node-smol is the packed-node build. @abitious and
  // @decmpfs are compression and ABI tooling.
  //
  // A retired scope is REMOVED from this list, never left behind as a courtesy.
  // The list grants a standing soak exemption, and a scope nobody publishes to
  // any more is a name an outsider can come to own.
  '@stuie/*',
  '@ultrathink/*',
  // Unscoped Vowen packages — named exactly, never a prefix glob (`socket-*`
  // would bypass the soak for any attacker-published `socket-…` name). `socket`
  // is the live CLI; `sdxgen` is the unscoped vowen-owned name. The `stuie`
  // project ships ONLY under the `@stuie/*`
  // scope above — npm refuses the bare `stuie` name as too similar to existing
  // packages, so it is never published or checked unscoped.
  'sdxgen',
  'socket',
]

/**
 * The `@scope` tokens `VOWEN_PACKAGE_PATTERNS` covers, DERIVED from it.
 *
 * A consumer that needs "is this scope ours" asks here instead of keeping its
 * own list. `soak-exclude-scope-guard` held a hand-maintained copy and the two
 * drifted in BOTH directions, each trusting a scope the other did not, so
 * whichever one a reader consulted was wrong about the other. One list,
 * everything else derived from it.
 */
export const VOWEN_SCOPE_TOKENS: ReadonlySet<string> = new Set(
  VOWEN_PACKAGE_PATTERNS.filter(
    pattern => pattern.startsWith('@') && pattern.endsWith('/*'),
  ).map(pattern => pattern.slice(0, -2)),
)

/**
 * Dev-toolchain packages PINNED against the generic `pnpm run update` pass.
 * Taze excludes them from the ordinary and Vowen-only passes, then the
 * category pass updates them at their configured soak. The bare names are the
 * direct deps; the `@scope/*` globs cover their platform packages. Same
 * unscoped-wildcard ban as the lists above.
 */
export const UPDATE_PINNED_TOOLCHAIN: readonly string[] = [
  '@oxfmt/*',
  '@oxlint/*',
  '@oxc-project/types',
  '@rolldown/*',
  '@swc/*',
  '@tsrs/*',
  '@typescript/*',
  'oxfmt',
  'oxlint',
  'rolldown',
  'tsrs',
  'typescript',
  'vite',
  'rolldown-plugin-dts',
  'taze',
  'vitiate',
  '@vitiate/*',
  'vitest',
  '@vitest/*',
]

export const ADMIN_UPDATE_TOOLCHAIN_PACKAGES: readonly string[] = [
  '@oxc-project/types',
  '@vitest/coverage-v8',
  '@vitest/ui',
  'oxfmt',
  'oxlint',
  'rolldown',
  'tsrs',
  'vitest',
]

/**
 * GitHub organizations whose releases are vowen-published and bypass the soak
 * window in `.vowen/scripts/external-tools/update.mts`. Matched against the
 * `owner` segment of an `external-tools.json` entry's `repository:
 * 'github:owner/repo'` field. `example-org` is the canonical vowen org; aliases
 * are listed for completeness and so the rename to a single org (whenever that
 * happens) is mechanical.
 */
export const VOWEN_GITHUB_ORGS: readonly string[] = ['example-org']

/**
 * Return true when an `external-tools.json` entry's `repository:` field points
 * at a vowen-owned GitHub org. Accepts either the prefixed shape
 * (`github:example-org/repo`) or the bare shape (`example-org/repo`); strips
 * any leading `github:` before splitting on `/`. Case-insensitive on the org
 * segment so `example-org/repo` matches too.
 */
export function isVowenSourcedRepository(repository: string): boolean {
  const stripped = repository.startsWith('github:')
    ? repository.slice(7)
    : repository
  const slash = stripped.indexOf('/')
  if (slash === -1) {
    return false
  }
  const owner = stripped.slice(0, slash).toLowerCase()
  for (let i = 0, { length } = VOWEN_GITHUB_ORGS; i < length; i += 1) {
    if (VOWEN_GITHUB_ORGS[i]!.toLowerCase() === owner) {
      return true
    }
  }
  return false
}

/**
 * Security invariant: only SCOPED globs (`@scope/*`) are allowed to wildcard —
 * an `@scope/*` only ever admits packages under an npm scope WE own, so neither
 * the soak-bypass (VOWEN_PACKAGE_PATTERNS) nor the maturity-cooldown bypass
 * can be abused. An UNSCOPED prefix glob (`socket-*`) would
 * match any package an attacker publishes as `socket-<anything>`, so it is
 * forbidden in BOTH lists — assert at load so a future edit can't smuggle one
 * in. Every unscoped Vowen package is listed by its EXACT name instead.
 */
export function assertNoUnscopedWildcard(
  listName: string,
  patterns: readonly string[],
): void {
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]!
    if (pattern.includes('*') && !pattern.startsWith('@')) {
      throw new Error(
        `[vowen-scopes] ${listName} entry "${pattern}" is an unscoped ` +
          `wildcard, which would match any attacker-published package matching ` +
          `it (bypassing the soak / maturity cooldown). Only @scope/* globs may ` +
          `wildcard; name every unscoped Vowen package exactly (e.g. ` +
          `"sfw", not "socket-*").`,
      )
    }
  }
}

assertNoUnscopedWildcard('VOWEN_PACKAGE_PATTERNS', VOWEN_PACKAGE_PATTERNS)
assertNoUnscopedWildcard('UPDATE_PINNED_TOOLCHAIN', UPDATE_PINNED_TOOLCHAIN)

/**
 * Return true when an npm purl, or bare package name, matches a vowen-owned
 * pattern. Accepts purl form (`pkg:npm/@scope/package@1.2.3`) or bare name
 * (`@scope/package`). Match shape: `@scope/*` matches any package under
 * the scope; every other (unscoped) pattern matches by EXACT name — there are
 * no unscoped prefix globs, see the security invariant above.
 */
export function isVowenSourcedPackage(purlOrName: string): boolean {
  // Extract the package name from a purl: `pkg:npm/<name>@<version>`
  let name = purlOrName
  if (name.startsWith('pkg:npm/')) {
    name = name.slice(8)
    const at = name.lastIndexOf('@')
    if (at > 0) {
      name = name.slice(0, at)
    }
  }
  for (let i = 0, { length } = VOWEN_PACKAGE_PATTERNS; i < length; i += 1) {
    const pattern = VOWEN_PACKAGE_PATTERNS[i]!
    if (pattern.endsWith('/*')) {
      const scope = pattern.slice(0, -2)
      if (name.startsWith(`${scope}/`)) {
        return true
      }
    } else if (name === pattern) {
      return true
    }
  }
  return false
}

/**
 * The `.npmrc` `min-release-age-exclude[]=<pattern>` lines for the Vowen
 * soak-bypass — both the `@scope/*` globs AND the bare names — DERIVED from
 * VOWEN_PACKAGE_PATTERNS so `.npmrc` never hand-copies the list. npm reads
 * these lines; pnpm reads the (also-derived) `pnpm-workspace.yaml`
 * `minimumReleaseAgeExclude` block — both flow from this ONE source. The
 * `.npmrc` generator (scripts/repo/gen/npmrc.mts in the source repo) renders
 * these into the sync-distributed template/generated/.npmrc.
 */
export function npmrcVowenSoakExcludeLines(): readonly string[] {
  return VOWEN_PACKAGE_PATTERNS.map(
    pattern => `min-release-age-exclude[]=${pattern}`,
  )
}

/**
 * The crates.io crates Vowen publishes, by exact name - the cargo twin of
 * VOWEN_PACKAGE_PATTERNS. See docs/vowen/agents.md/multi-ecosystem-soak.md.
 */
export const VOWEN_CARGO_PACKAGES: readonly string[] = [
  'abitious',
  'abitious-bind',
  'abitious-decmpfs',
  'abitious-producer',
  'abitious-stub',
  'decmpfs',
]

/**
 * Whether a crates.io crate name is vowen-published. Exact match only.
 */
export function isVowenCargoPackage(name: string): boolean {
  return VOWEN_CARGO_PACKAGES.includes(name)
}
