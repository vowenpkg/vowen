/*
 * @file Stager + verifier for cross-org binary-tail publishes. Consumed by
 *   keel-bin (standalone CLI tails) and keel-addon (.node NAPI tails) to
 *   download, verify, and stage tails built in a different repo before
 *   publishing them under the consumer's npm scope. This module does NOT call
 *   `npm publish`. It returns a structured staging result; the consumer's
 *   wrapping script loops the staged tails and invokes its own publish runner
 *   (keel-canonical staged-publish flow, direct `pnpm publish`, etc.). The
 *   split lets each consumer pick its own publish-call shape without forking
 *   the verify-and-stage logic. Trust model — every successful stage requires
 *   ALL of:
 *
 *   1. Allowlist match — `findAllowlistEntry(allowlist, sourceRepo, releaseTag)`
 *      returns a row.
 *   2. Tag conformance — release tag matches the row's `tagPattern` regex
 *      (anchored).
 *   3. Triplet conformance — every downloaded archive's parsed triplet is in the
 *      row's `triplets` set.
 *   4. Name conformance — every archive's `package.json.name` equals
 *      `buildTailPackageName(entry, triplet)`.
 *   5. SHA verification — every asset's sha256 matches its line in the release's
 *      checksums manifest (the row's `checksumsAsset`, default `SHA256SUMS`).
 *   6. Attestation verification — `gh attestation verify` against the row's
 *      `attestationSubject` passes for every asset AND for the checksums
 *      manifest itself. Any failure aborts the whole family — no partial
 *      stage. The staging directory is left in place on failure for
 *      diagnostics; the consumer's wrapping script is responsible for cleanup
 *      on retry.
 *
 * @see ./source-allowlist.mts for `SourceAllowlistEntry` + helpers.
 * @see ./pack-app-triplets.mts for the canonical triplet set.
 */

import { chmodSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { safeDelete, safeMkdir } from '@fleet/lib-stable/fs/safe'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  extractVersionFromTag,
  findArchiveForTriplet,
  findRawBinaryForTriplet,
  parseShaSums,
  runCommand,
  sha256Of,
  verifyAttestation,
} from './multi-package-publish-verify.mts'
import type { PackAppTriplet } from './pack-app-triplets.mts'
import {
  buildTailPackageName,
  findAllowlistEntry,
} from './source-allowlist.mts'
import type {
  GitHubRepoSlug,
  SourceAllowlistEntry,
} from './source-allowlist.mts'
import { tarExecutable } from '../archives/tar-executable.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

const logger = getDefaultLogger()

/**
 * Configuration the consumer (keel-bin / keel-addon) supplies. Splits the
 * per-publisher policy from the cross-publisher stage logic.
 */
export interface MultiPackagePublishConfig {
  /**
   * The consumer's source-allowlist. Imported by the consumer from its own
   * `scripts/source-allowlist.mts` and passed in.
   */
  readonly allowlist: readonly SourceAllowlistEntry[]

  /**
   * GitHub `<owner>/<repo>` of the source repo whose release we're staging
   * from. Used to look up the allowlist row + as the `--repo` arg for `gh
   * release download` and `gh attestation verify`.
   */
  readonly sourceRepo: GitHubRepoSlug

  /**
   * Release tag in the source repo. Must match exactly one allowlist row's
   * `tagPattern`.
   */
  readonly releaseTag: string

  /**
   * Locate this consumer's per-tail package directory for a given triplet.
   * Returns the absolute path to the directory containing the tail's
   * `package.json`. The directory MUST exist (the consumer pre-creates per-tail
   * manifest dirs in its repo).
   *
   * Examples:
   *
   * - Keel-bin: `(triplet) => path.join(rootPath, 'packages',
   *   \`${prefix}${triplet}`)`
   * - Keel-addon: `(triplet) => path.join(rootPath, 'packages', 'npm',
   *   '@keel-addon', \`${prefix}${triplet}`)`
   */
  readonly tailDirFor: (triplet: PackAppTriplet) => string

  /**
   * Relative path inside the tail directory where the extracted binary should
   * land. Caller controls so a .node addon goes to e.g. `acorn.node` while a
   * CLI goes to `bin/acorn` (or `bin/acorn.exe` for win32 triplets).
   */
  readonly binaryPathInTail: (triplet: PackAppTriplet) => string

  /**
   * Absolute path to the staging directory the library uses for extraction +
   * verification scratch. Cleared at start, populated during run, left in place
   * on failure.
   */
  readonly stagingDir: string

  /**
   * Optional dry-run flag. When true: download + verify + stage, but don't
   * overwrite the consumer's `packages/<tail>/` tree.
   */
  readonly dryRun?: boolean | undefined

  /**
   * Optional triplet filter — if set, only stage these triplets even if the
   * allowlist entry permits more. For partial-rebuild scenarios or smoke
   * tests.
   */
  readonly tripletsFilter?: readonly PackAppTriplet[] | undefined

  /**
   * Injectable shell-free command runner for offline integration tests.
   */
  readonly runCommand?: typeof runCommand | undefined
}

/**
 * Per-tail staging outcome. Returned for every triplet attempted.
 */
export interface TailStageOutcome {
  readonly triplet: PackAppTriplet
  readonly tailName: string
  readonly version: string
  readonly tailDir: string
  readonly stagedBinary: string
  readonly stagedManifest: string
  readonly sha256: string
}

/**
 * Top-level result of a staging run. Either every tail in the requested set
 * succeeded, or the run aborted at the first failure and `tails` is empty.
 */
export interface MultiPackagePublishResult {
  readonly entry: SourceAllowlistEntry
  readonly releaseTag: string
  readonly version: string
  readonly tails: readonly TailStageOutcome[]
}

/**
 * Thrown when a stage attempt fails. Carries the stage where it failed + the
 * offending tail, if known, so the wrapping script can render a focused error.
 */
export class MultiPackageStageError extends Error {
  readonly stage:
    | 'allowlist-miss'
    | 'tag-version-parse'
    | 'download'
    | 'sha-mismatch'
    | 'sha-list-missing'
    | 'attestation'
    | 'archive-extract'
    | 'tail-dir-missing'
    | 'triplet-conformance'
    | 'name-conformance'
    | 'manifest-write'
  readonly triplet?: PackAppTriplet | undefined

  constructor(
    message: string,
    stage: MultiPackageStageError['stage'],
    triplet?: PackAppTriplet | undefined,
  ) {
    super(message)
    this.name = 'MultiPackageStageError'
    this.stage = stage
    this.triplet = triplet
  }
}

/**
 * The checksums manifest for a release, plus the asset name it was read from
 * so a later mismatch can name the file it checked against.
 */
export interface ReleaseChecksums {
  readonly checksumsAsset: string
  readonly sumsPath: string
  readonly sums: Map<string, string>
}

/**
 * The one release asset that carries a triplet's binary. `archiveName` is set
 * only when the asset is a tarball; a `cli` family may ship a raw binary.
 */
export interface TripletAsset {
  readonly archiveName: string | undefined
  readonly assetName: string
  readonly assetPath: string
}

/**
 * Stage 4 — pull every asset of the source release into the staging dir.
 */
export async function downloadReleaseAssets(
  config: MultiPackagePublishConfig,
  command: typeof runCommand,
): Promise<void> {
  logger.log(
    `Downloading release assets: ${config.sourceRepo} @ ${config.releaseTag}`,
  )
  const downloadResult = await command(
    'gh',
    [
      'release',
      'download',
      config.releaseTag,
      '--repo',
      config.sourceRepo,
      '--dir',
      config.stagingDir,
    ],
    config.stagingDir,
  )
  if (downloadResult.code !== 0) {
    throw new MultiPackageStageError(
      `gh release download failed (exit ${downloadResult.code}): ${downloadResult.stderr}`,
      'download',
    )
  }
}

/**
 * Stage 5 — read the release's hash manifest. A release without one is never
 * staged: there would be nothing to verify the downloaded bytes against.
 */
export function readReleaseChecksums(
  config: MultiPackagePublishConfig,
  entry: SourceAllowlistEntry,
): ReleaseChecksums {
  const checksumsAsset = entry.checksumsAsset ?? 'SHA256SUMS'
  const sumsPath = path.join(config.stagingDir, checksumsAsset)
  if (!existsSync(sumsPath)) {
    throw new MultiPackageStageError(
      `Release ${config.releaseTag} has no ${checksumsAsset} file. Refusing to stage without a hash manifest.`,
      'sha-list-missing',
    )
  }
  return {
    checksumsAsset,
    sumsPath,
    sums: parseShaSums(readFileSync(sumsPath, 'utf8')),
  }
}

/**
 * The release asset carrying `triplet`. Convention: `<prefix><triplet>.tgz` or
 * `<prefix><triplet>.tar.gz`. A `cli` family that ships a raw, extension-less
 * per-triplet binary instead of a tarball (`<binaryName>-<triplet>`, `.exe` for
 * win32) falls back to that.
 */
export function resolveTripletAsset(
  config: MultiPackagePublishConfig,
  entry: SourceAllowlistEntry,
  triplet: PackAppTriplet,
): TripletAsset {
  const archiveName = findArchiveForTriplet(
    config.stagingDir,
    entry.namePrefix,
    triplet,
  )
  const rawBinaryName =
    archiveName === undefined && entry.kind === 'cli'
      ? findRawBinaryForTriplet(config.stagingDir, entry.binaryName, triplet)
      : undefined
  const assetName = archiveName ?? rawBinaryName
  if (!assetName) {
    const exeSuffix = triplet.startsWith('win32-') ? '.exe' : ''
    throw new MultiPackageStageError(
      `No archive or raw binary in release for triplet ${triplet} (expected ${entry.namePrefix}${triplet}.{tgz,tar.gz} or ${entry.binaryName}-${triplet}${exeSuffix}).`,
      'download',
      triplet,
    )
  }
  return {
    archiveName,
    assetName,
    assetPath: path.join(config.stagingDir, assetName),
  }
}

/**
 * Hash the downloaded asset and hold it against its line in the checksums
 * manifest. Returns the verified sha so the outcome can report it.
 */
export function verifiedTripletAssetSha(
  asset: TripletAsset,
  checksums: ReleaseChecksums,
  triplet: PackAppTriplet,
): string {
  const actualSha = sha256Of(asset.assetPath)
  const expectedSha = checksums.sums.get(asset.assetName)
  if (!expectedSha) {
    throw new MultiPackageStageError(
      `${asset.assetName} not listed in ${checksums.checksumsAsset}.`,
      'sha-mismatch',
      triplet,
    )
  }
  if (actualSha !== expectedSha) {
    throw new MultiPackageStageError(
      `${asset.assetName} sha256 mismatch: got ${actualSha}, expected ${expectedSha}.`,
      'sha-mismatch',
      triplet,
    )
  }
  return actualSha
}

/**
 * Unpack a tarball asset and hold its manifest name against the name the
 * allowlist row says this tail must publish under. Returns the extraction
 * directory, empty for a raw-binary asset that has nothing to unpack.
 */
export async function extractTailArchive(
  config: MultiPackagePublishConfig,
  command: typeof runCommand,
  asset: TripletAsset,
  expectedName: string,
  triplet: PackAppTriplet,
): Promise<string> {
  const { archiveName } = asset
  if (!archiveName) {
    return ''
  }
  const extractDir = path.join(config.stagingDir, `extract-${triplet}`)
  await safeMkdir(extractDir, { recursive: true })
  const extractResult = await command(
    tarExecutable(),
    ['-xzf', asset.assetPath, '-C', extractDir],
    config.stagingDir,
  )
  if (extractResult.code !== 0) {
    throw new MultiPackageStageError(
      `tar extract failed for ${archiveName}: ${extractResult.stderr}`,
      'archive-extract',
      triplet,
    )
  }
  const extractedManifestPath = path.join(extractDir, 'package.json')
  if (!existsSync(extractedManifestPath)) {
    throw new MultiPackageStageError(
      `Extracted archive ${archiveName} has no package.json at the top level.`,
      'archive-extract',
      triplet,
    )
  }
  const extractedManifest = JSON.parse(
    readFileSync(extractedManifestPath, 'utf8'),
  ) as { name?: string | undefined; version?: string | undefined }
  if (extractedManifest.name !== expectedName) {
    throw new MultiPackageStageError(
      `Extracted ${archiveName} name mismatch: got ${extractedManifest.name}, expected ${expectedName}.`,
      'name-conformance',
      triplet,
    )
  }
  return extractDir
}

/**
 * Read the consumer's tail manifest, hold its name against the allowlist row,
 * and write it back stamped with the release version.
 */
export function stampTailManifestVersion(
  stagedManifest: string,
  expectedName: string,
  version: string,
  triplet: PackAppTriplet,
): void {
  const consumerManifest = JSON.parse(readFileSync(stagedManifest, 'utf8')) as {
    name?: string | undefined
  }
  if (consumerManifest.name !== expectedName) {
    throw new MultiPackageStageError(
      `Consumer manifest at ${stagedManifest} declares name ${consumerManifest.name}; expected ${expectedName}.`,
      'name-conformance',
      triplet,
    )
  }
  const stampedManifest = JSON.stringify(
    { ...consumerManifest, version },
    undefined,
    2,
  )
  try {
    writeThroughMirrorLock(stagedManifest, `${stampedManifest}\n`)
  } catch (e) {
    throw new MultiPackageStageError(
      `Failed to write stamped manifest at ${stagedManifest}: ${errorMessage(e)}`,
      'manifest-write',
      triplet,
    )
  }
}

/**
 * Move the verified binary into the consumer's tail directory. An extracted
 * layout mirrors the published tail, so the binary's relative path inside the
 * extraction matches `binaryRelative`; a raw asset IS the binary.
 */
export function placeTailBinary(
  asset: TripletAsset,
  extractDir: string,
  binaryRelative: string,
  stagedBinary: string,
  triplet: PackAppTriplet,
): void {
  const { archiveName } = asset
  if (!archiveName) {
    writeThroughMirrorLock(stagedBinary, readFileSync(asset.assetPath))
    chmodSync(stagedBinary, 0o755)
    return
  }
  const extractedBinary = path.join(extractDir, binaryRelative)
  if (!existsSync(extractedBinary)) {
    throw new MultiPackageStageError(
      `Extracted archive ${archiveName} has no binary at ${binaryRelative} (relative to archive root).`,
      'archive-extract',
      triplet,
    )
  }
  writeThroughMirrorLock(stagedBinary, readFileSync(extractedBinary))
}

/**
 * Stage every tail in a cross-org publish request. Returns the structured
 * staging result on success; throws `MultiPackageStageError` on any failure
 * (the first one encountered — fail-fast).
 *
 * The consumer's wrapping script is responsible for invoking the actual `npm
 * publish` per `tails[i]` after this returns.
 */
export async function stageMultiPackagePublish(
  config: MultiPackagePublishConfig,
): Promise<MultiPackagePublishResult> {
  const command = config.runCommand ?? runCommand
  // Stage 1 — allowlist match.
  const entry = findAllowlistEntry(
    config.allowlist,
    config.sourceRepo,
    config.releaseTag,
  )
  if (!entry) {
    throw new MultiPackageStageError(
      `No allowlist row matches ${config.sourceRepo} tag ${config.releaseTag}. Add a SourceAllowlistEntry or correct the inputs.`,
      'allowlist-miss',
    )
  }
  logger.log(
    `Matched allowlist row: ${entry.familyId} → ${entry.targetScope}/${entry.namePrefix}*`,
  )

  // Stage 2 — parse the version segment off the release tag. Used to
  // stamp every tail's package.json + to validate triplet conformance
  // when archive names are version-suffixed.
  const version = extractVersionFromTag(
    config.releaseTag,
    entry.tagPattern,
    entry.versionScheme,
  )
  if (!version) {
    throw new MultiPackageStageError(
      `Could not extract a semver-shaped version from tag ${config.releaseTag} (pattern ${entry.tagPattern}).`,
      'tag-version-parse',
    )
  }
  logger.log(`Version segment: ${version}`)

  // Stage 3 — reset staging dir.
  await safeDelete(config.stagingDir)
  await safeMkdir(config.stagingDir, { recursive: true })

  // Stage 4 — download release assets.
  await downloadReleaseAssets(config, command)

  // Stage 5 — read the checksums manifest.
  const checksums = readReleaseChecksums(config, entry)

  // Stage 6 — verify the checksums manifest itself is attested.
  logger.log(`Verifying ${checksums.checksumsAsset} attestation`)
  await verifyAttestation(
    checksums.sumsPath,
    config.sourceRepo,
    entry.attestationSubject,
    command,
  )

  // Stage 7 — for each requested triplet, find + verify + extract + stage.
  const tripletsToStage = config.tripletsFilter ?? entry.triplets
  const tripletSet = new Set<PackAppTriplet>(entry.triplets)
  const outcomes: TailStageOutcome[] = []
  for (let i = 0, { length } = tripletsToStage; i < length; i += 1) {
    const triplet = tripletsToStage[i]!
    if (!tripletSet.has(triplet)) {
      throw new MultiPackageStageError(
        `Requested triplet ${triplet} is not in the allowlist row's triplets set.`,
        'triplet-conformance',
        triplet,
      )
    }

    const asset = resolveTripletAsset(config, entry, triplet)
    const actualSha = verifiedTripletAssetSha(asset, checksums, triplet)

    // Verify per-asset attestation.
    // eslint-disable-next-line no-await-in-loop
    await verifyAttestation(
      asset.assetPath,
      config.sourceRepo,
      entry.attestationSubject,
      command,
    )

    const expectedName = buildTailPackageName(entry, triplet)
    // eslint-disable-next-line no-await-in-loop
    const extractDir = await extractTailArchive(
      config,
      command,
      asset,
      expectedName,
      triplet,
    )

    // Stage into consumer's per-tail dir, unless dry-run.
    const tailDir = config.tailDirFor(triplet)
    if (!existsSync(tailDir)) {
      throw new MultiPackageStageError(
        `Consumer tail directory missing: ${tailDir}. Pre-create the package.json manifest before staging.`,
        'tail-dir-missing',
        triplet,
      )
    }

    const binaryRelative = config.binaryPathInTail(triplet)
    const stagedBinary = path.join(tailDir, binaryRelative)
    const stagedManifest = path.join(tailDir, 'package.json')

    if (!config.dryRun) {
      stampTailManifestVersion(stagedManifest, expectedName, version, triplet)
      // eslint-disable-next-line no-await-in-loop
      await safeMkdir(path.dirname(stagedBinary), { recursive: true })
      placeTailBinary(asset, extractDir, binaryRelative, stagedBinary, triplet)
    }

    outcomes.push({
      triplet,
      tailName: expectedName,
      version,
      tailDir,
      stagedBinary,
      stagedManifest,
      sha256: actualSha,
    })

    logger.success(
      `Staged ${expectedName}@${version}${config.dryRun ? ' [dry-run]' : ''}`,
    )
  }

  return {
    entry,
    releaseTag: config.releaseTag,
    version,
    tails: outcomes,
  }
}
