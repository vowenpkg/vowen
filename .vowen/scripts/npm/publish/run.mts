#!/usr/bin/env node
/**
 * @file Entry — `publish:npm`. Watches staging, then schedules a local
 *   supervised continuation for native approval, public
 *   artifact verification, and GitHub release finalization.
 *   `--repo` lets a member dispatch ITS OWN workflow. Fail-soft — main()
 *   catches, logs, sets a non-zero exit code; it never throws. CLI:
 *   remote:npm:publish [--dist-tag <tag>]
 *   [--repo <owner/name>]
 *   [--ref <branch|tag>]
 */

import { getScriptArgs } from '../../process/script-output.mts'
import process from 'node:process'

import { parseArgs } from 'node:util'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { runWorkflowDispatch } from '../../registry/remote-dispatch.mts'
import type { WorkflowDispatchSpec } from '../../registry/remote-dispatch.mts'
import { logger, runCapture } from '../../registry/shared.mts'
import { REPO_ROOT } from '../../paths.mts'
import { createReleaseRecordStore } from '../../release/record/github.mts'
import { resolveNpmDispatchPublishContext } from '../../registry/npm/publish-dispatch-context.mts'
import type { NpmPublishContext } from '../../registry/npm/publish-context.mts'
import { dispatchAndWaitForNpmPublish } from './coordinator.mts'
import { completeNpmReleaseReservation } from './release-reservation.mts'
import { readNpmPublishJournal, withNpmPublishLock } from './journal.mts'
import { scheduleNpmPublishContinuation } from './continuation/schedule.mts'
import { runNpmPublishContinuation } from './continuation/worker.mts'
import { isPackRef } from '../../pack/ref.mts'
import {
  isNpmCandidateChannelAllowed,
  isValidNpmReleaseTarget,
} from '../release-target.mts'

// The dispatched workflow. Kept in sync with .github/workflows/publish-npm.yml
// (the per-repo staged publisher CI runs).
export const NPM_PUBLISH_WORKFLOW = 'publish-npm.yml'

export interface NpmPublishDispatchArgs {
  continueStage?: string | undefined
  distTag: string
  releaseAs?: string | undefined
  nightlyVersion?: string | undefined
  coverageToolingRef?: string | undefined
  resumePublish?: boolean | undefined
  repo: string | undefined
  ref: string | undefined
}

function stringFlag(value: string | boolean | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Parse `publish:npm` flags. `--dist-tag` defaults to `latest`;
 * `--repo` and `--ref` are optional. Unknown options and positional arguments
 * are rejected before dispatch.
 */
export function parseNpmPublishArgs(
  argv: readonly string[],
): NpmPublishDispatchArgs {
  const { values } = parseArgs({
    allowNegative: true,
    args: [...argv],
    options: {
      'continue-stage': { type: 'string' },
      'dist-tag': { default: 'latest', type: 'string' },
      'release-as': { type: 'string' },
      'nightly-version': { type: 'string' },
      'coverage-tooling-ref': { type: 'string' },
      'resume-publish': { default: false, type: 'boolean' },
      repo: { type: 'string' },
      ref: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  if (
    values['continue-stage'] !== undefined &&
    (argv.length !== 2 || argv[0] !== '--continue-stage')
  ) {
    throw new Error(
      'Invalid continuation arguments. Where: publish:npm. Wanted only --continue-stage <id>. Fix: use publish:npm without internal supervisor flags.',
    )
  }
  const releaseAs = stringFlag(values['release-as'])
  const distTag =
    typeof values['dist-tag'] === 'string' ? values['dist-tag'] : 'latest'
  if (!isValidNpmReleaseTarget(releaseAs)) {
    throw new Error(
      `Invalid release target. Where: publish:npm --release-as. Saw ${releaseAs}; wanted patch, minor, exact X.Y.Z, or exact X.Y.Z-beta.N / X.Y.Z-rc.N. Fix: choose a supported target.`,
    )
  }
  if (
    releaseAs !== undefined &&
    !isNpmCandidateChannelAllowed(releaseAs, distTag)
  ) {
    throw new Error(
      `Release candidate ${releaseAs} cannot use dist-tag ${distTag}. Where: publish:npm --release-as. Fix: use its beta or rc tag, or next.`,
    )
  }
  return {
    ...(typeof values['continue-stage'] === 'string'
      ? { continueStage: values['continue-stage'] }
      : {}),
    resumePublish: !!values['resume-publish'],
    distTag,
    ...(releaseAs === undefined ? {} : { releaseAs }),
    nightlyVersion:
      typeof values['nightly-version'] === 'string'
        ? values['nightly-version']
        : undefined,
    coverageToolingRef:
      typeof values['coverage-tooling-ref'] === 'string'
        ? values['coverage-tooling-ref']
        : undefined,
    repo: typeof values['repo'] === 'string' ? values['repo'] : undefined,
    ref: typeof values['ref'] === 'string' ? values['ref'] : undefined,
  }
}

export function resumeArgsFromJournal(
  args: NpmPublishDispatchArgs,
  journal:
    | Pick<
        NonNullable<ReturnType<typeof readNpmPublishJournal>>,
        'coverageToolingRef' | 'resumePublish'
      >
    | undefined,
): NpmPublishDispatchArgs {
  if (
    args.resumePublish ||
    [args.nightlyVersion, args.ref, args.releaseAs].some(Boolean) ||
    journal?.resumePublish !== true
  ) {
    return args
  }
  const coverageToolingRef = journal.coverageToolingRef
  if (!isPackRef(coverageToolingRef ?? '')) {
    throw new Error(
      'Resumable npm journal is missing its vowen-pack pin. Where: publish journal. Saw no valid immutable ref; wanted the member pin used for the release resume. Fix: inspect the journal and member config before retrying.',
    )
  }
  return { ...args, coverageToolingRef, resumePublish: true }
}

/**
 * The `workflow_dispatch` inputs for publish-npm.yml.
 */
export function buildNpmPublishInputs(
  args: NpmPublishDispatchArgs,
  publishContext: NpmPublishContext,
): Record<string, string> {
  if (!isValidNpmReleaseTarget(args.releaseAs)) {
    throw new Error(
      'Invalid release target. Where: npm:dispatch. Use patch, minor, exact X.Y.Z, or exact beta/rc candidate.',
    )
  }
  if (Boolean(args.resumePublish) !== (args.coverageToolingRef !== undefined)) {
    throw new Error(
      'Invalid coverage tooling configuration. Where: npm dispatch. Expected --resume-publish and --coverage-tooling-ref together. Supply both options for a reserved release.',
    )
  }
  if (args.releaseAs && (args.nightlyVersion || args.resumePublish)) {
    throw new Error(
      'Release target conflicts with nightly or resume options. Where: npm:dispatch. Fix: choose one release mode.',
    )
  }
  if (
    args.releaseAs !== undefined &&
    !isNpmCandidateChannelAllowed(args.releaseAs, args.distTag)
  ) {
    throw new Error(
      `Release candidate ${args.releaseAs} cannot use dist-tag ${args.distTag}. Where: npm:dispatch. Fix: use its beta or rc tag, or next.`,
    )
  }
  const inputs: Record<string, string> = {
    'dist-tag': args.distTag,
    'task-name': publishContext.taskName,
  }
  if (args.nightlyVersion !== undefined) {
    if (args.distTag !== 'nightly') {
      throw new Error(
        'Nightly dispatch requires --dist-tag nightly. Where: npm:dispatch. Fix: select the nightly tag.',
      )
    }
    inputs['nightly-version'] = args.nightlyVersion
  }
  if (args.releaseAs !== undefined) {
    inputs['release-as'] = args.releaseAs
  }
  if (args.resumePublish) {
    inputs['resume-publish'] = 'true'
  }
  if (args.coverageToolingRef !== undefined) {
    if (!isPackRef(args.coverageToolingRef)) {
      throw new Error(
        'Invalid coverage tooling reference. Where: npm dispatch. Expected a full source commit SHA. Fix --coverage-tooling-ref.',
      )
    }
    inputs['coverage-tooling-ref'] = args.coverageToolingRef
  }
  return inputs
}

export function buildNpmPublishSpec(
  args: NpmPublishDispatchArgs,
  publishContext: NpmPublishContext,
): WorkflowDispatchSpec {
  return {
    workflow: NPM_PUBLISH_WORKFLOW,
    repo: args.repo,
    ref: args.ref,
    inputs: buildNpmPublishInputs(args, publishContext),
  }
}

export async function main(): Promise<void> {
  const parsedArgs = parseNpmPublishArgs(getScriptArgs())
  if (parsedArgs.continueStage !== undefined) {
    await runNpmPublishContinuation({
      cwd: REPO_ROOT,
      id: parsedArgs.continueStage,
    })
    return
  }
  const args = resumeArgsFromJournal(
    parsedArgs,
    readNpmPublishJournal(REPO_ROOT),
  )
  const localRepository = await resolveLocalRepository()
  const hasSpecialMode = Boolean(args.nightlyVersion || args.ref)
  if (
    args.repo &&
    args.repo.toLowerCase() !== localRepository.toLowerCase() &&
    !hasSpecialMode
  ) {
    throw new Error(
      `Cannot complete approval from ${REPO_ROOT} for remote repository ${args.repo}. Run publish:npm from that repository's verified checkout.`,
    )
  }
  const publishContext = await resolveNpmDispatchPublishContext({
    cwd: REPO_ROOT,
    repository: args.repo,
    revision: args.ref,
  })
  logger.log(
    `remote npm publish — dist-tag ${args.distTag}` +
      `${args.repo ? `, repo ${args.repo}` : ''}`,
  )
  if (!hasSpecialMode) {
    await createReleaseRecordStore()
    const spec = buildNpmPublishSpec(args, publishContext)
    await withNpmPublishLock(REPO_ROOT, async () => {
      const { runId } = await dispatchAndWaitForNpmPublish({
        cwd: REPO_ROOT,
        packageName: publishContext.packageName,
        repository: localRepository,
        taskName: publishContext.taskName,
        spec,
      })
      const result = await scheduleNpmPublishContinuation({
        cwd: REPO_ROOT,
        repository: localRepository,
        runId,
        packageName: publishContext.packageName,
      })
      if (result.kind === 'pending-pull-request') {
        await completeNpmReleaseReservation({
          cwd: REPO_ROOT,
          pullRequestUrl: result.url,
          repository: localRepository,
          resume: async (coverageToolingRef, reservation) => {
            logger.log(
              `Squash-merged verified npm release reservation ${reservation.title} at ${result.url}.`,
            )
            const resumeSpec = buildNpmPublishSpec(
              {
                ...args,
                releaseAs: undefined,
                coverageToolingRef,
                resumePublish: true,
              },
              publishContext,
            )
            const resumed = await dispatchAndWaitForNpmPublish({
              cwd: REPO_ROOT,
              packageName: publishContext.packageName,
              repository: localRepository,
              taskName: publishContext.taskName,
              spec: resumeSpec,
            })
            const finalized = await scheduleNpmPublishContinuation({
              cwd: REPO_ROOT,
              repository: localRepository,
              runId: resumed.runId,
              packageName: publishContext.packageName,
            })
            if (finalized.kind === 'pending-pull-request') {
              throw new Error(
                'Resumed npm workflow did not stage the signed release reservation.',
              )
            }
          },
        })
      }
    })
    logger.log(
      'Staged npm publishing continues under the user supervisor. Run pnpm run publish:npm again to resume the saved stage after authentication.',
    )
    return
  }
  const code = await runWorkflowDispatch(
    buildNpmPublishSpec(args, publishContext),
  )
  if (code !== 0) {
    process.exitCode = code
  }
}

async function resolveLocalRepository(): Promise<string> {
  const remote = await runCapture(
    'git',
    ['remote', 'get-url', 'origin'],
    REPO_ROOT,
  )
  const match =
    /github\.com[/:](?<repository>[^\s/]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/u.exec(
      remote.stdout.trim(),
    )
  const repository = match?.groups?.['repository']
  if (remote.code !== 0 || !repository) {
    throw new Error(
      'Cannot identify this checkout repository from origin; refusing publish continuation.',
    )
  }
  return repository
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'stages npm packages and schedules supervised approval and release finalization',
  help: `Usage: pnpm run publish:npm [flags]

  Default: reserve, tag, and stage in protected CI, then return after registering a local continuation. The service verifies exact staged bytes, approves through pnpm stage approve, verifies public bytes and provenance, and creates the GitHub release. Authentication pauses with a recovery instruction in the printed service log. Run npm:auth, then this command, to resume the same stage. Re-run this command after interruption before service registration.

  --dist-tag <tag>           the dist-tag to publish under (default latest)
  --release-as <target>      patch, minor, exact X.Y.Z, or beta/rc candidate
  --nightly-version <ver>    stage a planned nightly under --dist-tag nightly
  --resume-publish          resume staging after the release PR merges
  --coverage-tooling-ref <source-sha> source SHA for reserved coverage tooling
  --repo <owner/name>        dispatch another repo's workflow
  --ref <branch|tag>         the ref to dispatch on`,
  json: 'result',
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not execute the CLI.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
