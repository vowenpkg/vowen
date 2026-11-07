import { getScriptArgs } from '../../process/script-output.mts'
import process from 'node:process'

// `node:util`, deliberately, NOT the lib's wrapper. This script publishes the
// lib, so importing the lib here means the publish depends on whatever the LAST
// release shipped. `exe/argv/parse` was a build-stubbed leaf in 7.0.1, so every
// 7.0.2 publish attempt threw "parseArgs is compiled out of this build" before
// reaching npm — the release that un-stubs the leaf could not run without it.
// A publish path must never import a leaf the publish itself would ship.
import { parseArgs } from 'node:util'
import { isCI } from '@fleet/lib-stable/env/ci'
import { envAsString } from '@fleet/lib-stable/env/string'

import { runApprove } from '../../registry/npm/approve.mts'
import type { NpmReleaseSourceBinding } from '../../registry/npm/approve.mts'
import {
  readReservedNpmReleaseSource,
  resolveBumpScript,
  runBump,
} from '../../registry/npm/bump.mts'
import {
  isStagingExpected,
  parseStageListJson,
  readStagedShasum,
} from '../../registry/npm/shared.mts'
import { runStaged, verifyStagedEntry } from '../../registry/npm/staged.mts'
import { reserveNpmRelease } from '../../registry/npm/reserve-release.mts'
import { createReleaseRecordStore } from '../../release/record/github.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { ensureTagAndRelease } from '../../release/pipeline/reconcile/run.mts'
import { extractChangelogSection } from '../../release/github/reconcile.mts'
import { createNpmStageEvidenceRecorder } from './stage/followup/evidence.mts'
import { readNpmReleaseArtifactWorkflow } from './artifact/config.mts'
import {
  prepareReservedNpmArtifact,
  withVerifiedNpmArtifactBuild,
} from './artifact/resume.mts'
import type { PreparedNpmReleaseArtifact } from './artifact/prepare.mts'
import { logger, rootPath } from '../../registry/shared.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import {
  isNpmCandidateChannelAllowed,
  isValidNpmReleaseTarget,
  npmCandidateChannel,
} from '../release-target.mts'

export {
  ensureTagAndRelease,
  extractChangelogSection,
  isStagingExpected,
  parseStageListJson,
  readStagedShasum,
  resolveBumpScript,
  verifyStagedEntry,
}

/**
 * The nudge printed when a HUMAN runs a real upload from a laptop instead of
 * dispatching the release workflow. The workflow is the auditable path: it
 * runs on a clean checkout, mints a short-lived OIDC token inside the
 * `publish:npm` environment, attaches provenance, and leaves a run record.
 * A local run does none of that and depends on whatever the machine happens
 * to have installed. Returns undefined when no nudge is warranted — in CI
 * (the workflow IS the sanctioned caller), on a dry run, and on `--approve`
 * (promoting a staged upload is deliberately local: it needs the human's
 * 2FA and has no CI equivalent).
 */
export function releaseWorkflowNudge(config: {
  ci: boolean
  dryRun: boolean
  mode: string
}): string | undefined {
  const { ci, dryRun, mode } = config
  if (ci || dryRun || mode === 'approve') {
    return undefined
  }
  return (
    `Running a real ${mode} upload locally. Prefer the release workflow — ` +
    `\`gh workflow run publish-npm.yml\` — which publishes from a clean ` +
    `checkout with OIDC provenance and leaves an audit trail; a laptop run ` +
    `has none of that. Continuing.`
  )
}

export function assertNpmResumeCandidateChannel(
  version: string,
  distTag: string,
): void {
  if (
    npmCandidateChannel(version) !== undefined &&
    !isNpmCandidateChannelAllowed(version, distTag)
  ) {
    throw new Error(
      `Reserved release candidate ${version} cannot stage under ${distTag}.`,
    )
  }
}

/**
 * Every flag this run resolved to, after the mutually-exclusive-mode check and
 * the release mode checks have both passed. One flat record so the
 * publish steps read their inputs by name instead of re-deriving them from
 * `parseArgs` output.
 */
interface PublishInvocation {
  readonly distTag: string
  readonly dryRun: boolean
  readonly mode: 'approve' | 'staged'
  readonly nightlyVersion: string | undefined
  readonly releaseAs: string | undefined
  readonly resumePublish: boolean
  readonly sourceBinding: NpmReleaseSourceBinding | undefined
  readonly yes: boolean
  readonly otp: string | undefined
}

function nonEmptyFlagValue(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function nightlyFlagConflict(config: {
  distTag: string
  mode: 'approve' | 'staged'
  nightlyVersion: string | undefined
  releaseAs: string | undefined
  resumePublish: boolean
}): boolean {
  return Boolean(
    config.nightlyVersion &&
    (config.releaseAs ||
      config.resumePublish ||
      config.mode !== 'staged' ||
      config.distTag !== 'nightly'),
  )
}

function resolveApprovalSource(
  sourceSha: string | undefined,
  publishRunId: string | undefined,
  mode: 'approve' | 'staged',
):
  | { kind: 'absent' }
  | { kind: 'invalid' }
  | { kind: 'bound'; source: NpmReleaseSourceBinding } {
  if (sourceSha === undefined && publishRunId === undefined) {
    return { kind: 'absent' }
  }
  if (
    mode !== 'approve' ||
    !sourceSha ||
    !/^[a-f\d]{40}$/iu.test(sourceSha) ||
    !publishRunId ||
    !/^[1-9]\d*$/u.test(publishRunId) ||
    !Number.isSafeInteger(Number(publishRunId))
  ) {
    return { kind: 'invalid' }
  }
  return {
    kind: 'bound',
    source: { sourceSha, publishRunId: Number(publishRunId) },
  }
}

function validatePublishReleaseTarget(
  releaseAs: string | undefined,
  distTag: string,
  mode: 'approve' | 'staged',
): boolean {
  if (!isValidNpmReleaseTarget(releaseAs)) {
    logger.fail(
      'Invalid --release-as target. Use patch, minor, an exact stable X.Y.Z, or an exact X.Y.Z-beta.N / X.Y.Z-rc.N candidate.',
    )
    return false
  }
  if (
    releaseAs !== undefined &&
    !isNpmCandidateChannelAllowed(releaseAs, distTag)
  ) {
    logger.fail(
      `Release candidate ${releaseAs} cannot use --tag ${distTag}; use its beta or rc tag, or next.`,
    )
    return false
  }
  if (releaseAs !== undefined && mode !== 'staged') {
    logger.fail('--release-as is only valid in staged publish mode.')
    return false
  }
  return true
}

export function resolvePublishInvocation(
  options: { args?: string[] | undefined } = {},
): PublishInvocation | undefined {
  const { values } = parseArgs({
    args: options.args ?? getScriptArgs(),
    options: {
      approve: { default: false, type: 'boolean' },
      'dry-run': { default: false, type: 'boolean' },
      'release-as': { type: 'string' },
      'nightly-version': { type: 'string' },
      otp: { type: 'string' },
      'resume-publish': { default: false, type: 'boolean' },
      'publish-run-id': { type: 'string' },
      'source-sha': { type: 'string' },
      tag: { default: 'latest', type: 'string' },
      yes: { default: false, type: 'boolean' },
    },
    allowNegative: true,
    allowPositionals: false,
    strict: true,
  })

  const mode = values['approve'] ? 'approve' : 'staged'
  const approvalSource = resolveApprovalSource(
    values['source-sha'],
    values['publish-run-id'],
    mode,
  )
  if (approvalSource.kind === 'invalid') {
    logger.fail(
      'Invalid npm approval source. Where: --source-sha and --publish-run-id. Saw incomplete, malformed, or staged-mode identity; wanted both exact values only in approve mode. Fix: provide the signed source SHA and successful publish run together with --approve.',
    )
    process.exitCode = 1
    return undefined
  }
  const dryRun = !!values['dry-run']
  const releaseAs =
    typeof values['release-as'] === 'string' ? values['release-as'] : undefined
  const distTag = String(values['tag'])
  if (!validatePublishReleaseTarget(releaseAs, distTag, mode)) {
    process.exitCode = 1
    return undefined
  }
  const nightlyVersion =
    typeof values['nightly-version'] === 'string'
      ? values['nightly-version']
      : undefined
  const resumePublish = !!values['resume-publish']
  const workflowNudge = releaseWorkflowNudge({ ci: isCI(), dryRun, mode })
  if (workflowNudge) {
    logger.warn(workflowNudge)
  }
  if (resumePublish && (releaseAs || mode !== 'staged')) {
    logger.fail(
      '--resume-publish is only valid for an unchanged staged release without --release-as.',
    )
    process.exitCode = 1
    return undefined
  }
  if (
    nightlyFlagConflict({
      distTag: String(values['tag']),
      mode,
      nightlyVersion,
      releaseAs,
      resumePublish,
    })
  ) {
    logger.fail(
      'Nightly version requires staged mode and --tag nightly, without resume or release-as.',
    )
    process.exitCode = 1
    return undefined
  }
  return {
    distTag,
    dryRun,
    mode,
    nightlyVersion,
    releaseAs,
    resumePublish,
    sourceBinding:
      approvalSource.kind === 'bound' ? approvalSource.source : undefined,
    yes: !!values['yes'],
    otp: nonEmptyFlagValue(values['otp']),
  }
}

/**
 * Hand the run to the one mode it selected. Every upload still goes through
 * the registry runners — nothing here talks to npm directly.
 */
async function runSelectedPublishMode(
  config: PublishInvocation,
): Promise<void> {
  const { distTag, dryRun, mode } = config
  if (mode === 'staged') {
    await runStaged(distTag, { dryRun })
    return
  }
  await runApprove({
    dryRun,
    // CLI-first approve: the operator's OTP (flag or NPM_CONFIG_OTP) lets
    // `pnpm/npm stage approve` run headlessly.
    otp: config.otp ?? envAsString(getEnvValue('NPM_CONFIG_OTP')),
    sourceBinding: config.sourceBinding,
    yes: config.yes,
  })
}

async function main(): Promise<void> {
  const invocation = resolvePublishInvocation()
  if (invocation === undefined) {
    return
  }
  if (invocation.mode === 'staged') {
    await stageNpmInvocation(invocation)
    return
  }
  await runSelectedPublishMode(invocation)
}

async function stageNpmInvocation(
  invocation: PublishInvocation,
): Promise<void> {
  const { dryRun, resumePublish } = invocation
  if (resumePublish) {
    const reserved = await readReservedNpmReleaseSource()
    assertNpmResumeCandidateChannel(reserved.version, invocation.distTag)
  }
  if (!dryRun) {
    try {
      await createReleaseRecordStore()
    } catch (error) {
      throw new Error(
        `Release ledger verification failed before version reservation. Initialize missing release-ledger infrastructure with npm:release-record --setup, then retry. ${errorMessage(error)}`,
      )
    }
  }
  const workflowPath = readNpmReleaseArtifactWorkflow(rootPath)
  let prepared: PreparedNpmReleaseArtifact | undefined
  try {
    if (workflowPath && resumePublish && !dryRun) {
      prepared = await prepareReservedNpmArtifact(workflowPath)
    }
    await stageReservedNpmInvocation(invocation, workflowPath, prepared)
  } finally {
    await prepared?.cleanup()
  }
}

async function stageReservedNpmInvocation(
  invocation: PublishInvocation,
  workflowPath: string | undefined,
  prepared: PreparedNpmReleaseArtifact | undefined,
): Promise<void> {
  const { dryRun, nightlyVersion, releaseAs, resumePublish } = invocation
  const bumpResult = await withVerifiedNpmArtifactBuild(prepared, () =>
    runBump({
      dryRun,
      nightlyVersion,
      releaseAs,
      resumePublish,
    }),
  )
  if (!dryRun && !bumpResult) {
    throw new Error(
      'Release reservation failed in npm-publish: no signed bump commit; inspect the bump output and retry.',
    )
  }
  if (bumpResult?.pullRequestUrl) {
    logger.log(
      `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${bumpResult.pullRequestUrl}`,
    )
    return
  }
  if (prepared && bumpResult?.sha !== prepared.selected.sourceSha) {
    throw new Error('Reserved npm source changed after artifact verification.')
  }
  if (workflowPath && !dryRun && !prepared) {
    throw new Error(
      'Declared npm artifacts require a merged reservation and --resume-publish.',
    )
  }
  await uploadReservedNpmInvocation(invocation, bumpResult?.sha, prepared)
}

async function uploadReservedNpmInvocation(
  invocation: PublishInvocation,
  sourceSha: string | undefined,
  prepared: PreparedNpmReleaseArtifact | undefined,
): Promise<void> {
  const { dryRun } = invocation
  const onStageUploaded = createNpmStageEvidenceRecorder({
    cwd: rootPath,
    dryRun,
    sourceSha,
    ...(prepared
      ? {
          releaseArtifact: {
            artifactId: prepared.selected.artifactId,
            runId: prepared.selected.runId,
            runAttempt: prepared.selected.runAttempt,
            qualificationRunAttempt: prepared.selected.qualificationRunAttempt,
          },
        }
      : {}),
    env: {
      GITHUB_ACTIONS: getEnvValue('GITHUB_ACTIONS'),
      GITHUB_REF: getEnvValue('GITHUB_REF'),
      GITHUB_REPOSITORY: getEnvValue('GITHUB_REPOSITORY'),
      GITHUB_RUN_ID: getEnvValue('GITHUB_RUN_ID'),
      GITHUB_RUN_ATTEMPT: getEnvValue('GITHUB_RUN_ATTEMPT'),
      DEFAULT_BRANCH: getEnvValue('DEFAULT_BRANCH'),
      PUBLISH_TASK_NAME: getEnvValue('PUBLISH_TASK_NAME'),
    },
  })
  const reservation = sourceSha
    ? await reserveNpmRelease(
        sourceSha,
        prepared ? { packTarball: prepared.packTarball } : undefined,
      )
    : undefined
  try {
    await runStaged(invocation.distTag, {
      dryRun,
      tarballs: reservation?.tarballs,
      onStageUploaded,
    })
  } finally {
    reservation?.cleanup()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reserves a version tag and stages packages for the publish coordinator',
  help: `Usage: pnpm run publish:npm [--approve] [--dry-run]

  Default: bump version and changelog, land the signed commit, reserve its tag,
  then stage exact npm bytes. The coordinator verifies stage integrity, runs
  pnpm stage approve, verifies the public tarball, and creates the GitHub release.
  --approve            approve an integrity-verified staged package
  --source-sha <sha>   bind approval to the signed release source
  --publish-run-id <id> bind approval to the successful publish run
  --dry-run            preview without release or registry writes
  --yes                approve all verified staged packages
  --tag <tag>          npm dist-tag (default: latest)
  --nightly-version <version> stage a planned prerelease under --tag nightly
  --release-as <target> choose patch, minor, exact X.Y.Z, or exact beta/rc candidate
  --resume-publish    resume staging after the release PR merges`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
