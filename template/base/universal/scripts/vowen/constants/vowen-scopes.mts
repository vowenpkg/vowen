/*
 * @file keel-owned package scope patterns that bypass the keel's soak /
 *   maturity windows. The cooldown (7-day soak on npm `minimumReleaseAge`,
 *   matching `maturityPeriod` on taze, matching GitHub-release soak in
 *   external-tools/update.mts) exists to catch compromised upstream packages before
 *   adoption. keel-published packages go through our own provenance pipeline
 *   (OIDC trusted publisher, sigstore attestations, manual approve gate) so we
 *   trust them to ship fresh. Keel-tier (cascaded) so both keel-only
 *   scripts AND cascaded checks share one canonical list. Consumers:
 *
 *   1. `.config/vowen/taze.config.mts` — `exclude:` for pass 1
 *      (cooldown-respecting) / re-included in pass 2 (immediate-bump).
 *   2. `scripts/vowen/external-tools/update.mts` — bypasses GitHub-release soak
 *      when the tool's `repository: 'github:owner/repo'` owner is a example-org
 *      org (see `isKeelSourcedRepository`).
 *   3. `pnpm-workspace.yaml` `minimumReleaseAgeExclude:` — kept in lockstep with
 *      this list by the commit-cascade manifest (which spreads
 *      `KEEL_PACKAGE_PATTERNS`), since pnpm reads YAML directly and can't
 *      import this module. Keep the lists alphabetized per the keel
 *      `keel/sort-*` convention.
 *   4. `scripts/vowen/check/soak-excludes-have-dates.mts` — exempts a keel-owned
 *      scope glob / bare name from the version-pin requirement (third-party
 *      entries must pin `name@version`).
 */

/**
 * Npm-scope and exact-name patterns that mark a package as keel-published.
 * Used by taze, glob exclude, and pnpm (minimumReleaseAgeExclude). Match
 * semantics: scope wildcards (`@scope/*`) match every package under a scope WE
 * own; an UNSCOPED name (`sfw`, `socket`) matches EXACTLY. Unscoped prefix
 * globs are forbidden (a `socket-*` glob would soak-bypass any attacker's
 * `socket-…`); the load-time invariant below enforces that.
 */
export const KEEL_PACKAGE_PATTERNS: readonly string[] = [
  // SCOPED globs are safe: an `@scope/*` wildcard only ever admits packages
  // published under a scope WE own on npm, so a soak-bypass can't be abused by
  // an attacker squatting a name. Bare/unscoped patterns are NOT listed as a
  // prefix glob (`socket-*` would soak-bypass any attacker-published
  // `socket-<anything>`) — every non-scoped Keel package is named EXACTLY.
  '@abitious/*',
  '@decmpfs/*',
  '@node-smol/*',
  '@sdxgen/*',
  '@keel-override/*',
  '@fleet-registry/*',
  '@fleet/*',
  // keel-owned project scopes, each published from a keel repo's own
  // pipeline. @sdxgen is SDX/SBOM generation. @stuie carries keel-bin plus
  // keel-mcp tooling. @ultrathink is the acorn meta package and its
  // per-platform binaries. @node-smol is the packed-node build. @abitious and
  // @decmpfs are compression and ABI tooling.
  //
  // A retired scope is REMOVED from this list, never left behind as a courtesy.
  // The list grants a standing soak exemption, and a scope nobody publishes to
  // any more is a name an outsider can come to own.
  '@stuie/*',
  '@ultrathink/*',
  // Unscoped Keel packages — named exactly, never a prefix glob (`socket-*`
  // would bypass the soak for any attacker-published `socket-…` name). `socket`
  // is the live CLI; `sfw` is Keel Firewall; `sdxgen` is the unscoped
  // keel-owned name. The `stuie` project ships ONLY under the `@stuie/*`
  // scope above — npm refuses the bare `stuie` name as too similar to existing
  // packages, so it is never published or checked unscoped.
  // (`keel-cli` is renamed to @fleet/*.)
  'sdxgen',
  'sfw',
  'socket',
  'sockeye',
]

/**
 * The `@scope` tokens `KEEL_PACKAGE_PATTERNS` covers, DERIVED from it.
 *
 * A consumer that needs "is this scope ours" asks here instead of keeping its
 * own list. `soak-exclude-scope-guard` held a hand-maintained copy and the two
 * drifted in BOTH directions, each trusting a scope the other did not, so
 * whichever one a reader consulted was wrong about the other. One list,
 * everything else derived from it.
 */
export const KEEL_SCOPE_TOKENS: ReadonlySet<string> = new Set(
  KEEL_PACKAGE_PATTERNS.filter(
    pattern => pattern.startsWith('@') && pattern.endsWith('/*'),
  ).map(pattern => pattern.slice(0, -2)),
)

/**
 * Dev-toolchain packages PINNED against the generic `pnpm run update` pass.
 * Taze excludes them from the ordinary and Keel-only passes, then the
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
 * GitHub organizations whose releases are keel-published and bypass the soak
 * window in `scripts/vowen/external-tools/update.mts`. Matched against the
 * `owner` segment of an `external-tools.json` entry's `repository:
 * 'github:owner/repo'` field. `example-org` is the canonical keel org; aliases
 * are listed for completeness and so the rename to a single org (whenever that
 * happens) is mechanical.
 */
export const KEEL_GITHUB_ORGS: readonly string[] = ['example-org']

/**
 * Return true when an `external-tools.json` entry's `repository:` field points
 * at a keel-owned GitHub org. Accepts either the prefixed shape
 * (`github:example-org/repo`) or the bare shape (`example-org/repo`); strips any
 * leading `github:` before splitting on `/`. Case-insensitive on the org
 * segment so `example-org/repo` matches too.
 */
export function isKeelSourcedRepository(repository: string): boolean {
  const stripped = repository.startsWith('github:')
    ? repository.slice(7)
    : repository
  const slash = stripped.indexOf('/')
  if (slash === -1) {
    return false
  }
  const owner = stripped.slice(0, slash).toLowerCase()
  for (let i = 0, { length } = KEEL_GITHUB_ORGS; i < length; i += 1) {
    if (KEEL_GITHUB_ORGS[i]!.toLowerCase() === owner) {
      return true
    }
  }
  return false
}

/**
 * Security invariant: only SCOPED globs (`@scope/*`) are allowed to wildcard —
 * an `@scope/*` only ever admits packages under an npm scope WE own, so neither
 * the soak-bypass (KEEL_PACKAGE_PATTERNS) nor the maturity-cooldown bypass
 * can be abused. An UNSCOPED prefix glob (`socket-*`) would
 * match any package an attacker publishes as `socket-<anything>`, so it is
 * forbidden in BOTH lists — assert at load so a future edit can't smuggle one
 * in. Every unscoped Keel package is listed by its EXACT name instead.
 */
export function assertNoUnscopedWildcard(
  listName: string,
  patterns: readonly string[],
): void {
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]!
    if (pattern.includes('*') && !pattern.startsWith('@')) {
      throw new Error(
        `[keel-scopes] ${listName} entry "${pattern}" is an unscoped ` +
          `wildcard, which would match any attacker-published package matching ` +
          `it (bypassing the soak / maturity cooldown). Only @scope/* globs may ` +
          `wildcard; name every unscoped Keel package exactly (e.g. ` +
          `"sfw", not "socket-*").`,
      )
    }
  }
}

assertNoUnscopedWildcard('KEEL_PACKAGE_PATTERNS', KEEL_PACKAGE_PATTERNS)
assertNoUnscopedWildcard('UPDATE_PINNED_TOOLCHAIN', UPDATE_PINNED_TOOLCHAIN)

/**
 * Return true when an npm purl, or bare package name, matches a keel-owned
 * pattern. Accepts purl form (`pkg:npm/@fleet/lib@6.0.6`) or bare name
 * (`@fleet/lib`). Match shape: `@scope/*` matches any package under
 * the scope; every other (unscoped) pattern matches by EXACT name — there are
 * no unscoped prefix globs, see the security invariant above.
 */
export function isKeelSourcedPackage(purlOrName: string): boolean {
  // Extract the package name from a purl: `pkg:npm/<name>@<version>`
  let name = purlOrName
  if (name.startsWith('pkg:npm/')) {
    name = name.slice(8)
    const at = name.lastIndexOf('@')
    if (at > 0) {
      name = name.slice(0, at)
    }
  }
  for (let i = 0, { length } = KEEL_PACKAGE_PATTERNS; i < length; i += 1) {
    const pattern = KEEL_PACKAGE_PATTERNS[i]!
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
 * The `.npmrc` `min-release-age-exclude[]=<pattern>` lines for the Keel
 * soak-bypass — both the `@scope/*` globs AND the bare names — DERIVED from
 * KEEL_PACKAGE_PATTERNS so `.npmrc` never hand-copies the list. npm reads
 * these lines; pnpm reads the (also-derived) `pnpm-workspace.yaml`
 * `minimumReleaseAgeExclude` block — both flow from this ONE source. The
 * `.npmrc` generator (scripts/repo/gen/npmrc.mts in the source repo) renders
 * these into the cascade-distributed template/generated/.npmrc.
 */
export function npmrcKeelSoakExcludeLines(): readonly string[] {
  return KEEL_PACKAGE_PATTERNS.map(
    pattern => `min-release-age-exclude[]=${pattern}`,
  )
}

/**
 * The crates.io crates Keel publishes, by exact name - the cargo twin of
 * KEEL_PACKAGE_PATTERNS. See docs/vowen/agents.md/multi-ecosystem-soak.md.
 */
export const KEEL_CARGO_PACKAGES: readonly string[] = [
  'abitious',
  'abitious-bind',
  'abitious-decmpfs',
  'abitious-producer',
  'abitious-stub',
  'decmpfs',
]

/**
 * Whether a crates.io crate name is keel-published. Exact match only.
 */
export function isKeelCargoPackage(name: string): boolean {
  return KEEL_CARGO_PACKAGES.includes(name)
}
