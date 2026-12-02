/**
 * @file THE npm upload invocation. One function builds the `pnpm stage publish`
 *   / `pnpm publish` argv, decides provenance, asserts the auth posture on both
 *   sides of the spawn, and hands back the exit code plus the captured output.
 *   Every path that uploads npm bytes calls it — the single-subject staged
 *   upload and direct upload modes, the multi-package workspace wave, and a
 *   member's own orchestrator over its many packages. It exists because the
 *   argv had drifted into four hand-maintained copies. Two of them gated
 *   `--provenance` on `GITHUB_ACTIONS` alone and would have hit npm's `E422
 *   Unsupported … repository visibility: "private"` on a private repo; none of
 *   them read the output for the failed OIDC exchange that lets a token-backed
 *   upload report success. A publish primitive that lives in four places is a
 *   publish primitive that is wrong in three of them. ORCHESTRATION IS NOT
 *   DUPLICATION. What order the packages go in, which commits get republished,
 *   how an approve batch refreshes its OTP — that is a member's own business.
 *   The invocation that puts bytes on the registry is not: it is this function,
 *   everywhere.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  logger,
  provenanceAllowed,
  runCapture,
  runInheritTee,
} from '../shared.mts'
import {
  logPublishAuthPosture,
  publishAuthPostflight,
  publishAuthPreflight,
} from './auth-posture.mts'
import { getEnvValue } from '../../env/rewire.mts'
import { foldPathForCompare } from '../../paths/normalize.mts'
import {
  beginNpmReleaseUpload,
  finishNpmReleaseUpload,
  npmReleaseSourceSha,
} from '../../release/record/npm.mts'
import { hashTarball } from '../../lib/verify-release-hashes.mts'
import { NPM_PUBLISH_REGISTRY } from '../../constants/npm-registry.mts'

/**
 * `staged` uploads to npm staging (`pnpm stage publish`) — nothing is public
 * until a human approves it. `direct` is the classic one-step `pnpm publish`.
 */
export type NpmUploadMode = 'direct' | 'staged'

export interface NpmUploadResult {
  /**
   * The command's exit code; 0 when it never ran because the posture refused.
   */
  code: number
  /**
   * Stdout + stderr, interleaved in arrival order.
   */
  output: string
  /**
   * False when the auth posture refused — either a long-lived token would have
   * masked trusted publishing (nothing was uploaded), or the command reported
   * the OIDC exchange failing (something was uploaded, under the wrong
   * identity). Either way the caller must stop and exit non-zero. A caller that
   * only checks `code` will miss the second case, which is the whole point.
   */
  postureOk: boolean
  /**
   * True when the command actually ran. False means the preflight refused
   * before the spawn, so nothing reached the registry.
   */
  ran: boolean
}

export function resolvePnpmPublishChildEnv(
  options?: { dryRun?: boolean | undefined } | undefined,
): NodeJS.ProcessEnv | undefined {
  const { dryRun = false } = options ?? {}
  if (dryRun) {
    return {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined,
      ACTIONS_ID_TOKEN_REQUEST_URL: undefined,
      GITHUB_ACTIONS: undefined,
    }
  }
  const shimDir = getEnvValue('VPG_SHIM_DIR')
  if (!shimDir) {
    return undefined
  }
  const currentPath = getEnvValue('PATH')
  if (!currentPath) {
    throw new Error(
      `pnpm publish shim bypass failed for ${shimDir}. Saw no PATH; wanted the configured PURL Guard shim entry. Fix: restore PATH before publishing.`,
    )
  }
  const normalizedShimDir = foldPathForCompare(path.resolve(shimDir))
  let removed = false
  const filteredPath = currentPath
    .split(path.delimiter)
    .filter(entry => {
      if (foldPathForCompare(path.resolve(entry)) === normalizedShimDir) {
        removed = true
        return false
      }
      return true
    })
    .join(path.delimiter)
  if (!removed || !filteredPath) {
    throw new Error(
      `pnpm publish shim bypass failed for ${shimDir}. Saw PATH=${currentPath}; wanted that exact shim entry removed with another PATH entry remaining. Fix: configure VPG_SHIM_DIR as one PATH entry before publishing.`,
    )
  }
  return { PATH: filteredPath }
}

/**
 * The argv for an npm upload, without the auth posture or the spawn. Pure, so a
 * test asserts the flag set without a registry.
 *
 * `--ignore-scripts` and `--no-git-checks` are not optional: the tarball is
 * already built by this point, and the publish must not depend on the state of
 * the working tree. `--provenance` is added only when the run is inside GitHub
 * Actions AND the source repository is public — npm refuses a sigstore bundle
 * from a private repo with E422, so a blanket `GITHUB_ACTIONS` gate turns a
 * private-repo publish into a hard failure.
 */
export function npmUploadArgs(config: {
  dryRun?: boolean | undefined
  mode?: NpmUploadMode | undefined
  provenance?: boolean | undefined
  tag?: string | undefined
  tarball?: string | undefined
}): string[] {
  const {
    dryRun = false,
    mode = 'staged',
    provenance = false,
    tag = 'latest',
    tarball,
  } = { __proto__: null, ...config } as typeof config
  const args = mode === 'staged' ? ['stage', 'publish'] : ['publish']
  if (tarball) {
    args.push(tarball)
  }
  args.push(
    '--registry',
    NPM_PUBLISH_REGISTRY,
    '--access',
    'public',
    '--tag',
    tag,
    '--no-git-checks',
    '--ignore-scripts',
  )
  if (provenance) {
    args.push('--provenance')
  }
  if (dryRun) {
    args.push('--dry-run')
  }
  return args
}

/**
 * Whether this run should ask npm for a provenance attestation, logging the
 * skip when it should not. Inside GitHub Actions on a private repo the
 * attestation is unverifiable, so it is skipped LOUDLY rather than attempted
 * and rejected; outside Actions there is no OIDC token to attest with.
 */
export function resolveUploadProvenance(): boolean {
  if (getEnvValue('GITHUB_ACTIONS') !== 'true') {
    return false
  }
  if (provenanceAllowed()) {
    return true
  }
  logger.warn(
    'Provenance skipped: npm only verifies sigstore bundles from PUBLIC ' +
      'source repositories, and this run is not one. The upload proceeds ' +
      'unattested; provenance turns back on automatically when the repo ' +
      'is public.',
  )
  return false
}

/**
 * The `version` of the manifest at `manifestPath`, or undefined when it cannot
 * be read or parsed.
 *
 * The auth posture's placeholder carve-out keys on this value, so it is read
 * from DISK rather than accepted from the caller — a caller-asserted "this is a
 * `0.0.0` reservation" flag would let any publish claim the one exemption. An
 * unreadable manifest yields undefined, which matches no carve-out and so fails
 * closed.
 */
export function readPublishVersion(manifestPath: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return parsed !== null &&
      typeof parsed === 'object' &&
      'version' in parsed &&
      typeof parsed.version === 'string'
      ? parsed.version
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Upload one package's bytes from `cwd`, with the auth posture asserted before
 * and after.
 *
 * `manifestPath` names the manifest that is actually being published — the
 * SUBJECT's, which is not `<cwd>/package.json` when `publishConfig.directory`
 * redirects the publish. It defaults to `<cwd>/package.json` for the plain
 * case.
 *
 * Preflight refusal returns `{ code: 0, ran: false, postureOk: false }` — the
 * zero code is honest (no command ran), and `postureOk` is the field the caller
 * must branch on. Postflight refusal returns the command's real code with
 * `postureOk: false`, because a `Skipped OIDC` upload that exited 0 is a failed
 * publish wearing a success.
 */
export async function uploadNpmPackage(config: {
  cwd: string
  dryRun?: boolean | undefined
  manifestPath?: string | undefined
  mode?: NpmUploadMode | undefined
  tag?: string | undefined
  tarball?: string | undefined
  onUploaded?: ((result: NpmUploadResult) => void | Promise<void>) | undefined
}): Promise<NpmUploadResult> {
  const {
    cwd,
    dryRun = false,
    manifestPath,
    mode = 'staged',
    tag = 'latest',
    tarball,
  } = { __proto__: null, ...config } as typeof config
  const version = readPublishVersion(
    manifestPath ?? path.join(cwd, 'package.json'),
  )
  const shape = { env: process.env, mode, version }
  if (!logPublishAuthPosture(publishAuthPreflight(shape))) {
    return { code: 0, output: '', postureOk: false, ran: false }
  }
  const args = npmUploadArgs({
    dryRun,
    mode,
    provenance: !dryRun && resolveUploadProvenance(),
    tag,
    tarball,
  })
  // Teed, not inherited: the operator watches the upload live AND the posture
  // check below gets to read what the registry actually said. An inherited
  // spawn makes the OIDC-exchange failure unreadable by the process that has
  // to act on it.
  let releaseRecord
  if (!dryRun) {
    releaseRecord = await reserveNpmUploadRecord({
      cwd,
      manifestPath,
      mode,
      tarball,
      version,
    })
  }
  const run = await runInheritTee(
    'pnpm',
    args,
    cwd,
    resolvePnpmPublishChildEnv({ dryRun }),
  )
  const postureOk = logPublishAuthPosture(
    publishAuthPostflight({
      ...shape,
      commandSucceeded: run.code === 0,
      output: run.output,
    }),
  )
  if (!dryRun && run.code === 0 && postureOk) {
    await config.onUploaded?.({
      code: run.code,
      output: run.output,
      postureOk,
      ran: true,
    })
    if (releaseRecord) {
      await finishNpmReleaseUpload(releaseRecord)
    }
  }
  return { code: run.code, output: run.output, postureOk, ran: true }
}

async function reserveNpmUploadRecord(config: {
  cwd: string
  manifestPath: string | undefined
  mode: NpmUploadMode
  tarball: string | undefined
  version: string | undefined
}): Promise<Awaited<ReturnType<typeof beginNpmReleaseUpload>>> {
  const { cwd, manifestPath, mode, tarball, version } = config
  if (!tarball || (mode === 'direct' && version !== '0.0.0')) {
    throw new Error(
      'Release upload requires a reserved staged tarball. Use the canonical npm publish workflow.',
    )
  }
  const manifest = JSON.parse(
    readFileSync(manifestPath ?? path.join(cwd, 'package.json'), 'utf8'),
  )
  if (typeof manifest.name !== 'string' || !version) {
    throw new Error(
      'Release upload requires a package name and reserved version.',
    )
  }
  const sourceSha = await npmReleaseSourceSha(version)
  const head = await runCapture('git', ['rev-parse', 'HEAD'], cwd)
  if (head.code !== 0 || head.stdout.trim() !== sourceSha) {
    throw new Error('Upload checkout differs from the reserved release tag.')
  }
  return beginNpmReleaseUpload(
    {
      registry: 'npm',
      name: manifest.name,
      version,
      sourceSha,
    },
    `sha1-${hashTarball(tarball).shasum}`,
  )
}
