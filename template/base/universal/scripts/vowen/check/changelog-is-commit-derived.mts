/**
 * @file Guard against a CHANGELOG entry that LOSES the commits it claims to
 *   release — the failure mode that shipped a 6.0.9 entry describing `feat`
 *   work that landed AFTER the 6.0.9 tag. The publish workflow generates a
 *   release CHANGELOG's derived side from the Conventional Commits being
 *   released. This check fires only for a PENDING release — when `package.json`
 *   version is ahead of the last `v<semver>` tag. For that pending version it
 *   derives expected content via bump.mts's OWN
 *   `deriveReleaseCommits` — the same base + anchor chain + commit stream the
 *   generator used, one implementation for both sides — and asserts every
 *   commit-derived bullet is PRESENT in the section and the anchor/range is
 *   correct. Existing hand-written EXTRAS are tolerated because they can be
 *   input to the generator, and strict matching dropped valid notes in the
 *   past. Agents must not add changelog content as publish preparation. A
 *   present `[Unreleased]` section is never a finding.
 *   `bulletSet` collects every `- ` line in the section flat, with no regard
 *   for which `### <Section>` it sits under — a dev-scoped bullet the generator
 *   segments into `### Internal` (changelog-scopes.mts) still satisfies the
 *   comparison the same as one left under Added/Changed/Fixed, so the segmented
 *   shape never false-fails. A published version (version == last tag) is
 *   historical and not re-validated. Fail-open: any uncertainty (no tag,
 *   shallow clone, unreachable registry, unresolvable range anchor, unreadable
 *   CHANGELOG) skips rather than false-fails. Its recovery messages direct
 *   publish prep through `pnpm run publish:npm`.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { gt } from '@fleet/lib-stable/versions/compare'

import { deriveReleaseCommits } from '../release/bump/run.mts'
import { priorBumpReservation } from '../bump/version-resolution.mts'
import { changelogVersionHint } from '../changelog/commits.mts'
import { composeChangelogSectionFromCommits } from '../changelog/compose.mts'
import { changelogRepoUrl } from '../changelog/links.mts'
import { changelogRequiredAt } from '../release/changelog-policy.mts'
import { documentHeadings, documentListItems } from '../lib/markdown-ast.mts'
import { describeAnchor, lastReleaseTag } from '../lib/release-anchor.mts'
import { REPO_ROOT } from '../paths.mts'
import { runCapture } from '../registry/shared.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

interface PackageJsonShape {
  name?: string | undefined
  private?: boolean | undefined
  repository?: { url?: string | undefined } | string | undefined
  version?: string | undefined
}

const VERSION_HEADING_RE = /^## \[?v?(?<version>\d+\.\d+\.\d+)/

// The `## [Unreleased]` / `## Unreleased` heading — hand-written notes accrue
// there between releases and the bump promotes them, so its presence is never
// a finding: the top-section probe skips past it.
const UNRELEASED_HEADING_RE = /^##\s+\[?unreleased\]?\s*$/i

/**
 * The first `## …` version section of the CHANGELOG (heading through the line
 * before the next `## `), skipping an `## [Unreleased]` block, or `undefined`
 * when the file has no version sections. Boundaries come from the parsed GFM
 * tree, so a `## ` inside a fenced code sample can no longer truncate the
 * section this check compares against the derived one.
 */
export function topChangelogSection(changelog: string): string | undefined {
  const lines = changelog.split(/\r?\n/)
  const headings = documentHeadings(changelog).filter(h => h.depth === 2)
  const at = headings.findIndex(
    h => !UNRELEASED_HEADING_RE.test(lines[h.line]!.trim()),
  )
  if (at === -1) {
    return undefined
  }
  const start = headings[at]!.line
  const end = headings[at + 1]?.line ?? lines.length
  return lines.slice(start, end).join('\n').trim()
}

/**
 * The version in a `## [X.Y.Z]…` / `## vX.Y.Z …` heading, or `undefined`.
 */
export function headingVersion(section: string): string | undefined {
  const m = VERSION_HEADING_RE.exec(section.split(/\r?\n/)[0] ?? '')
  return m?.groups?.['version']
}

/**
 * True when a prefixed or bare release tag exists, reachable or not. The keel
 * squash/consolidation model rewrites main under released tags, so
 * `git describe` (reachability) can resolve an OLDER tag while the version's
 * own tag exists off-lineage — an existing tag means the version is released
 * and its CHANGELOG entry is historical, not pending.
 */
export async function releaseTagExists(version: string): Promise<boolean> {
  const prefixed = `v${version}`
  const r = await runCapture('git', ['tag', '-l', prefixed, version], REPO_ROOT)
  return (
    r.code === 0 &&
    r.stdout.split(/\r?\n/).some(tag => tag === prefixed || tag === version)
  )
}

/**
 * The `- …` bullets of a section, as a normalized set. Entries come from the
 * parsed list items, so a `- ` line inside a fenced code sample — a bullet that
 * QUOTES changelog markup — is no longer counted as an entry of the section.
 *
 * Each item is keyed by its FIRST line, the same key the line scanner produced:
 * the derived side always emits single-line bullets, so keying a hand-wrapped
 * bullet by its whole slice would report drift that isn't there.
 */
export function bulletSet(section: string): Set<string> {
  const out = new Set<string>()
  for (const item of documentListItems(section)) {
    out.add(item.split(/\r?\n/)[0]!.trim())
  }
  return out
}

/**
 * The commit-derived bullets of `expected` that are ABSENT from the committed
 * `section` — the check's one red condition. Extras in `section` beyond the
 * derived set are tolerated by construction: hand-written bullets are
 * human-owned — they accrue under `## [Unreleased]` and the bump promotes
 * them into the release section — so a hand SUPERSET of the derived bullets
 * is a healthy section, never drift. Losing derived content stays red. Both
 * sides go through `bulletSet`, which reads `- ` lines without regard for
 * subsection, so a dev-scoped bullet the generator segments under
 * `### Internal` is compared exactly like one left under Added/Changed/Fixed.
 */
export function missingDerivedBullets(
  section: string,
  expected: string,
): string[] {
  const have = bulletSet(section)
  return [...bulletSet(expected)].filter(b => !have.has(b))
}

/**
 * The manifest + CHANGELOG of a PENDING release, or `undefined` when there is
 * nothing to validate: either file absent, an unreadable/versionless manifest,
 * no prior tag or reservation (first release), or a version whose tag already
 * exists (historical). Every `undefined` here is the fail-open path.
 */
export interface PendingRelease {
  readonly changelog: string
  readonly pkg: PackageJsonShape
  readonly tag: string | undefined
  readonly version: string
}

export async function loadPendingRelease(): Promise<
  PendingRelease | undefined
> {
  if (!changelogRequiredAt(REPO_ROOT)) {
    return undefined
  }
  const pkgPath = path.join(REPO_ROOT, 'package.json')
  const changelogPath = path.join(REPO_ROOT, 'CHANGELOG.md')
  if (!existsSync(pkgPath) || !existsSync(changelogPath)) {
    return undefined
  }
  let pkg: PackageJsonShape
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJsonShape
  } catch {
    return undefined
  }
  const version = pkg.version
  if (!version || pkg.private === true) {
    return undefined
  }
  const tag = await lastReleaseTag()
  const changelog = readFileSync(changelogPath, 'utf8')
  if (
    (!tag && !priorBumpReservation(changelog, version)) ||
    tag === `v${version}` ||
    (await releaseTagExists(version))
  ) {
    return undefined
  }
  return { changelog, pkg, tag, version }
}

/**
 * The failure message for the `-prerelease` hint case, or `''` when the top
 * section sits where it should. A section ABOVE the last release is a draft the
 * upcoming bump owns: it reclaims and regenerates those (see
 * dropChangelogUnreleasedSections in bump.mts). Failing on one is unresolvable
 * — this check runs in preflight, BEFORE the bump that would fix it, so the
 * only escape is hand-editing a script-owned file behind a guard bypass. Both
 * sides read the same rule.
 */
export function hintedSectionFailure(config: {
  base: string
  hinted: string
  topVersion: string | undefined
  version: string
}): string {
  const { base, hinted, topVersion, version } = config
  if (topVersion === base || (topVersion && gt(topVersion, base))) {
    return ''
  }
  return (
    `package.json carries release hint ${version} (next release: ${hinted}) ` +
    `but the top CHANGELOG section is for ${topVersion ?? 'an unparseable heading'}, ` +
    `which is BEHIND the last release ${base}. The ` +
    `publish:npm workflow generates the ${hinted} entry — restore ` +
    `CHANGELOG.md to its ${base} state and don't hand-edit it.`
  )
}

/**
 * The failure message naming the derived bullets the entry lost, capped at the
 * first five so the report stays readable.
 */
export function missingBulletsMessage(config: {
  anchorLabel: string
  missing: readonly string[]
  version: string
}): string {
  const { anchorLabel, missing, version } = config
  const detail: string[] = [
    `  ${missing.length} released commit(s) missing from the entry:`,
  ]
  const bs = missing.slice(0, 5)
  for (let i = 0, { length } = bs; i < length; i += 1) {
    detail.push(`    - ${bs[i]!}`)
  }
  return (
    `The ${version} CHANGELOG entry is missing commit-derived bullet(s) for ` +
    `the commits since ${anchorLabel}.\n` +
    `${detail.join('\n')}\n` +
    `  Rerun \`pnpm run publish:npm\`; its workflow generates the pending ` +
    `release section from the reserved commits. Do not hand-write the section ` +
    `or run the release bump script as separate preparation.`
  )
}

async function main(): Promise<void> {
  const pending = await loadPendingRelease()
  if (!pending) {
    return
  }
  const { changelog, pkg, tag, version } = pending
  const section = topChangelogSection(changelog)
  if (!section) {
    return
  }

  // ONE derivation, shared byte-for-byte with bump.mts's generation (same
  // base, same anchor chain, same commit stream). `undefined` means a prior
  // release exists but no anchor resolves, or the registry is unreachable —
  // fail-open, never regenerate from a widened (older-tag) range that would
  // flag shipped entries as drift.
  const derivation = await deriveReleaseCommits({
    reservedVersion: priorBumpReservation(changelog, version),
    manifestVersion: version,
    packageName: pkg.name,
  })
  if (!derivation) {
    return
  }
  // A published version remains historical when its Git tag is missing.
  if (derivation.publishedVersion === version) {
    return
  }

  // A `-prerelease` hint version means the CHANGELOG entry for the hinted
  // release doesn't exist yet — the release run's bump.mts generates it. Until
  // then the top section must remain the last RELEASED version (registry
  // latest + tag — NOT `git describe`, which resolves an older tag when the
  // newest release's tag is missing); a section already carrying the hinted
  // version is stale or hand-authored.
  const topVersion = headingVersion(section)
  const hinted = changelogVersionHint(version)
  if (hinted) {
    const hintFailure = hintedSectionFailure({
      base: derivation.base,
      hinted,
      topVersion,
      version,
    })
    if (hintFailure) {
      fail(hintFailure)
    }
    return
  }

  // The top CHANGELOG section must be the pending version. A mismatch means the
  // bump touched package.json without a matching CHANGELOG entry, or vice versa.
  if (topVersion !== version) {
    fail(
      `package.json is at ${version} (ahead of tag ${tag}) but the top CHANGELOG ` +
        `section is for ${topVersion ?? 'an unparseable heading'}. Run ` +
        `\`pnpm run publish:npm\`; its workflow generates the ${version} entry — don't hand-edit it.`,
    )
    return
  }

  const { commits } = derivation
  if (commits.length === 0) {
    // No history to derive from, shallow clone — fail-open.
    return
  }
  const repositoryUrl =
    typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  const expected = composeChangelogSectionFromCommits({
    commits,
    // Date is excluded from the comparison, bullets only, so any value is fine.
    date: '0000-00-00',
    repoUrl: changelogRepoUrl(repositoryUrl),
    version,
  })

  // Hand-written bullets beyond the derived set are TOLERATED — hand content
  // is human-owned; it accrues under `## [Unreleased]` and the bump promotes
  // it into the release section. Only LOSING derived content is red.
  const missing = missingDerivedBullets(section, expected)
  if (missing.length === 0) {
    return
  }

  fail(
    missingBulletsMessage({
      anchorLabel: describeAnchor(derivation.anchor),
      missing,
      version,
    }),
  )
}

function fail(message: string): void {
  logger.fail(`changelog-is-commit-derived: ${message}`)
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks that a pending release's CHANGELOG entry keeps every commit-derived bullet",
  help: 'Usage: node scripts/vowen/check/changelog-is-commit-derived.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      main().catch((e: unknown) => {
        logger.error(e)
        // Fail-open: a crash in the check must not block an otherwise-valid
        // push.
        return 0
      }),
    SCRIPT_META,
  )
}
