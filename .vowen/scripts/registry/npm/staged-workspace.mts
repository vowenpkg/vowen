/**
 * @file Staged and direct publish over a MULTI-PACKAGE workspace layout
 *   decmpfs, stuie: gate the whole set first — version lockstep, every
 *   declared platform package present on disk, no hollow platform package, an
 *   orderable dependency graph — then publish each member
 *   in dependency order (platform packages before the loader that
 *   optional-depends on them; `pnpm -r publish`'s topological semantics,
 *   computed via computePublishOrder so the per-package gates run in the same
 *   order the registry receives the uploads). Every member also stands behind
 *   the pack preflight (pack-preflight.mts) — its packed tarball must carry
 *   every declared payload file before the publish command runs.
 *   Already-published members are skipped LOUD (the partial-publish recovery
 *   path); the first failed upload aborts the rest so a dependent never
 *   publishes ahead of its missing dependency. Single-package repos never reach
 *   this module — staged.mts delegates here only for `kind: 'multi'` layouts.
 */

import { joinAnd } from '../../arrays/join.mts'
import { safeDelete } from '../../fs/safe.mts'
import crypto from 'node:crypto'
import { existsSync, promises as fs, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { hashTarball } from '../../lib/verify-release-hashes.mts'
import { releaseBehindLiveGate } from '../release.mts'
import { logger, runCapture } from '../shared.mts'
import { withPinnedReadme } from '../pin-readme.mts'
import { withPrunedPackManifest } from './pack-manifest.mts'
import { resolvePnpmCommand } from '../../process/pnpm-command.mts'
import { uploadNpmPackage } from './publish-command.mts'
import { verifyPackedPayload } from './pack-preflight.mts'
import { checkPackageBinEol } from './pack-bin-attributes.mts'
import { diagnosePublishFailure } from './publish-failure.mts'
import { isAlreadyPublished } from './registry.mts'
import {
  isStagingExpected,
  logNpmApproveHandoff,
  matchNpmStageUploadEvidence,
} from './shared.mts'
import type { NpmStageEvidenceRecorder } from './shared.mts'
import {
  checkVersionLockstep,
  computePublishOrder,
  findAbsentPlatformPackages,
  findHollowPackages,
  requiredPayloadFiles,
} from './workspace-plan.mts'
import { tarExecutable } from '../../archives/tar-executable.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'

import type { NpmUploadResult } from './publish-command.mts'
import type { StageListEntry } from './shared.mts'
import type { NpmWorkspaceLayout, WorkspacePackage } from './workspace.mts'

// The upload result a member's pack-preflight failure leaves behind: the
// command never ran, so there is nothing to report and no credential to
// question. See staged.mts's DID_NOT_UPLOAD for the same reasoning.
const MEMBER_DID_NOT_UPLOAD: NpmUploadResult = {
  code: 0,
  output: '',
  postureOk: true,
  ran: false,
}

function pinTargetForPackage(
  layout: NpmWorkspaceLayout,
  pkg: WorkspacePackage,
): {
  readmePath: string
  repository: string | { url?: string | undefined } | undefined
  rootPath: string
  version: string
} {
  return {
    readmePath: 'README.md',
    // The member manifest's repository wins; the layout's (root/main) is the
    // fallback so a generated platform manifest that omits it still pins.
    repository: pkg.manifest.repository ?? layout.repository,
    rootPath: pkg.dir,
    version: layout.versionSource.version,
  }
}

/**
 * Pack the workspace member that publishes `name` from its own directory
 * pnpm packs the cwd package and writes the tarball there, with the same
 * README-pin + manifest-prune brackets as the publish itself so the
 * approve-time verify pack sees identical bytes. Fails loud (returning
 * undefined) when no member publishes `name` — the stage list is
 * account-scoped, so a foreign repo's entry must never pack here.
 */
export async function packWorkspaceMemberTarball(
  layout: NpmWorkspaceLayout,
  name: string,
  version: string,
  options?: { env?: NodeJS.ProcessEnv | undefined } | undefined,
): Promise<string | undefined> {
  const opts = { __proto__: null, ...options }
  const member = layout.packages.find(pkg => pkg.name === name)
  if (!member) {
    logger.fail(
      `Refusing to pack ${name}@${version} from ${layout.rootPath}: this ` +
        `workspace publishes ${joinAnd(layout.packages.map(pkg => pkg.name))}. ` +
        `A cross-repo pack would pin the README against the wrong ` +
        `repository/version. Run the publish flow from ${name}'s own repo.`,
    )
    return undefined
  }
  const problems = await checkPackageBinEol(member.dir, member.manifest)
  if (problems.length > 0) {
    const shown = problems.map(value => JSON.stringify(value)).join(', ')
    logger.fail(
      `Cannot pack ${name}@${version}: package bin entries must resolve ` +
        `to eol=lf in .gitattributes (${shown}).`,
    )
    return undefined
  }
  const packed = await withPinnedReadme(
    pinTargetForPackage(layout, member),
    () =>
      withPrunedPackManifest(member.dir, () => {
        const command = resolvePnpmCommand([
          'pack',
          '--config.ignore-scripts=true',
        ])
        return runCapture(command.command, command.args, member.dir, {
          env: opts.env,
        })
      }),
  )
  const tarballPath = path.join(
    member.dir,
    `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`,
  )
  return packed.code === 0 && existsSync(tarballPath) ? tarballPath : undefined
}

/**
 * Run the pre-publish gates every multi-package publish stands behind, in
 * fail-loud order: version lockstep across every member, every declared
 * platform package present on disk, no hollow platform package, an orderable
 * dependency graph. Returns the publish order, or undefined after failing loud
 * (process.exitCode set). Exported for tests.
 */
export function gateWorkspaceForPublish(
  layout: NpmWorkspaceLayout,
): WorkspacePackage[] | undefined {
  const drift = checkVersionLockstep(layout)
  if (drift.length > 0) {
    logger.fail(
      `Version lockstep is broken across the workspace's publishable ` +
        `packages.\n  Where: ${layout.rootPath}\n  Saw vs wanted:\n` +
        drift.map(line => `    ${line}`).join('\n') +
        `\n  Fix: run the bump (.vowen/scripts/release/bump/run.mts) so every manifest ` +
        `and sibling pin moves to ${layout.versionSource.version} in ` +
        `lockstep; never hand-edit one member.`,
    )
    process.exitCode = 1
    return undefined
  }
  const absent = findAbsentPlatformPackages(layout.packages)
  if (absent.length > 0) {
    const detail = absent
      .map(
        report =>
          `    ${report.owner.relDir} (${report.owner.name}) declares ` +
          `${joinAnd(report.missing)}`,
      )
      .join('\n')
    logger.fail(
      `Refusing to publish a loader whose declared platform package(s) are absent ` +
        `from the workspace: their optionalDependencies would 404 on consumer installs.\n` +
        `  Where:\n${detail}\n` +
        `  Fix: run the platform matrix build so make-npm-dirs.mts stages each payload ` +
        `into napi/decmpfs/npm/<platformId>/, or publish the declared names first.`,
    )
    process.exitCode = 1
    return undefined
  }
  const hollow = findHollowPackages(layout.packages)
  if (hollow.length > 0) {
    const detail = hollow
      .map(
        report =>
          `    ${report.pkg.relDir} (${report.pkg.name}): missing ` +
          joinAnd(report.missing),
      )
      .join('\n')
    logger.fail(
      `Refusing to publish hollow platform package(s): declared payload files are ` +
        `absent on disk.\n` +
        `  Where:\n${detail}\n` +
        `  Fix: stage the CI-built binaries into the platform dirs, then re-run.`,
    )
    process.exitCode = 1
    return undefined
  }
  const { cycle, order } = computePublishOrder(layout.packages)
  if (cycle) {
    logger.fail(
      `The workspace dependency graph cannot be publish-ordered.\n` +
        `  Where: ${layout.rootPath}\n` +
        `  Saw vs wanted: a dependency cycle among ${joinAnd(cycle)}; ` +
        `wanted an acyclic graph (platform packages → loader → consumers).\n` +
        `  Fix: break the cycle (a workspace member must not depend on its ` +
        `own dependent), then re-run.`,
    )
    process.exitCode = 1
    return undefined
  }
  return order
}

/**
 * Approve-time verify for a GENERATED PLATFORM package. Its prebuilt payload
 * comes from the CI build matrix, so a local re-pack can never byte-match the
 * staged tarball (the local checkout has no — or a differently-built — .node
 * binary); the byte-compare gate (verifyStagedEntry) is the wrong axis here.
 * The honest axis is STRUCTURAL, on the staged bytes themselves: download the
 * staged tarball, and require (1) its manifest names exactly
 * `entry.name@entry.version` and (2) every declared payload file (literal
 * `files` entries + `main`) present AND non-empty inside it — a hollow
 * platform tarball never reaches the approve prompt. Fails LOUD and returns
 * false on any missing evidence. `downloadStagedTarball` is injected by the
 * caller, approve passes the stage-download helper — also what a test swaps.
 */
export async function verifyStagedPlatformEntry(
  entry: StageListEntry,
  pkg: WorkspacePackage,
  options?:
    | {
        downloadStagedTarball?:
          | ((stageId: string) => Promise<string | undefined>)
          | undefined
      }
    | undefined,
): Promise<boolean> {
  const { downloadStagedTarball } = { __proto__: null, ...options } as {
    downloadStagedTarball?:
      | ((stageId: string) => Promise<string | undefined>)
      | undefined
  }
  const { name, stageId, version } = entry
  if (!name || !version || !stageId || !downloadStagedTarball) {
    logger.fail(
      `Pre-approve verify: staged platform entry is missing ` +
        `name/version/stageId (or no downloader was supplied).\n` +
        `  Where: ${JSON.stringify(entry)}\n` +
        `  Fix: inspect the stage metadata; do not approve an entry the registry ` +
        `can't identify.`,
    )
    return false
  }
  const tarballPath = await downloadStagedTarball(stageId)
  if (!tarballPath) {
    logger.fail(
      `Pre-approve verify FAILED for ${name}@${version}.\n` +
        `  Where: the staged tarball could not be downloaded (stageId ` +
        `${stageId}) — a platform package verifies on the STAGED bytes (its ` +
        `CI-built payload has no local twin to byte-compare).\n` +
        `  Fix: check npm auth (pnpm stage download ${stageId}), then retry verification. ` +
        `Do not approve unverified bytes.`,
    )
    return false
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-platform-'))
  try {
    const untar = await runCapture(
      tarExecutable(),
      ['-xzf', tarballPath, '-C', tmpDir],
      tmpDir,
    )
    if (untar.code !== 0) {
      logger.fail(
        `Pre-approve verify FAILED for ${name}@${version}: extracting the ` +
          `staged tarball failed (tar exited ${untar.code}).`,
      )
      return false
    }
    // npm tarballs root their contents at `package/`.
    const packageDir = path.join(tmpDir, 'package')
    let staged: { name?: unknown | undefined; version?: unknown | undefined }
    try {
      staged = JSON.parse(
        readFileSync(path.join(packageDir, 'package.json'), 'utf8'),
      ) as typeof staged
    } catch {
      logger.fail(
        `Pre-approve verify FAILED for ${name}@${version}: the staged ` +
          `tarball carries no readable package.json.`,
      )
      return false
    }
    if (staged.name !== name || staged.version !== version) {
      logger.fail(
        `Pre-approve verify FAILED for ${name}@${version}.\n` +
          `  Saw vs wanted: the staged tarball's manifest reads ` +
          `${String(staged.name)}@${String(staged.version)}; wanted ` +
          `${name}@${version}.\n` +
          `  Fix: reject the staged publish (node .vowen/scripts/npm/auth/run.mts stage reject ${stageId}) ` +
          `and reserve a higher version; this version remains burned.`,
      )
      return false
    }
    const hollow: string[] = []
    const payload = requiredPayloadFiles(pkg.manifest)
    for (let i = 0, { length } = payload; i < length; i += 1) {
      const rel = payload[i]!
      const filePath = path.join(packageDir, rel)
      let size = -1
      try {
        // The SIZE is the point: a zero-byte payload is as hollow as a missing
        // one.
        // oxlint-disable-next-line vowen/prefer-exists-sync -- the SIZE
        size = statSync(filePath).size
      } catch {
        // Missing file — recorded below.
      }
      if (size <= 0) {
        hollow.push(rel)
      }
    }
    if (hollow.length > 0) {
      logger.fail(
        `Pre-approve verify FAILED for ${name}@${version}: the staged tarball is hollow.\n` +
          `  Saw vs wanted: missing/empty payload file(s) ${joinAnd(hollow)}.\n` +
          `  Fix: reject the staged publish (node .vowen/scripts/npm/auth/run.mts stage reject ${stageId}) ` +
          `and reserve a higher version with complete build artifacts.`,
      )
      return false
    }
    logger.success(
      `Verified ${name}@${version}: staged platform tarball carries its ` +
        `declared payload (structural verify on the staged bytes).`,
    )
    return true
  } finally {
    await safeDelete(tmpDir)
  }
}

/**
 * Pack this workspace's release assets: one tarball per publishable member
 * (packed from its own dir with the shared pin/prune brackets) plus a
 * checksums.txt (sha1 + sha512 per tarball) for the GitHub release. Members
 * whose pack fails are reported loud and skipped — the release still lands
 * with the assets that packed, matching the single-subject fail-open asset
 * behavior.
 */
export async function packWorkspaceReleaseAssets(
  layout: NpmWorkspaceLayout,
): Promise<string[]> {
  const version = layout.versionSource.version
  const assets: string[] = []
  const checksumLines: string[] = []
  for (const pkg of layout.packages) {
    // Each rewrites its member's manifest in place.
    // eslint-disable-next-line no-await-in-loop -- serial packs
    const tarballPath = await packWorkspaceMemberTarball(
      layout,
      pkg.name,
      version,
    )
    if (!tarballPath) {
      logger.warn(
        `pnpm pack failed for ${pkg.name}@${version}; releasing without its ` +
          `tarball asset.`,
      )
      continue
    }
    const bytes = readFileSync(tarballPath)
    const tarballName = path.basename(tarballPath)
    checksumLines.push(
      `sha1: ${crypto.createHash('sha1').update(bytes).digest('hex')}  ${tarballName}`,
      `sha512-base64: ${crypto.createHash('sha512').update(bytes).digest('base64')}  ${tarballName}`,
    )
    assets.push(tarballPath)
  }
  if (assets.length > 0) {
    const checksumsPath = path.join(layout.rootPath, 'checksums.txt')
    writeThroughMirrorLock(checksumsPath, `${checksumLines.join('\n')}\n`)
    assets.push(checksumsPath)
  }
  return assets
}

/**
 * What one member's turn in the wave concluded. `aborted` stops the remainder:
 * dependency order guarantees nothing publishes ahead of a failed dependency,
 * and a member that uploaded under a masked credential would hand the same
 * wrong identity to every member after it.
 */
type WorkspaceMemberOutcome =
  | { exitCode: number; status: 'aborted' }
  | { exitCode?: undefined; status: 'published' | 'skipped' }

/**
 * Publish (or stage) ONE workspace member, inside the same README-pin +
 * manifest-prune brackets the single-subject modes use, so the approve-time
 * verify pack sees identical bytes. The pack preflight runs inside them and
 * before the command, so a member whose tarball is missing declared payload
 * never stages or publishes.
 */
async function publishWorkspaceMember(config: {
  dryRun: boolean
  layout: NpmWorkspaceLayout
  mode: 'direct' | 'staged'
  pkg: WorkspacePackage
  tag: string
  tarballs?: ReadonlyMap<string, string> | undefined
  onStageUploaded?: NpmStageEvidenceRecorder | undefined
  version: string
}): Promise<WorkspaceMemberOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const { layout, mode, pkg, version } = cfg
  if (await isAlreadyPublished(pkg.name, version)) {
    logger.log(
      `Skipping ${pkg.name}@${version} — already on the registry ` +
        `(partial-publish recovery); publishing the remaining members.`,
    )
    return { status: 'skipped' }
  }
  // Trust-downgrade refusal, same as the single-subject direct publishing: a member
  // with staged-published history must not silently downgrade.
  if (mode === 'direct' && (await isStagingExpected(pkg.name))) {
    logger.fail(
      `${pkg.name} has prior staged-published versions (per registry ` +
        `_npmUser.approver). direct publishing would downgrade the trust signal. ` +
        `Use the npm release workflow instead. Aborting the remaining members.`,
    )
    return { exitCode: 1, status: 'aborted' }
  }
  const reservedTarball = cfg.tarballs?.get(pkg.name)
  if (cfg.tarballs && !reservedTarball) {
    throw new Error(
      `Missing reserved tarball for ${pkg.name}; rebuild the release reservation before staging.`,
    )
  }
  const tarball =
    reservedTarball ??
    (await packWorkspaceMemberTarball(layout, pkg.name, version))
  if (!tarball) {
    logger.fail(`Cannot pack ${pkg.name}@${version} before upload.`)
    return { exitCode: 1, status: 'aborted' }
  }
  let preflightOk = true
  let member: NpmUploadResult = MEMBER_DID_NOT_UPLOAD
  let code: number
  try {
    code = await withPinnedReadme(pinTargetForPackage(layout, pkg), () =>
      withPrunedPackManifest(pkg.dir, async () => {
        preflightOk = await verifyPackedPayload({
          dir: pkg.dir,
          manifest: pkg.manifest,
          name: pkg.name,
          version,
          tarball,
        })
        if (!preflightOk) {
          return 1
        }
        const digest =
          mode === 'staged' && !cfg.dryRun && cfg.onStageUploaded
            ? hashTarball(tarball)
            : undefined
        member = await uploadNpmPackage({
          cwd: pkg.dir,
          dryRun: cfg.dryRun,
          manifestPath: pkg.manifestPath,
          mode,
          tag: cfg.tag,
          tarball,
          onUploaded:
            digest && cfg.onStageUploaded
              ? async uploaded => {
                  await cfg.onStageUploaded!(
                    matchNpmStageUploadEvidence({
                      distTag: cfg.tag,
                      output: uploaded.output,
                      name: pkg.name,
                      sha1: digest.shasum,
                      sha512: digest.integrity.slice('sha512-'.length),
                      version,
                    }),
                  )
                }
              : undefined,
        })
        return member.code
      }),
    )
  } finally {
    if (!reservedTarball) {
      await safeDelete(tarball)
    }
  }
  if (!preflightOk) {
    logger.fail(
      `Pack preflight failed for ${pkg.name}@${version} ` +
        `(${path.relative(layout.rootPath, pkg.dir)}). Aborting the ` +
        `remaining members — a hollow tarball must never stage or publish.`,
    )
    return { exitCode: 1, status: 'aborted' }
  }
  if (code !== 0) {
    logger.fail(
      `pnpm ${mode === 'staged' ? 'stage publish' : 'publish'} exited ` +
        `${code} for ${pkg.name}@${version} ` +
        `(${path.relative(layout.rootPath, pkg.dir)}). Aborting the ` +
        `remaining members — a dependent must never publish ahead of a ` +
        `failed dependency.`,
    )
    for (const line of await diagnosePublishFailure({
      mode,
      name: pkg.name,
      output: member.output,
      version,
    })) {
      logger.fail(line)
    }
    return { exitCode: code, status: 'aborted' }
  }
  // A zero exit does not mean the OIDC exchange worked. Stop the wave on the
  // first member that uploaded under a masked credential — the members after
  // it would inherit the same wrong identity.
  if (!member.postureOk) {
    logger.fail(
      `Aborting the remaining members after ${pkg.name}@${version} — the ` +
        `rest of the wave would publish under the same credential.`,
    )
    return { exitCode: 1, status: 'aborted' }
  }
  return { status: 'published' }
}

/**
 * Report what the wave did, and for direct upload cut the ONE tag + immutable
 * release the whole lockstep version shares, behind the MAIN package's
 * registry liveness — the last member published, so the set is live once it
 * resolves. A wave that published nothing is a failure: the version needs a
 * bump, not a re-run.
 */
async function reportWorkspacePublishOutcome(config: {
  dryRun: boolean
  layout: NpmWorkspaceLayout
  memberCount: number
  mode: 'direct' | 'staged'
  published: number
  skipped: number
  version: string
}): Promise<void> {
  const cfg = { __proto__: null, ...config } as typeof config
  const { layout, mode, published, skipped, version } = cfg
  if (published === 0 && skipped === cfg.memberCount) {
    logger.fail(
      `Every workspace package is already published at ${version}. Bump the ` +
        `version and try again.`,
    )
    process.exitCode = 1
    return
  }
  if (cfg.dryRun) {
    logger.success(
      `Dry-run complete for ${published} package(s) at ${version}. Re-run ` +
        `without --dry-run to ${mode === 'staged' ? 'upload' : 'publish'}.`,
    )
    return
  }
  const skippedNote = skipped ? ` (${skipped} already published, skipped)` : ''
  if (mode === 'staged') {
    logger.success(
      `Staged ${published} package(s) at ${version}${skippedNote}.`,
    )
    logNpmApproveHandoff()
    return
  }
  logger.success(
    `Published ${published} package(s) at ${version} directly${skippedNote}.`,
  )
  const main = layout.main!
  const released = await releaseBehindLiveGate({
    isLive: () => isAlreadyPublished(main.name, version),
    packAssets: () => packWorkspaceReleaseAssets(layout),
    pkg: { name: main.name, version },
    registry: 'npm',
  })
  if (!released) {
    process.exitCode = 1
  }
}

/**
 * Staged and direct over a multi layout. Mirrors the single-subject
 * modes per member: already-published refusal (as a loud SKIP — the
 * partial-publish recovery path), the direct upload trust-downgrade refusal,
 * README pin + manifest prune around every pack, provenance in CI. The first
 * non-zero upload aborts the remainder — dependency order guarantees nothing
 * publishes ahead of a failed dependency.
 */
export async function runWorkspacePublish(
  mode: 'direct' | 'staged',
  tag: string,
  layout: NpmWorkspaceLayout,
  options?:
    | {
        dryRun?: boolean | undefined
        tarballs?: ReadonlyMap<string, string> | undefined
        onStageUploaded?: NpmStageEvidenceRecorder | undefined
      }
    | undefined,
): Promise<void> {
  const { dryRun = false } = { __proto__: null, ...options } as {
    dryRun?: boolean | undefined
  }
  const order = gateWorkspaceForPublish(layout)
  if (!order) {
    return
  }
  const { version } = layout.versionSource
  const verb = mode === 'staged' ? 'Staging' : 'Direct-publishing'
  logger.log(
    `${verb} ${order.length} workspace package(s) at ${version} ` +
      `(tag=${tag})${dryRun ? ' [dry-run]' : ''}: ` +
      joinAnd(order.map(pkg => pkg.name)),
  )
  let published = 0
  let skipped = 0
  for (const pkg of order) {
    // Dependency order is the point.
    // eslint-disable-next-line no-await-in-loop -- serial by design
    const outcome = await publishWorkspaceMember({
      dryRun,
      layout,
      mode,
      pkg,
      tag,
      tarballs: options?.tarballs,
      onStageUploaded: options?.onStageUploaded,
      version,
    })
    if (outcome.status === 'aborted') {
      process.exitCode = outcome.exitCode
      return
    }
    if (outcome.status === 'skipped') {
      skipped += 1
      continue
    }
    published += 1
  }
  await reportWorkspacePublishOutcome({
    dryRun,
    layout,
    memberCount: order.length,
    mode,
    published,
    skipped,
    version,
  })
}
