/**
 * @file Registry-independent nightly version decision for npm and crates.io.
 */

export interface NightlyReleaseRecord {
  readonly publishedTreeSha: string
  readonly version: string
}

export interface NightlyReleaseDecision {
  readonly reason: string
  readonly version?: string | undefined
}

export interface NightlyReleaseInput {
  readonly currentTreeSha: string
  readonly date: string
  readonly previous?: NightlyReleaseRecord | undefined
  readonly targetVersion: string
}

function validateNightlyInput(input: NightlyReleaseInput): void {
  const { currentTreeSha, date, previous, targetVersion } = input
  if (!/^\d+\.\d+\.\d+$/u.test(targetVersion)) {
    throw new Error(
      `Invalid nightly target. Where: release plan. Saw ${targetVersion}; wanted a stable X.Y.Z target. Fix: name the next stable version.`,
    )
  }
  if (!/^\d{8}$/u.test(date)) {
    throw new Error(
      `Invalid nightly date. Where: release plan. Saw ${date}; wanted YYYYMMDD. Fix: pass the UTC run date.`,
    )
  }
  if (!/^[a-f\d]{40}$/u.test(currentTreeSha)) {
    throw new Error(
      'Invalid source tree. Where: release plan. Saw a non-SHA tree; wanted a full Git tree SHA. Fix: resolve HEAD^{tree} before planning.',
    )
  }
  if (previous && !/^[a-f\d]{40}$/u.test(previous.publishedTreeSha)) {
    throw new Error(
      'Invalid previous nightly source tree. Where: release ledger. Saw a non-SHA tree; wanted a full Git tree SHA. Fix: repair the release metadata before publishing.',
    )
  }
}

function parsePreviousNightly(
  previous: NightlyReleaseRecord | undefined,
  targetVersion: string,
): { date: string; sequence: number } | undefined {
  if (!previous) {
    return undefined
  }
  const prefix = `${targetVersion}-nightly.`
  if (previous && !previous.version.startsWith(prefix)) {
    throw new Error(
      `Invalid previous nightly. Where: release ledger. Saw ${previous.version}; wanted ${prefix}<date>.<sequence>. Fix: select the previous nightly for this target.`,
    )
  }
  // Match the nightly date and sequence after the stable SemVer core.
  const previousMatch = /-nightly\.(\d{8})\.(\d+)$/u.exec(previous.version)
  if (!previousMatch) {
    throw new Error(
      `Invalid previous nightly. Where: release ledger. Saw ${previous.version}; wanted ${prefix}<date>.<sequence>. Fix: repair the release metadata before publishing.`,
    )
  }
  return { date: previousMatch[1]!, sequence: Number(previousMatch[2]) }
}

/**
 * Decide once for both registries before either publisher reserves a version.
 */
export function decideNightlyRelease(
  input: NightlyReleaseInput,
): NightlyReleaseDecision {
  validateNightlyInput(input)
  const { currentTreeSha, date, previous, targetVersion } = input
  const prior = parsePreviousNightly(previous, targetVersion)
  if (previous && previous.publishedTreeSha === currentTreeSha) {
    return { reason: 'Current tree matches the previous published nightly.' }
  }
  const priorDate = prior?.date
  if (priorDate && priorDate > date) {
    throw new Error(
      `Nightly date moved backward. Where: release plan. Saw ${date} after ${priorDate}; wanted a monotonic UTC date. Fix: correct the runner clock.`,
    )
  }
  const sequence = priorDate === date ? prior!.sequence + 1 : 1
  if (!Number.isSafeInteger(sequence)) {
    throw new Error(
      'Nightly sequence overflow. Where: release ledger. Saw an unsafe sequence; wanted a safe integer. Fix: repair the prior version.',
    )
  }
  return {
    reason: 'Current tree changed since the previous published nightly.',
    version: `${targetVersion}-nightly.${date}.${sequence}`,
  }
}
