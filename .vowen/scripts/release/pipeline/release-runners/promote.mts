/**
 * @file Npm approval and verification of CI release reservations.
 */

import { loadVowenConfig } from '../../../paths.mts'
import { githubReleaseEnabled } from '../../github/config.mts'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { strictDeleteSync } from '../../../fs/strict.mts'

import {
  buildPtyInvocation,
  logger,
  NON_INTERACTIVE_RENDER_ENV,
  PTY_FILE_STDOUT_MESSAGE,
  stdoutIsFileBacked,
} from '../../../registry/shared.mts'
import { readPkg, resolveDeps } from '../deps.mts'
import { probeReleaseMarkers } from './release-markers.mts'
import { hashTarball } from '../../../lib/verify-release-hashes.mts'

import type { ResolvedDeps, RunnerDeps, StageOutcome } from '../deps.mts'
import type { NpmReleaseSourceBinding } from '../../../registry/npm/approve.mts'
import type { ReleaseChecksums, StageReceipt } from '../state.mts'

export function publishedReleaseDigestMatches(
  expected: ReleaseChecksums,
  actual: { integrity: string; shasum: string },
): boolean {
  return (
    expected.sha1 === actual.shasum &&
    `sha512-${expected.sha512}` === actual.integrity
  )
}

// ── separate explicit step: approve ────────────────────────────────────────

// `pnpm stage approve` prompts with an interactive multi-select. Without a TTY
// the prompt takes no input, prints "Nothing selected; exiting", and exits 0 —
// so a non-TTY run promoted NOTHING while this step minted a "public on npm"
// receipt. The registry-liveness gate on the release stage caught it, but only
// after the false receipt was already written. Refuse up front instead: a
// promote that cannot receive a selection is not a promote.
export const NO_TTY_APPROVE_DETAIL =
  'approve needs an interactive terminal, or --yes.\n' +
  '  What:  the promote is an interactive multi-select plus browser web-OTP 2FA.\n' +
  '  Where: this channel has no TTY, so the prompt receives no selection,\n' +
  '         reports "Nothing selected; exiting", and exits 0 having promoted nothing.\n' +
  '  Saw:   stdin/stdout are not a TTY; wanted a real terminal or the --yes opt-in.\n' +
  '  Fix:   add --yes to approve every eligible staged entry without the prompt\n' +
  '         (the run is wrapped in a PTY so npm still opens the browser for 2FA),\n' +
  '         or run the same command in a terminal directly. Either is idempotent.'

/**
 * How this approve run reaches npm-publish.mts: the argv it is handed, the PTY
 * wrapper it needs (or undefined when it drives its own terminal), and whether
 * that PTY has to be pumped through a pipe because stdout is file-backed.
 */
function planApproveInvocation(config: {
  dryRun: boolean
  isTty: boolean
  sourceBinding?: NpmReleaseSourceBinding | undefined
  platform?: NodeJS.Platform | undefined
  stdoutIsFile?: boolean | undefined
  otp?: string | undefined
  yes?: boolean | undefined
}): {
  args: string[]
  pty: { args: string[]; command: string } | undefined
  pumped: boolean
} {
  const cfg = { __proto__: null, ...config } as typeof config
  const args = ['.vowen/scripts/npm/publish/run-cli.mts', '--approve']
  if (cfg.yes) {
    args.push('--yes')
  }
  if (cfg.dryRun) {
    args.push('--dry-run')
  }
  if (cfg.otp !== undefined) {
    args.push('--otp', cfg.otp)
  }
  if (cfg.sourceBinding) {
    args.push(
      '--source-sha',
      cfg.sourceBinding.sourceSha,
      '--publish-run-id',
      String(cfg.sourceBinding.publishRunId),
    )
  }
  // A --yes run off a terminal still needs a PTY: the registry challenges 2FA
  // and npm only opens the browser, and stays alive to poll, when it believes
  // it has one. On a real TTY npm drives its own flow, so run unwrapped.
  const pty =
    !cfg.dryRun && !cfg.isTty
      ? buildPtyInvocation(cfg.platform ?? process.platform, 'node', args)
      : undefined
  // A file-backed stdout cannot take script(1) directly, but the pumped
  // form gives the PTY child a pipe and forwards the bytes on, so the
  // web-OTP flow proceeds instead of refusing — a captured/backgrounded
  // run lands here every time, and the 2026-07-29 odai approve proved
  // the refusal just moves the work to a human re-plumbing their shell.
  const pumped = Boolean(pty && (cfg.stdoutIsFile ?? stdoutIsFileBacked()))
  return { args, pty, pumped }
}

/**
 * Approve with staged tarball verification. CLI-first: an
 * operator-supplied OTP (`--otp` / NPM_CONFIG_OTP) promotes headlessly;
 * without one the TTY browser-2FA challenge runs as the fallback.
 */
export async function runApproveStep(config: {
  cwd: string
  dryRun: boolean
  sourceBinding?: NpmReleaseSourceBinding | undefined
  verifyLocalVersion?: boolean | undefined
  isTty?: boolean | undefined
  otp?: string | undefined
  platform?: NodeJS.Platform | undefined
  deps?: RunnerDeps | undefined
  stdoutIsFile?: boolean | undefined
  yes?: boolean | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const isTty = cfg.isTty ?? deps.isTty
  // Without a TTY the multi-select takes no input and exits 0 having promoted
  // nothing. `--yes` replaces the selection outright, so it is the one way a
  // terminal-less run can still be a real promote.
  if (!cfg.dryRun && !isTty && !cfg.yes) {
    return { detail: NO_TTY_APPROVE_DETAIL, status: 'failed' }
  }
  const { args, pty, pumped } = planApproveInvocation({
    dryRun: cfg.dryRun,
    isTty,
    sourceBinding: cfg.sourceBinding,
    platform: cfg.platform,
    stdoutIsFile: cfg.stdoutIsFile,
    otp: cfg.otp,
    yes: cfg.yes,
  })
  if (pumped) {
    logger.log(`[pty] ${PTY_FILE_STDOUT_MESSAGE}`)
  }
  // The PTY re-enables the child's spinners; force plain rendering so the
  // Keep the approval prompt readable in captured output.
  const code = pty
    ? pumped
      ? await deps.runPtyPumped(pty, cfg.cwd, NON_INTERACTIVE_RENDER_ENV)
      : await deps.runInherit(
          pty.command,
          pty.args,
          cfg.cwd,
          NON_INTERACTIVE_RENDER_ENV,
        )
    : await deps.runInherit('node', args, cfg.cwd)
  if (code !== 0) {
    return {
      detail:
        `npm-publish.mts --approve exited ${code}.\n` +
        `  Fix: read its output above (verify gate or 2FA), resolve, re-run --approve.`,
      status: 'failed',
    }
  }
  if (cfg.dryRun) {
    return {
      detail: '[dry-run] approve preview (no promote)',
      status: 'passed',
    }
  }
  // Exit 0 is NOT proof of a promote. Three ways this step has exited clean
  // having published nothing: the multi-select taking no input off a terminal,
  // a browser 2FA that was never approved, and `script`'s status not always
  // being the child's. The registry is the only authority — read it before
  // minting a receipt, because a passing receipt is what the release stage
  // trusts AND what makes a later --approve skip the promote entirely.
  if (cfg.verifyLocalVersion === false) {
    return {
      detail:
        'npm approval completed; each selected package was verified by the approval runner.',
      status: 'passed',
    }
  }
  const pkg = readPkg(cfg.cwd)
  if (!(await deps.registryLive(pkg.name, pkg.version))) {
    return {
      detail:
        `approve exited 0 but ${pkg.name}@${pkg.version} is NOT on the registry — nothing was promoted.\n` +
        `  Where: the approve subprocess returned success; the registry read disagrees.\n` +
        `  Saw:   the version is unresolvable; wanted it live and public.\n` +
        `  Fix:   likely the browser 2FA was never completed (the promote waits on it).\n` +
        `         Re-run --approve and finish the 2FA in the browser it opens.`,
      status: 'failed',
    }
  }
  return {
    detail: 'staged package approved — public on npm',
    status: 'passed',
  }
}

/**
 * Verify the pre-stage tag reservation, then create the GitHub release after
 * the approved version is live on npm.
 */
export async function runReleaseStage(config: {
  githubReleaseEnabled?: boolean | undefined
  approveReceipt: StageReceipt | undefined
  stageId?: string | undefined
  cwd: string
  dryRun: boolean
  releaseChecksums?: ReleaseChecksums | undefined
  deps?: RunnerDeps | undefined
  stagedSha?: string | undefined
  targetVersion: string
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const githubEnabled =
    cfg.githubReleaseEnabled ??
    githubReleaseEnabled(loadVowenConfig(cfg.cwd)?.value)
  if (!githubEnabled) {
    return {
      detail: 'GitHub releases are disabled for this repository.',
      status: 'passed',
    }
  }
  if (cfg.dryRun) {
    return {
      detail: `[dry-run] would verify the reserved v${cfg.targetVersion} tag and GitHub release.`,
      status: 'deferred',
    }
  }
  const pkg = readPkg(cfg.cwd)
  const input = releaseStageInput(cfg, pkg.name)
  if ('status' in input) {
    return input
  }
  const { checksums, stagedSha } = input
  const published = await verifyPublishedReleaseBytes(
    pkg.name,
    cfg.targetVersion,
    checksums,
    deps,
  )
  if (published.kind === 'failed') {
    return published.outcome
  }
  const tagReady = await deps.ensureTag(
    { version: cfg.targetVersion },
    { commit: stagedSha },
  )
  if (!tagReady) {
    return {
      detail: `Reserved tag v${cfg.targetVersion} does not resolve to staged source ${stagedSha}; refusing GitHub release creation.`,
      status: 'failed',
    }
  }
  const released = await createPublishedGitHubRelease(
    pkg.name,
    cfg.targetVersion,
    checksums,
    published.tarball,
    deps,
  )
  if (!released) {
    return {
      detail: `GitHub release finalization failed for ${pkg.name}@${cfg.targetVersion}; rerun the same publish workflow to retry from the verified public npm tarball.`,
      status: 'failed',
    }
  }
  const markers = await probeReleaseMarkers({
    cwd: cfg.cwd,
    runCapture: deps.runCapture,
    version: cfg.targetVersion,
  })
  return {
    detail: markers.ok
      ? markers.detail
      : `Release reservation is incomplete. Where: v${cfg.targetVersion}. Saw ${markers.detail}; wanted existing release markers. Fix: inspect the npm-publish workflow failure before starting a new release attempt.`,
    status: markers.ok ? 'passed' : 'failed',
  }
}

function releaseStageInput(
  config: Parameters<typeof runReleaseStage>[0],
  packageName: string,
): StageOutcome | { checksums: ReleaseChecksums; stagedSha: string } {
  const checksums = config.releaseChecksums
  const stagedSha = config.stagedSha
  if (
    !checksums ||
    checksums.version !== config.targetVersion ||
    !config.approveReceipt ||
    config.approveReceipt.status !== 'passed'
  ) {
    return {
      detail: `Release finalization requires a passing approval and staged-byte digest for ${config.targetVersion}.`,
      status: 'failed',
    }
  }
  if (!stagedSha || !/^[a-f\d]{40}$/iu.test(stagedSha)) {
    return {
      detail: `Cannot verify the reserved tag for ${packageName}@${config.targetVersion}: the staged source commit is missing or malformed.`,
      status: 'failed',
    }
  }
  return { checksums, stagedSha }
}

async function verifyPublishedReleaseBytes(
  packageName: string,
  version: string,
  checksums: ReleaseChecksums,
  deps: ResolvedDeps,
): Promise<
  { kind: 'ready'; tarball: string } | { kind: 'failed'; outcome: StageOutcome }
> {
  let registryLive = false
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await deps.registryLive(packageName, version)) {
      registryLive = true
      break
    }
    if (attempt < 5) {
      await deps.sleep(5000)
    }
  }
  if (!registryLive) {
    return {
      outcome: {
        detail: `npm has not made ${packageName}@${version} publicly available yet; no GitHub release was created. Retry this release stage after registry propagation.`,
        status: 'failed',
      },
      kind: 'failed',
    }
  }
  const publishedDist = (await deps.fetchRegistryDist(packageName))[version]
  if (!publishedDist?.shasum || publishedDist.shasum !== checksums.sha1) {
    return {
      kind: 'failed',
      outcome: {
        detail: `npm does not expose the exact staged SHA-1 for ${packageName}@${version}; refusing GitHub release creation.`,
        status: 'failed',
      },
    }
  }
  const tarball = await deps.downloadRegistryTarball(packageName, version)
  if (!tarball || !existsSync(tarball)) {
    return {
      kind: 'failed',
      outcome: {
        detail: `Published tarball unavailable for ${packageName}@${version}; GitHub release remains retryable.`,
        status: 'failed',
      },
    }
  }
  if (!publishedReleaseDigestMatches(checksums, hashTarball(tarball))) {
    return {
      kind: 'failed',
      outcome: {
        detail: `Published npm bytes differ from the verified stage for ${packageName}@${version}; refusing GitHub release creation.`,
        status: 'failed',
      },
    }
  }
  return { kind: 'ready', tarball }
}

async function createPublishedGitHubRelease(
  packageName: string,
  version: string,
  checksums: ReleaseChecksums,
  tarball: string,
  deps: ResolvedDeps,
): Promise<boolean> {
  const assetDirectory = mkdtempSync(
    path.join(os.tmpdir(), 'npm-github-release-'),
  )
  const checksumPath = path.join(assetDirectory, 'checksums.txt')
  writeFileSync(
    checksumPath,
    `sha1: ${checksums.sha1}  ${checksums.tarballName}\nsha512-base64: ${checksums.sha512}  ${checksums.tarballName}\n`,
  )
  try {
    const result = await deps.ensureRelease(
      { name: packageName, version },
      { packAssets: async () => [tarball, checksumPath] },
    )
    return result !== false
  } finally {
    strictDeleteSync(assetDirectory, { base: os.tmpdir() })
  }
}
