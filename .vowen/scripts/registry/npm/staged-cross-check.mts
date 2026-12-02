/**
 * @file Reconciliation predicates for the npm staged queue. The queue is read
 *   from two independent sources - the `npm stage list` CLI and the VERSIONS
 *   tab in a signed-in browser session - and a release may only proceed when
 *   both reads agree. Disagreement means one source is stale or a stage moved
 *   mid-read, never something to average over.
 *   These are the pure predicates; the readers that produce their input live in
 *   `stage-cli.mts` and `versions-browser-read.mts`.
 */

/**
 * One package-version pair as reported by a staged-queue read.
 */
export interface StagedVersion {
  packageName: string
  version: string
}

/**
 * The set difference between two staged-queue reads, in both directions.
 */
export interface StagedVersionComparison {
  onlyInA: StagedVersion[]
  onlyInB: StagedVersion[]
}

/**
 * Key a pair for set membership. The delimiter is `@` in the position npm
 * itself uses, and a scoped name keeps its own leading `@`, so
 * `@example/pkg` at `1.0.0` keys as `@example/pkg@1.0.0`.
 */
function stagedVersionKey(entry: StagedVersion): string {
  return `${entry.packageName}@${entry.version}`
}

/**
 * Compare two staged-queue reads and report what each one holds alone.
 *
 * @param a - Pairs from the first read.
 * @param b - Pairs from the second read.
 *
 * @returns The pairs present in exactly one of the two reads.
 */
export function compareStagedVersions(
  a: readonly StagedVersion[],
  b: readonly StagedVersion[],
): StagedVersionComparison {
  const aKeys = new Set(a.map(stagedVersionKey))
  const bKeys = new Set(b.map(stagedVersionKey))
  return {
    onlyInA: a.filter(entry => !bKeys.has(stagedVersionKey(entry))),
    onlyInB: b.filter(entry => !aKeys.has(stagedVersionKey(entry))),
  }
}

/**
 * Returns whether two staged-queue reads describe the same set of pairs.
 * Order does not matter; a differing version for the same package counts as a
 * disagreement, because the key carries the version.
 *
 * @param a - Pairs from the first read.
 * @param b - Pairs from the second read.
 *
 * @returns `true` when neither read holds a pair the other lacks.
 */
export function stagedVersionsAgree(
  a: readonly StagedVersion[],
  b: readonly StagedVersion[],
): boolean {
  const { onlyInA, onlyInB } = compareStagedVersions(a, b)
  return onlyInA.length === 0 && onlyInB.length === 0
}
