/**
 * @file Per-kind checkers for the lockstep harness. One `check<Kind>` function
 *   per row kind, each producing the matching `<Kind>Report`. The dispatcher in
 *   `cli.mts` switches on `row.kind` and routes to the right checker; each
 *   checker is independent and pure-ish (reads files / submodules but mutates
 *   only the report it returns). `checkCrossRowConsistency` is the
 *   manifest-wide layer on top: schema validation catches per-row shape, this
 *   catches referential integrity (duplicate ids within an area, dangling
 *   `upstream` aliases, ports pointing at sites that don't exist). `rootDir` is
 *   supplied by the CLI so all path resolution is relative to one canonical
 *   anchor (the repo root computed in `cli.mts` from `import.meta.url`).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import type {
  FeatureParityRow,
  FileForkRow,
  LangParityRow,
  Row,
  SpecConformanceRow,
  VersionPinRow,
} from './schema.mts'
import type {
  FeatureParityReport,
  FileForkReport,
  LangParityReport,
  Manifest,
  SpecConformanceReport,
  VersionPinReport,
} from './types.mts'

import { resolvePinnedSha } from '../gitmodules/hash.mts'
import {
  driftCommitsSince,
  fetchTagsQuiet,
  gitIn,
  isShallowRepo,
  lsRemoteHead,
  resolveCommitSha,
  resolveUpstream,
  shaIsReachable,
  splitLines,
} from './git.mts'
import { resolveTarget } from './auto-bump.mts'
import { countPatternHits, walkDirFiles } from './scan.mts'

export function checkFileFork(
  row: FileForkRow,
  manifest: Manifest,
  area: string,
  rootDir: string,
): FileForkReport {
  const messages: string[] = []
  const upstream = resolveUpstream(manifest, row.upstream, messages)
  const base: FileForkReport = {
    kind: 'file-fork',
    area,
    id: row.id,
    severity: 'ok',
    messages,
    local: row.local,
    upstream: row.upstream,
    upstream_path: row.upstream_path,
    forked_at_sha: row.forked_at_sha,
    drift: [],
  }
  if (!upstream) {
    base.severity = 'error'
    return base
  }
  const submoduleDir = path.join(rootDir, upstream.submodule)
  const localPath = path.join(rootDir, row.local)
  const upstreamFilePath = path.join(submoduleDir, row.upstream_path)

  if (!existsSync(localPath)) {
    base.severity = 'error'
    messages.push(`local file missing: ${row.local}`)
  }
  if (!existsSync(upstreamFilePath)) {
    base.severity = 'error'
    messages.push(
      `upstream file missing — submodule out of date, or upstream_path stale`,
    )
  }
  if (!shaIsReachable(submoduleDir, row.forked_at_sha)) {
    base.severity = 'error'
    messages.push(
      `forked_at_sha unreachable in submodule — submodule too shallow, or SHA typo`,
    )
  }
  if (base.severity === 'error') {
    return base
  }
  const drift = driftCommitsSince(
    submoduleDir,
    row.forked_at_sha,
    row.upstream_path,
  )
  base.drift = drift
  if (drift.length > 0) {
    base.severity = 'drift'
    messages.push(
      `${drift.length} upstream commit(s) since fork — review for bugfixes/features`,
    )
  }
  return base
}

// Tag/head-based drift for a shallow submodule clone. Severity mapping: a
// newer stable tag in the pin's scheme OR a moved origin/HEAD → drift; pin
// current → ok; unreachable remote or an unparseable/ambiguous tag scheme →
// error. Every non-ok path carries a message, so a shallow clone never reads
// falsely clean.
export function shallowVersionPinDrift(
  base: VersionPinReport,
  row: VersionPinRow,
  effectivePin: string,
  submodulePath: string,
  submoduleDir: string,
  options?: { tagsFetched?: boolean | undefined } | undefined,
): VersionPinReport {
  const { tagsFetched = false } = {
    __proto__: null,
    ...options,
  } as { tagsFetched?: boolean | undefined }
  const { messages } = base
  if (!tagsFetched) {
    base.severity = 'error'
    messages.push(
      `drift unknown — ${submodulePath} is a shallow clone (vowen-mandated) and the tag fetch failed; re-run online, or resolve via .vowen/scripts/lockstep/auto-bump.mts --plan`,
    )
    return base
  }
  let tags: string[] = []
  try {
    tags = splitLines(gitIn(submoduleDir, ['tag', '--list'])).filter(t =>
      t.trim(),
    )
  } catch {
    // No readable tag list — the ls-remote HEAD compare below still runs.
  }
  // `track-latest` here regardless of the row's policy: this is the REPORT
  // layer, and the signal is "a newer stable tag exists"; policy enforcement
  // major-gate, locked, stays in the auto-bump planner.
  const { skipReason, targetTag } = resolveTarget(
    row.pinned_tag,
    tags,
    'track-latest',
  )
  if (targetTag) {
    base.severity = 'drift'
    messages.push(
      `newer stable tag ${targetTag} (pinned ${row.pinned_tag ?? effectivePin.slice(0, 12)}); commit distance unavailable in a shallow clone — bump via .vowen/scripts/lockstep/auto-bump.mts`,
    )
    return base
  }
  if (
    skipReason &&
    skipReason !== 'already at the latest stable tag' &&
    skipReason !== 'no parseable stable tags found'
  ) {
    // Unparseable pinned tag or an ambiguous multi-scheme tag set — a human
    // decision, surfaced loud.
    base.severity = 'error'
    messages.push(`drift unknown — ${skipReason}`)
    return base
  }
  const remoteHead = lsRemoteHead(submoduleDir)
  if (!remoteHead) {
    base.severity = 'error'
    messages.push(
      `drift unknown — ${submodulePath} is a shallow clone (vowen-mandated) and \`git ls-remote origin HEAD\` failed; re-run online`,
    )
    return base
  }
  if (remoteHead !== effectivePin) {
    base.severity = 'drift'
    messages.push(
      `origin/HEAD is ${remoteHead.slice(0, 12)} (pinned ${effectivePin.slice(0, 12)}${row.pinned_tag ? `, tag ${row.pinned_tag}` : ''}); commit distance unavailable in a shallow clone`,
    )
  }
  return base
}

/**
 * The fault message for a stored `pinned_sha` that disagrees with the
 * authoritative `.gitmodules` ref, `undefined` when they agree. `pinned_sha` is
 * derived now, so a stale stored copy is a defect. Derived rows carry
 * `pinned_sha === gmSha`, so this never false-positives on the normal path.
 */
export function versionPinShaMismatchMessage(
  row: VersionPinRow,
  gmSha: string | undefined,
): string | undefined {
  if (!row.pinned_sha || !gmSha || row.pinned_sha === gmSha) {
    return undefined
  }
  return `manifest pinned_sha (${row.pinned_sha.slice(0, 12)}) disagrees with authoritative .gitmodules ref (${gmSha.slice(0, 12)}) — pinned_sha is derived; remove it so .gitmodules is the single source of truth`
}

export interface VersionPinCheckoutState {
  /**
   * The submodule's `HEAD` sha, `undefined` when it could not be read.
   */
  readonly headSha: string | undefined
  /**
   * Why the checkout does not stand behind the pin, `undefined` when it does.
   */
  readonly fault: string | undefined
}

/**
 * Whether the submodule on disk is checked out at the pin. Reports the first
 * fault found: a missing checkout, an unreachable pin, an unreadable `HEAD`, or
 * a `HEAD` that names another commit.
 */
export function inspectVersionPinCheckout(
  submodulePath: string,
  submoduleDir: string,
  effectivePin: string,
): VersionPinCheckoutState {
  if (!existsSync(submoduleDir)) {
    return {
      fault: `submodule not checked out at ${submodulePath} — run \`node .vowen/scripts/git/submodule/partial.mts clone ${submodulePath}\` (a vowen upstream reference has no gitlink, so \`git submodule update --init\` cannot resolve its pathspec)`,
      headSha: undefined,
    }
  }
  if (!shaIsReachable(submoduleDir, effectivePin)) {
    return {
      fault: `pinned_sha unreachable — submodule too shallow, or SHA typo`,
      headSha: undefined,
    }
  }
  let head = ''
  try {
    head = gitIn(submoduleDir, ['rev-parse', 'HEAD']).trim()
  } catch {
    return { fault: `could not read submodule HEAD`, headSha: undefined }
  }
  // effectivePin may be an annotated tag's OWN sha (distinct from the commit it
  // names) - dereference before comparing so a correctly checked-out
  // annotated-tag pin doesn't read as drift.
  let effectivePinCommit = effectivePin
  try {
    effectivePinCommit = resolveCommitSha(submoduleDir, effectivePin)
  } catch {
    // Fall through with the raw pin; the mismatch below still reports
    // accurately if dereferencing genuinely fails.
  }
  if (head !== effectivePinCommit) {
    return {
      fault: `submodule HEAD (${head.slice(0, 12)}) does not match .gitmodules ref (${effectivePin.slice(0, 12)}) — run \`git -C ${submodulePath} fetch origin ${effectivePin} && git -C ${submodulePath} checkout --detach ${effectivePin}\` (a vowen upstream reference has no gitlink, so \`git submodule update\` has nothing to drive)`,
      headSha: head,
    }
  }
  return { fault: undefined, headSha: head }
}

/**
 * The upstream default-branch ref drift is counted against, empty when the
 * clone has fetched no `origin/*` ref to count toward.
 */
export function resolveOriginDriftRef(submoduleDir: string): string {
  let lines: string[] = []
  try {
    const remoteRefs = gitIn(submoduleDir, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/remotes/origin/',
    ])
    lines = splitLines(remoteRefs).filter(s => s.trim())
  } catch {
    // no remotes available — the caller reports drift as unknown.
    return ''
  }
  const preferred = [
    'refs/remotes/origin/HEAD',
    'refs/remotes/origin/main',
    // inclusive-language: external-api — git's historical default branch.
    'refs/remotes/origin/master',
  ]
  for (let i = 0, { length } = preferred; i < length; i += 1) {
    const ref = preferred[i]!
    if (lines.includes(ref)) {
      return ref
    }
  }
  return ''
}

/**
 * Count upstream commits since the pin and record them on the report.
 *
 * Adapt-step (`materialization: sparse`) scopes drift to the consumed cone:
 * upstream commits outside `sparse_cone` don't touch what we vendor, so they
 * are not drift. A `full` (lock-step) pin counts every commit on the branch.
 */
export function recordUpstreamDriftSincePin(
  base: VersionPinReport,
  row: VersionPinRow,
  submoduleDir: string,
  effectivePin: string,
  driftRef: string,
): void {
  const cone = row.materialization === 'sparse' ? (row.sparse_cone ?? []) : []
  const revArgs = ['rev-list', '--count', `${effectivePin}..${driftRef}`]
  if (cone.length) {
    revArgs.push('--', ...cone)
  }
  let count = ''
  try {
    count = gitIn(submoduleDir, revArgs).trim()
  } catch {
    // silent — drift ref not fetched.
    return
  }
  const n = parseInt(count, 10)
  if (Number.isNaN(n) || n <= 0) {
    return
  }
  base.drift_count = n
  base.severity = 'drift'
  const tagSuffix = row.pinned_tag ? ` (from ${row.pinned_tag})` : ''
  const coneSuffix = cone.length ? ` (sparse: within ${cone.join(', ')})` : ''
  base.messages.push(
    `${n} upstream commit(s) since pin${tagSuffix} on ${driftRef.replace('refs/remotes/', '')}${coneSuffix}`,
  )
}

export function checkVersionPin(
  row: VersionPinRow,
  manifest: Manifest,
  area: string,
  rootDir: string,
): VersionPinReport {
  const messages: string[] = []
  const upstream = resolveUpstream(manifest, row.upstream, messages)
  const base: VersionPinReport = {
    kind: 'version-pin',
    area,
    id: row.id,
    severity: 'ok',
    messages,
    upstream: row.upstream,
    pinned_sha: row.pinned_sha,
    pinned_tag: row.pinned_tag ?? undefined,
    upgrade_policy: row.upgrade_policy,
    head_sha: undefined,
    drift_count: 0,
  }
  if (!upstream) {
    base.severity = 'error'
    return base
  }
  // The authoritative pin is the `.gitmodules` `ref =`, single source of truth.
  // `effectivePin` prefers a legacy stored `pinned_sha` (a belt for direct
  // callers / unit tests that bypass loadManifestTree — the harness path already
  // fills row.pinned_sha from the same ref), else derives it here.
  const gmSha = resolvePinnedSha(
    path.join(rootDir, '.gitmodules'),
    upstream.submodule,
  )
  const effectivePin = row.pinned_sha ?? gmSha
  base.pinned_sha = effectivePin
  if (!effectivePin) {
    base.severity = 'error'
    messages.push(
      `version-pin has no pinned_sha and no \`ref =\` resolvable in .gitmodules for ${upstream.submodule} — add the submodule's ref to .gitmodules`,
    )
    return base
  }
  const mismatch = versionPinShaMismatchMessage(row, gmSha)
  if (mismatch) {
    base.severity = 'error'
    messages.push(mismatch)
    return base
  }
  const submoduleDir = path.join(rootDir, upstream.submodule)
  const checkout = inspectVersionPinCheckout(
    upstream.submodule,
    submoduleDir,
    effectivePin,
  )
  base.head_sha = checkout.headSha
  if (checkout.fault) {
    base.severity = 'error'
    messages.push(checkout.fault)
    return base
  }

  // Refresh remote-tracking refs + tags BEFORE counting. A shallow / partial /
  // never-fetched submodule clone carries a STALE `origin/*` ref, so the
  // `pinned_sha..origin` count silently under-reports — the opentui incident,
  // where drift read "1 commit" while the true gap was 211 commits / 3 minor
  // releases. Best-effort: an offline run falls through to the loud detection
  // below rather than trusting an unrefreshed count.
  const tagsFetched = fetchTagsQuiet(submoduleDir)

  // A shallow clone can't yield a trustworthy count — `rev-list` truncates at
  // the graft boundary — and vowen upstream submodules are MANDATED shallow
  // single-branch, so "unshallow first" is never the answer. Derive drift from
  // the fetched tag set and the remote default-branch head instead: the
  // actionable signal for a version-pin is a newer stable tag (or untagged
  // default-branch movement), not a local commit count.
  if (isShallowRepo(submoduleDir)) {
    return shallowVersionPinDrift(
      base,
      row,
      effectivePin,
      upstream.submodule,
      submoduleDir,
      { tagsFetched },
    )
  }

  // Count commits on the upstream default branch since pinned SHA, using the
  // ref refreshed above.
  const driftRef = resolveOriginDriftRef(submoduleDir)
  if (!driftRef) {
    // No origin remote ref even after a fetch attempt. A "0" here would read as
    // clean, so report drift as UNKNOWN and LOUD — the clone hasn't fetched the
    // refs/tags a count needs.
    base.severity = 'error'
    messages.push(
      `drift unknown — no origin remote ref/tags fetched for ${upstream.submodule}; run \`git fetch --tags\` before trusting drift`,
    )
    return base
  }
  recordUpstreamDriftSincePin(base, row, submoduleDir, effectivePin, driftRef)
  return base
}

export function checkFeatureParity(
  row: FeatureParityRow,
  _manifest: Manifest,
  area: string,
  rootDir: string,
): FeatureParityReport {
  const messages: string[] = []
  const base: FeatureParityReport = {
    kind: 'feature-parity',
    area,
    id: row.id,
    severity: 'ok',
    messages,
    upstream: row.upstream,
    local_area: row.local_area,
    criticality: row.criticality,
    code_score: 0,
    test_score: 0,
    fixture_score: 0,
    total_score: 0,
  }
  const localAreaPath = path.join(rootDir, row.local_area)
  if (!existsSync(localAreaPath)) {
    base.severity = 'error'
    messages.push(`local_area path missing: ${row.local_area}`)
    return base
  }

  const codePatterns = row.code_patterns ?? []
  const testPatterns = row.test_patterns ?? []
  // Match source file extensions: .mjs, .mts, .js, .ts, .jsx, .tsx, and .json.
  // Excludes test dirs and .test./.spec. files so only production code counts.
  const codeFiles = walkDirFiles(localAreaPath, /\.(?:json|m?[jt]sx?)$/).filter(
    f => !/[/\\](?:__tests__|test|tests)[/\\]|\.test\.|\.spec\./.test(f),
  )

  const codeScore =
    codePatterns.length === 0
      ? 1
      : countPatternHits(codeFiles, codePatterns) / codePatterns.length

  // Test files: by default search local_area; if test_area is set, search
  // that directory instead (sdxgen-style where tests live outside the
  // parser directory). The extension regex matches the same source file types
  // as above; the directory/name filter keeps only files inside __tests__,
  // test, or tests folders or whose basename contains .test. or .spec.
  const testAreaPath = path.join(rootDir, row.test_area ?? row.local_area)
  // Trailing .json, or .js/.ts/.jsx/.tsx with an optional leading m for .mjs/.mts.
  const testAreaFiles = walkDirFiles(testAreaPath, /\.(?:json|m?[jt]sx?)$/)
  const testFiles = row.test_area
    ? testAreaFiles
    : testAreaFiles.filter(f =>
        // Keep only files inside an __tests__/test/tests folder, or whose
        // basename contains `.test.` or `.spec.`.
        /[/\\](?:__tests__|test|tests)[/\\]|\.test\.|\.spec\./.test(f),
      )
  const testScore =
    testPatterns.length === 0
      ? 1
      : countPatternHits(testFiles, testPatterns) / testPatterns.length

  let fixtureScore = 1
  if (row.fixture_check) {
    const fixturePath = path.join(rootDir, row.fixture_check.fixture_path)
    if (!existsSync(fixturePath)) {
      fixtureScore = 0
      messages.push(`fixture not found: ${row.fixture_check.fixture_path}`)
    } else if (row.fixture_check.snapshot_path) {
      const snapPath = path.join(rootDir, row.fixture_check.snapshot_path)
      if (!existsSync(snapPath)) {
        fixtureScore = 0
        messages.push(
          `snapshot not found: ${row.fixture_check.snapshot_path} — run test suite to generate`,
        )
      }
    }
  }

  base.code_score = Math.round(codeScore * 100) / 100
  base.test_score = Math.round(testScore * 100) / 100
  base.fixture_score = Math.round(fixtureScore * 100) / 100
  const total = 0.3 * codeScore + 0.3 * testScore + 0.4 * fixtureScore
  base.total_score = Math.round(total * 100) / 100

  // Floor: higher criticality = stricter. Cap at 0.85 so 10/10 criticality
  // doesn't demand perfect pattern coverage, code is prose, patterns miss.
  const floor = Math.min(0.85, row.criticality / 10)
  if (total < floor) {
    base.severity = 'drift'
    messages.push(
      `parity score ${base.total_score} below floor ${Math.round(floor * 100) / 100} (criticality ${row.criticality})`,
    )
  }
  return base
}

export function checkSpecConformance(
  row: SpecConformanceRow,
  manifest: Manifest,
  area: string,
  rootDir: string,
): SpecConformanceReport {
  const messages: string[] = []
  const upstream = resolveUpstream(manifest, row.upstream, messages)
  const base: SpecConformanceReport = {
    kind: 'spec-conformance',
    area,
    id: row.id,
    severity: 'ok',
    messages,
    upstream: row.upstream,
    local_impl: row.local_impl,
    spec_version: row.spec_version,
    spec_path: row.spec_path ?? undefined,
  }
  if (!upstream) {
    base.severity = 'error'
    return base
  }
  const localImplPath = path.join(rootDir, row.local_impl)
  if (!existsSync(localImplPath)) {
    base.severity = 'error'
    messages.push(`local_impl missing: ${row.local_impl}`)
    return base
  }
  if (row.spec_path) {
    const specPath = path.join(rootDir, upstream.submodule, row.spec_path)
    if (!existsSync(specPath)) {
      base.severity = 'error'
      messages.push(`spec_path missing in upstream submodule: ${row.spec_path}`)
      return base
    }
  }
  return base
}

export function checkLangParity(
  row: LangParityRow,
  manifest: Manifest,
  area: string,
): LangParityReport {
  const messages: string[] = []
  const base: LangParityReport = {
    kind: 'lang-parity',
    area,
    id: row.id,
    severity: 'ok',
    messages,
    category: row.category,
    ports: row.ports,
  }

  const declaredSites = Object.keys(manifest.sites ?? {})
  if (declaredSites.length === 0) {
    base.severity = 'error'
    messages.push(`manifest has lang-parity rows but no top-level 'sites' map`)
    return base
  }

  for (let i = 0, { length } = declaredSites; i < length; i += 1) {
    const site = declaredSites[i]!
    if (!(site in row.ports)) {
      base.severity = 'error'
      messages.push(`port '${site}' missing (declared in sites)`)
    }
  }
  const ports = Object.keys(row.ports)
  for (let i = 0, { length } = ports; i < length; i += 1) {
    const port = ports[i]!
    if (!declaredSites.includes(port)) {
      base.severity = 'error'
      messages.push(`port '${port}' not in sites map`)
    }
    const state = row.ports[port]!
    if (state.status === 'opt-out' && (!state.reason || !state.reason.trim())) {
      base.severity = 'error'
      messages.push(`port '${port}' is opt-out without a reason`)
    }
  }

  if (row.category === 'rejected') {
    const rejectedPorts = Object.keys(row.ports)
    for (let i = 0, { length } = rejectedPorts; i < length; i += 1) {
      const port = rejectedPorts[i]!
      const state = row.ports[port]!
      if (state.status !== 'opt-out') {
        base.severity = 'drift'
        messages.push(
          `REJECTED anti-pattern reintroduced: port '${port}' is '${state.status}' (must be 'opt-out' for category=rejected)`,
        )
      }
    }
  }

  return base
}

// ---------------------------------------------------------------------------
// Cross-row consistency checks, beyond the schema's per-row validation.
// ---------------------------------------------------------------------------

/**
 * Record `row`'s id against its area and report a collision. Ids are unique per
 * area, not globally: the same concept can legitimately appear in several areas
 * (e.g. ultrathink has `transport-stdio` in both lsp and mcp).
 */
export function duplicateRowIdError(
  row: Row,
  area: string,
  loc: string,
  seenIdsPerArea: Map<string, Set<string>>,
): string | undefined {
  let areaIds = seenIdsPerArea.get(area)
  if (!areaIds) {
    areaIds = new Set()
    seenIdsPerArea.set(area, areaIds)
  }
  const duplicate = areaIds.has(row.id)
  areaIds.add(row.id)
  return duplicate ? `${loc} duplicate id within area` : undefined
}

/**
 * Report an `upstream` alias on a row kind that carries one when the alias is
 * absent from the manifest's `upstreams` map.
 */
export function unknownUpstreamAliasError(
  row: Row,
  loc: string,
  upstreamAliases: ReadonlySet<string>,
): string | undefined {
  if (
    row.kind !== 'feature-parity' &&
    row.kind !== 'file-fork' &&
    row.kind !== 'spec-conformance' &&
    row.kind !== 'version-pin'
  ) {
    return undefined
  }
  if (upstreamAliases.has(row.upstream)) {
    return undefined
  }
  return `${loc} upstream '${row.upstream}' not in upstreams map (known: ${[...upstreamAliases].join(', ') || '(none)'})`
}

/**
 * Adapt-step: a `sparse` version-pin must name the cone it consumes, else the
 * drift scope is undefined — it would silently fall back to counting the whole
 * branch, defeating the point of sparse.
 */
export function sparseConeMissingError(
  row: Row,
  loc: string,
): string | undefined {
  if (row.kind !== 'version-pin' || row.materialization !== 'sparse') {
    return undefined
  }
  if (row.sparse_cone && row.sparse_cone.length > 0) {
    return undefined
  }
  return `${loc} materialization 'sparse' requires a non-empty sparse_cone (the upstream paths the adapt-step consumes)`
}

/**
 * Report every port key on a lang-parity row that names no declared site.
 */
export function langParityPortErrors(
  row: Row,
  loc: string,
  siteKeys: ReadonlySet<string>,
): string[] {
  if (row.kind !== 'lang-parity') {
    return []
  }
  const errors: string[] = []
  const langPorts = Object.keys(row.ports)
  for (let i = 0, { length } = langPorts; i < length; i += 1) {
    const port = langPorts[i]!
    if (!siteKeys.has(port)) {
      errors.push(
        `${loc} port '${port}' not in sites map (known: ${[...siteKeys].join(', ') || '(none)'})`,
      )
    }
  }
  return errors
}

/**
 * Cross-row checks that schema validation can't express: unique ids, upstream
 * refs resolve to the `upstreams` map, port keys resolve to the `sites` map.
 * The TypeBox pass (`validateSchema(LockstepManifestSchema, …)` in
 * `readManifest`) already covers per-row shape, enum values, id pattern, and
 * required fields — this is the referential-integrity layer on top.
 */
export function checkCrossRowConsistency(
  rowsWithArea: Array<{ row: Row; area: string }>,
  merged: Manifest,
): string[] {
  const errors: string[] = []
  const seenIdsPerArea = new Map<string, Set<string>>()
  const upstreamAliases = new Set(Object.keys(merged.upstreams ?? {}))
  const siteKeys = new Set(Object.keys(merged.sites ?? {}))

  for (const { row, area } of rowsWithArea) {
    const loc = `[${area}/${row.id}]`
    const duplicateId = duplicateRowIdError(row, area, loc, seenIdsPerArea)
    if (duplicateId) {
      errors.push(duplicateId)
    }
    const unknownUpstream = unknownUpstreamAliasError(row, loc, upstreamAliases)
    if (unknownUpstream) {
      errors.push(unknownUpstream)
    }
    const sparseCone = sparseConeMissingError(row, loc)
    if (sparseCone) {
      errors.push(sparseCone)
    }
    errors.push(...langParityPortErrors(row, loc, siteKeys))
  }

  return errors
}
