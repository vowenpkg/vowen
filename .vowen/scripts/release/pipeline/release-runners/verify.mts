/**
 * @file The pre-approve verify runner + its registry-truth reconcile. The
 *   verify stage finds this package's staged entry and checks local pack sha1
 *   vs npm's staged shasum, with the extracted-contents fallback; on a pass it
 *   carries the release-asset checksums for the state stash. The registry-truth
 *   path verifies an ALREADY-LIVE version from PUBLIC reads when no npm auth is
 *   available — divergent bytes refuse, never a rubber stamp.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { errorMessage } from '../../../setup/lib/error-message.mts'

import { formatHumanGate, npmAuthGate } from '../../../cli/human-gate.mts'
import { hashTarball } from '../../../lib/verify-release-hashes.mts'
import { describeNpmIdentity } from '../../../registry/npm/auth-identity.mts'
import { StageListAuthError } from '../../../registry/npm/shared.mts'
import { verifyStagedPlatformEntry } from '../../../registry/npm/staged-workspace.mts'
import { hasMachineBuiltPayload } from '../../../registry/npm/workspace-plan.mts'
import { resolveNpmWorkspaceLayout } from '../../../registry/npm/workspace.mts'
import { readPkg, resolveDeps } from '../deps.mts'

import type { StageListEntry } from '../../../registry/npm/shared.mts'
import type { WorkspacePackage } from '../../../registry/npm/workspace.mts'
import type { RegistryDistInfo, RunnerDeps, StageOutcome } from '../deps.mts'
import type { ReleaseChecksums } from '../state.mts'

// ── stage 9: pre-approve verify ────────────────────────────────────────────

/**
 * Verify stage: the pre-approve integrity gate. Finds this package's staged
 * entry (`pnpm stage list --json`) and runs verifyStagedEntry — local pack
 * sha1 vs npm's staged shasum, with the extracted-contents fallback. A
 * mismatch fails loud; approve is unreachable until this passes. On a pass,
 * the outcome carries the release-asset checksums (sha1 + sha512 of the
 * verified local pack) for the state stash — the release stage creates the
 * immutable GH release WITH those assets in one shot, never uploading after
 * creation.
 */
export async function runVerifyStage(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
  targetVersion: string
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  if (cfg.dryRun) {
    return {
      detail: '[dry-run] nothing staged under dry-run; verify has no subject',
      status: 'deferred',
    }
  }
  const pkg = readPkg(cfg.cwd)
  let staged: StageListEntry[]
  try {
    staged = await deps.listStaged()
  } catch (e) {
    if (!(e instanceof StageListAuthError)) {
      throw e
    }
    // No npm auth: the staged listing has NO evidence either way — an
    // unauthenticated `pnpm stage list` parses as EMPTY. Recording that as
    // verify=failed "0 staged entries" is the 6.2.1 false negative. One
    // authenticated-source fallback exists: when the version is ALREADY LIVE
    // on the registry, PUBLIC reads (packument digests + published tarball)
    // verify the bytes without local auth. Otherwise the honest outcome is
    // `blocked`, stops the run, never satisfies a resume — a staged-but-
    // unpublished entry's digest is only visible authenticated.
    const truth = await verifyAgainstRegistry({
      cwd: cfg.cwd,
      deps: cfg.deps,
      targetVersion: cfg.targetVersion,
    })
    if (truth.status === 'match') {
      return {
        detail: `${truth.detail} — verified from PUBLIC registry reads (no npm auth needed)`,
        releaseChecksums: truth.releaseChecksums,
        status: 'passed',
      }
    }
    if (truth.status === 'mismatch') {
      // The version IS observable without auth and the bytes diverge (or
      // can't be compared) — that is a real verify failure, not missing
      // evidence.
      return {
        detail:
          `registry-truth verify FAILED for ${pkg.name}@${cfg.targetVersion}.\n` +
          `  Where: ${truth.detail}\n` +
          `  Fix: never release divergent bytes — reconcile the tree with the published content, then re-run.`,
        status: 'failed',
      }
    }
    return {
      detail:
        `staged-entry listing is UNAUTHENTICATED — verify has no evidence either way.\n` +
        `  Where: ${errorMessage(e)}\n` +
        `  Not recording a verify verdict: a missing local token is not an integrity failure ` +
        `(and ${pkg.name}@${cfg.targetVersion} is not live on the registry, so no public fallback exists).\n` +
        formatHumanGate(
          npmAuthGate(
            cfg.cwd,
            're-run the pipeline — receipts resume at verify.',
          ),
        ).join('\n'),
      status: 'blocked',
    }
  }
  const entry = staged.find(
    e => e.name === pkg.name && e.version === cfg.targetVersion,
  )
  if (!entry) {
    // An empty stage list has TWO causes, and only one is a failure. The
    // version may already be PUBLIC — a promote that happened out of band (the
    // npm UI, or a workflow that approved on its own) drains the stage, so the
    // absent entry means "already done", not "never staged". Ask the registry
    // before failing.
    //
    const dist = await deps.fetchRegistryDist(pkg.name)
    if (dist[cfg.targetVersion]) {
      return {
        detail:
          `registry truth: ${pkg.name}@${cfg.targetVersion} is already public — ` +
          'the promote happened out of band, so the stage list is empty by ' +
          'design. Receipt minted from the registry read; continuing to the ' +
          'pre-reserved tag + GitHub release.',
        status: 'passed',
      }
    }
    // Genuinely unstaged. Staged entries are maintainer-visible: a wrong-account
    // login reads an empty list even when the stage succeeded, so the failure
    // names WHO was looking, the wrong-user trap that cost a real debugging
    // session. Injected, like every other effect here — tests stub it.
    const identity = await deps.identityFor(pkg.name)
    return {
      detail:
        `no staged entry for ${pkg.name}@${cfg.targetVersion}.\n` +
        `  Where: pnpm stage list --json (${staged.length} entr${staged.length === 1 ? 'y' : 'ies'} total)\n` +
        describeNpmIdentity(identity, pkg.name)
          .map(line => `  ${line}`)
          .join('\n') +
        `\n  Fix: run the stage-publish stage first, and check npm auth (pnpm stage list).`,
      status: 'failed',
    }
  }
  const ok = await deps.verifyEntry(entry)
  if (!ok) {
    return {
      detail:
        `pre-approve verify FAILED for ${pkg.name}@${cfg.targetVersion} (see the gate's log above).\n` +
        `  Fix: reject the staged upload (node .vowen/scripts/npm/auth/run.mts stage reject ${entry.stageId}) and reserve a higher version; never approve divergent bytes.`,
      status: 'failed',
    }
  }
  // Compute the release-asset checksums NOW, over the verified local pack —
  // the release stage attaches these exact bytes to the immutable release.
  const tarballName = `${pkg.name.replace(/^@/, '').replace('/', '-')}-${cfg.targetVersion}.tgz`
  let tarballPath: string | undefined = path.join(cfg.cwd, tarballName)
  if (!existsSync(tarballPath)) {
    // The verify gate's internal pack usually leaves the tarball in cwd; a
    // custom verify implementation may not — pack once more.
    tarballPath = await deps.packTarball(pkg.name, cfg.targetVersion)
  }
  if (!tarballPath || !existsSync(tarballPath)) {
    return {
      detail:
        `verified ${pkg.name}@${cfg.targetVersion}, but no tarball to checksum for the release assets.\n` +
        `  Where: expected ${tarballName} in ${cfg.cwd} (or a successful re-pack).\n` +
        `  Fix: fix the pack, re-run — the release stage refuses without stashed checksums-backed assets.`,
      status: 'failed',
    }
  }
  const digest = hashTarball(tarballPath)
  return {
    detail: `staged shasum verified for ${pkg.name}@${cfg.targetVersion} (stageId ${entry.stageId}); release checksums stashed (sha1 ${digest.shasum})`,
    releaseChecksums: {
      sha1: digest.shasum,
      sha512: digest.integrity.replace(/^sha512-/, ''),
      tarballName,
      version: cfg.targetVersion,
    },
    // Retain the stage id with the exact staged-byte verification receipt.
    stageId: entry.stageId,
    status: 'passed',
  }
}

// ── registry truth, already-published reconcile ───────────────────────────

/**
 * What a registry-truth verification concluded. `match` carries the
 * release-asset checksums computed over the verified local re-pack, so the
 * caller can mint a verify receipt exactly the way runVerifyStage does.
 */
export type RegistryTruth =
  | { detail: string; releaseChecksums: ReleaseChecksums; status: 'match' }
  | { detail: string; status: 'mismatch' }
  | { detail: string; status: 'not-live' }

/**
 * The workspace member behind this package when its payload is MACHINE-BUILT
 * (.wasm/.node) or platform-specific — the subject whose published bytes have
 * no local byte-twin, because the CI build produced them. Undefined for every
 * other shape, which verifies by local re-pack.
 */
function machineBuiltMemberFor(
  cwd: string,
  pkgName: string,
): WorkspacePackage | undefined {
  const layout = resolveNpmWorkspaceLayout(cwd)
  const member =
    layout.kind === 'multi'
      ? layout.packages.find(p => p.name === pkgName)
      : undefined
  if (!member) {
    return undefined
  }
  return member.platform || hasMachineBuiltPayload(member.manifest)
    ? member
    : undefined
}

/**
 * Verify a machine-built subject on the PUBLISHED tarball itself: download it
 * and run the structural payload gate staged platform entries use. The release
 * checksums hash the downloaded registry bytes — the content the tag marks.
 */
async function verifyPublishedPayloadStructure(config: {
  downloadRegistryTarball: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  member: WorkspacePackage
  pkgName: string
  targetVersion: string
}): Promise<RegistryTruth> {
  const cfg = { __proto__: null, ...config } as typeof config
  const published = await cfg.downloadRegistryTarball(
    cfg.pkgName,
    cfg.targetVersion,
  )
  if (!published) {
    return {
      detail: `the published tarball for ${cfg.pkgName}@${cfg.targetVersion} could not be downloaded for the structural verify`,
      status: 'mismatch',
    }
  }
  const structuralOk = await verifyStagedPlatformEntry(
    {
      name: cfg.pkgName,
      stageId: 'published-registry-tarball',
      version: cfg.targetVersion,
    },
    cfg.member,
    { downloadStagedTarball: () => Promise.resolve(published) },
  )
  if (!structuralOk) {
    return {
      detail: `the published tarball for ${cfg.pkgName}@${cfg.targetVersion} failed the structural payload verify (see the gate's log above)`,
      status: 'mismatch',
    }
  }
  const publishedDigest = hashTarball(published)
  return {
    detail:
      `registry truth for ${cfg.pkgName}@${cfg.targetVersion}: machine-built ` +
      `payload verified structurally on the published tarball (sha1 ${publishedDigest.shasum})`,
    releaseChecksums: {
      sha1: publishedDigest.shasum,
      sha512: publishedDigest.integrity.replace(/^sha512-/, ''),
      tarballName: path.basename(published),
      version: cfg.targetVersion,
    },
    status: 'match',
  }
}

/**
 * Compare a local re-pack against the published bytes: the packument `dist`
 * digest first, and on a mismatch the EXTRACTED CONTENTS of the downloaded
 * tarball, because the gzip envelope legitimately differs across platforms.
 * Divergent contents refuse — never a rubber stamp.
 */
async function compareRepackToRegistry(config: {
  compareTarballContents: (
    tarA: string,
    tarB: string,
  ) => Promise<{ equal: boolean; detail: string }>
  downloadRegistryTarball: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  live: RegistryDistInfo
  packTarball: (name: string, version: string) => Promise<string | undefined>
  pkgName: string
  targetVersion: string
}): Promise<RegistryTruth> {
  const cfg = { __proto__: null, ...config } as typeof config
  const { live } = cfg
  const tarballPath = await cfg.packTarball(cfg.pkgName, cfg.targetVersion)
  if (!tarballPath || !existsSync(tarballPath)) {
    return {
      detail: `could not re-pack ${cfg.pkgName}@${cfg.targetVersion} locally for the registry compare`,
      status: 'mismatch',
    }
  }
  const digest = hashTarball(tarballPath)
  const digestMatch =
    (live.shasum !== undefined && digest.shasum === live.shasum) ||
    (live.integrity !== undefined && digest.integrity === live.integrity)
  let evidence: string
  if (digestMatch) {
    evidence = `local re-pack sha1 ${digest.shasum} matches the packument dist digest`
  } else {
    // Envelope-sensitive digests differ across platforms; compare what
    // actually ships — the extracted files — against the published tarball.
    const published = await cfg.downloadRegistryTarball(
      cfg.pkgName,
      cfg.targetVersion,
    )
    if (!published) {
      return {
        detail:
          `digest mismatch (local sha1 ${digest.shasum} vs registry ${live.shasum ?? live.integrity}) ` +
          `AND the published tarball could not be downloaded for a content compare`,
        status: 'mismatch',
      }
    }
    const contents = await cfg.compareTarballContents(published, tarballPath)
    if (!contents.equal) {
      return {
        detail:
          `published contents DIVERGE from the local re-pack: ${contents.detail} ` +
          `(local sha1 ${digest.shasum}, registry ${live.shasum ?? live.integrity})`,
        status: 'mismatch',
      }
    }
    evidence = `contents byte-identical to the published tarball (${contents.detail}); only the gzip envelope differs`
  }
  return {
    detail: `registry truth for ${cfg.pkgName}@${cfg.targetVersion}: ${evidence}`,
    releaseChecksums: {
      sha1: digest.shasum,
      sha512: digest.integrity.replace(/^sha512-/, ''),
      tarballName: path.basename(tarballPath),
      version: cfg.targetVersion,
    },
    status: 'match',
  }
}

/**
 * Verify a version that is ALREADY LIVE on the registry from PUBLIC reads —
 * no npm auth. Re-packs at the bump commit (package.json must read the
 * target version) and compares against the packument `dist` digests. The
 * gzip envelope is platform-sensitive — a CI-published tarball and a local
 * re-pack legitimately wrap identical contents differently — so a digest
 * mismatch falls back to downloading the published tarball and comparing
 * EXTRACTED CONTENTS, the same honest axis verifyStagedEntry uses. This is
 * the sanctioned reconcile evidence for a pipeline whose verify/approve
 * receipts went missing after the version already shipped (the 6.2.1
 * strand): registry truth, never a rubber stamp — divergent bytes refuse.
 */
export async function verifyAgainstRegistry(config: {
  cwd: string
  deps?: RunnerDeps | undefined
  targetVersion: string
}): Promise<RegistryTruth> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const pkg = readPkg(cfg.cwd)
  const dist = await deps.fetchRegistryDist(pkg.name)
  const live = dist[cfg.targetVersion]
  if (!live) {
    return {
      detail: `${pkg.name}@${cfg.targetVersion} is not on the registry (public packument read)`,
      status: 'not-live',
    }
  }
  if (pkg.version !== cfg.targetVersion) {
    return {
      detail:
        `package.json reads ${pkg.version}, not ${cfg.targetVersion} — the re-pack must run ` +
        `at the bump commit so the compared bytes are the published content`,
      status: 'mismatch',
    }
  }
  if (!live.shasum && !live.integrity) {
    return {
      detail: `the packument for ${pkg.name}@${cfg.targetVersion} exposes no dist.shasum/integrity to compare against`,
      status: 'mismatch',
    }
  }
  // A machine-built payload (.wasm/.node) has no local byte-twin — the
  // published artifact came from the CI build, so a local re-pack ALWAYS
  // diverges on those bytes. The honest axis is STRUCTURAL, on the published
  // tarball itself, the same gate staged platform entries use. Routed for
  // workspace members; a plain single-package repo has no generated
  // machine-built subject today.
  const member = machineBuiltMemberFor(cfg.cwd, pkg.name)
  if (member) {
    return await verifyPublishedPayloadStructure({
      downloadRegistryTarball: deps.downloadRegistryTarball,
      member,
      pkgName: pkg.name,
      targetVersion: cfg.targetVersion,
    })
  }
  return await compareRepackToRegistry({
    compareTarballContents: deps.compareTarballContents,
    downloadRegistryTarball: deps.downloadRegistryTarball,
    live,
    packTarball: deps.packTarball,
    pkgName: pkg.name,
    targetVersion: cfg.targetVersion,
  })
}
