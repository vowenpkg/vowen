/*
 * @file The bump CLI preamble: the accepted flag set, the usage text, and the
 *   pure argv-to-decision resolver.
 *
 *   Kept apart from the step itself because this script WRITES — version,
 *   CHANGELOG, and a commit — and argv parsing is NON-STRICT. Both arms here
 *   exist because both have bitten: `--help` once fell through to a real bump,
 *   and a typo'd `--dryrun` parses as an unknown flag rather than throwing.
 *
 *   Split out of bump.mts, which was past the 1000-line hard cap.
 */

// `node:util`, deliberately, NOT the lib's wrapper. The publish pipeline runs
// this bump script, so importing the lib here makes a release depend on
// whatever the LAST release shipped. `exe/argv/parse` was a build-stubbed leaf
// in 7.0.1, so the bump stage threw "parseArgs is compiled out of this build"
// and the release that un-stubs the leaf could not run without it.
// A release path must never import a leaf the release itself would ship.
import { parseArgs } from 'node:util'

// Every flag `main` accepts. Kept beside the parseArgs options it mirrors so a
// new flag is added in both places, and `unrecognizedFlags` can refuse the rest.
export const BUMP_FLAGS: ReadonlySet<string> = new Set([
  'dry-run',
  'empty-changelog-entry',
  'help',
  'nightly-version',
  'release-as',
  'write-only',
])

export const BUMP_USAGE = `Usage: node .vowen/scripts/release/bump/run.mts [options]

  Defaults to a minor release and writes package.json + CHANGELOG.md.
  Configured local odai assistance can select patch or minor and add notes.

  --dry-run                    preview; writes nothing
  --release-as <level|X.Y.Z>    minor | patch, or an exact non-major version
  --nightly-version <version>    planned X.Y.Z-nightly.YYYYMMDD.N target
  --write-only                 reserve the next version; skip git commit (CI)
  --empty-changelog-entry <s>   entry when no user-visible changes derive
  --help                       print this and exit

  A committed X.Y.Z-prerelease hint is authoritative and is required for major releases.
  Each CI reservation consumes a version even when staging is not accepted.`

/**
 * The `--flag` tokens in `argv` that `known` does not contain, normalized off
 * their leading dashes and any `=value` tail. A bare `-` or `--` is ignored,
 * and everything after a `--` separator is treated as positional.
 */
export function unrecognizedFlags(
  argv: readonly string[],
  known: ReadonlySet<string>,
): string[] {
  const unknown: string[] = []
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const token = argv[i]!
    if (token === '--') {
      break
    }
    if (!token.startsWith('--') || token.length <= 2) {
      continue
    }
    const name = token.slice(2).split('=')[0]!
    if (name && !known.has(name)) {
      unknown.push(`--${name}`)
    }
  }
  return unknown
}

/**
 * What the CLI preamble decided: print usage, refuse, or proceed with the
 * resolved flags. Pure — no argv globals, no writes — so every arm is
 * assertable without running a bump.
 */
export type BumpInvocation =
  | { kind: 'usage' }
  | { kind: 'refuse'; unknownFlags: readonly string[] }
  | {
      kind: 'run'
      dryRun: boolean
      emptyChangelogEntry: string | undefined
      nightlyVersion: string | undefined
      releaseAs: string | undefined
      writeOnly: boolean
    }

/**
 * Resolve the bump CLI's argv into a decision.
 *
 * Two arms exist because this script WRITES — version, CHANGELOG, and a
 * commit. `--help` must never mutate: parsing is non-strict, so before this was
 * separated a `--help` run fell through to a REAL bump. And an unrecognized
 * flag is refused rather than ignored, because non-strict parsing turns a
 * typo'd `--dryrun` into a live release.
 */
export function resolveBumpInvocation(argv: readonly string[]): BumpInvocation {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      'dry-run': { default: false, type: 'boolean' },
      'release-as': { type: 'string' },
      'write-only': { default: false, type: 'boolean' },
      'empty-changelog-entry': { type: 'string' },
      'nightly-version': { type: 'string' },
      help: { default: false, type: 'boolean' },
    },
    strict: false,
  })
  if (values['help']) {
    return { kind: 'usage' }
  }
  const unknownFlags = unrecognizedFlags(argv, BUMP_FLAGS)
  if (unknownFlags.length) {
    return { kind: 'refuse', unknownFlags }
  }
  return {
    kind: 'run',
    dryRun: !!values['dry-run'],
    emptyChangelogEntry: values['empty-changelog-entry'] as string | undefined,
    nightlyVersion: values['nightly-version'] as string | undefined,
    releaseAs: values['release-as'] as string | undefined,
    writeOnly: !!values['write-only'],
  }
}

/**
 * The refusal text for an unrecognized flag. Separated from the decision so the
 * wording can change without touching the branch logic.
 */
export function unrecognizedFlagsMessage(
  unknownFlags: readonly string[],
): string {
  return (
    `bump: unrecognized flag(s) ${unknownFlags.join(', ')}.\n` +
    `  What:  this script WRITES (version + CHANGELOG + commit), so an\n` +
    `         unrecognized flag is refused rather than ignored — a typo'd\n` +
    `         --dry-run would otherwise perform a real bump.\n` +
    `  Where: the bump CLI.\n` +
    `  Saw:   ${unknownFlags.join(', ')}; wanted one of: ${[...BUMP_FLAGS].toSorted().join(', ')}.\n` +
    `  Fix:   correct the flag, or run --help for the full list.`
  )
}
