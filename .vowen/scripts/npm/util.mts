/**
 * @file Shared implementation for the fixed `npm publish`, staged, and approve
 *   entrypoints.
 */
import process from 'node:process'
import { parseArgs } from 'node:util'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { assertGhAuth, GH_LOGIN_FIX } from '../registry/gh-auth.mts'
import { PUBLISH_GH_SCOPES, withGhScopes } from '../registry/gh-scope-lease.mts'
import { runWorkflowDispatch } from '../registry/remote-dispatch.mts'
import { isAlreadyPublished } from '../registry/npm/registry.mts'
import type { LocalScanSource } from '../registry/npm/local-scan-approve.mts'
import { listStagedPackages } from '../registry/npm/shared.mts'
import { workspacePublishableNames } from '../registry/npm/workspace.mts'
import { resolveNpmDispatchPublishContext } from '../registry/npm/publish-dispatch-context.mts'
import type { NpmPublishContext } from '../registry/npm/publish-context.mts'
import { runApproveStep } from '../release/pipeline/release-runners/promote.mts'
import { REPO_ROOT } from '../paths.mts'
import type { WorkflowDispatchSpec } from '../registry/remote-dispatch.mts'
import {
  isNpmCandidateChannelAllowed,
  isValidNpmReleaseTarget,
} from './release-target.mts'

const logger = getScriptLogger()

export async function withPublishGhScope<T>(
  cli: { dryRun: boolean },
  body: () => Promise<T>,
): Promise<T> {
  if (cli.dryRun) {
    logger.log(
      '--dry-run: nothing is dispatched, so no gh scope is borrowed for this run.',
    )
    return await body()
  }
  return await withGhScopes(
    { flow: 'publish:npm', scopes: PUBLISH_GH_SCOPES },
    body,
  )
}

export function buildPublishDispatch(
  distTag: string,
  releaseAs: string | undefined,
  publishContext: NpmPublishContext,
): WorkflowDispatchSpec {
  if (!isValidNpmReleaseTarget(releaseAs)) {
    throw new Error(
      `Invalid release target. Where: publish:npm --release-as. Saw ${releaseAs}; wanted patch, minor, exact X.Y.Z, or exact X.Y.Z-beta.N / X.Y.Z-rc.N. Fix: choose a supported release target.`,
    )
  }
  if (
    releaseAs !== undefined &&
    !isNpmCandidateChannelAllowed(releaseAs, distTag)
  ) {
    throw new Error(
      `Release candidate ${releaseAs} cannot use dist-tag ${distTag}. Fix: use its beta or rc tag, or next.`,
    )
  }
  const inputs: Record<string, string> = {
    'dist-tag': distTag,
    'task-name': publishContext.taskName,
  }
  if (releaseAs !== undefined) {
    inputs['release-as'] = releaseAs
  }
  return {
    workflow: 'publish-npm.yml',
    inputs,
  }
}

export async function runPublishStatus(): Promise<void> {
  const localNames = workspacePublishableNames(REPO_ROOT)
  const staged = await listStagedPackages()
  const localStages = staged.filter(entry =>
    entry.name ? localNames.has(entry.name) : false,
  )
  const published = await Promise.all(
    localStages.map(async entry => {
      if (!entry.name || !entry.version || !entry.stageId) {
        throw new Error(
          'Cannot list eligible staged packages. Where: npm:staged. Saw an incomplete stage identity; wanted package, version, and stage ID. Fix: inspect npm staging and retry.',
        )
      }
      return await isAlreadyPublished(entry.name, entry.version)
    }),
  )
  const eligible = localStages
    .filter((_entry, index) => !published[index])
    .toSorted((left, right) =>
      `${left.name}@${left.version}`.localeCompare(
        `${right.name}@${right.version}`,
      ),
    )
  if (eligible.length === 0) {
    logger.log('No eligible staged packages for this repository.')
    return
  }
  logger.log('Eligible staged packages:')
  for (let i = 0, { length } = eligible; i < length; i += 1) {
    const entry = eligible[i]!
    logger.log(`  ${entry.name}@${entry.version} (id: ${entry.stageId})`)
  }
}

export async function runNpmApprove(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'dry-run': { default: false, type: 'boolean' },
      'publish-run-id': { type: 'string' },
      'source-sha': { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  const sourceSha = values['source-sha']
  const publishRunId = values['publish-run-id']
  if (
    (sourceSha === undefined) !== (publishRunId === undefined) ||
    (sourceSha !== undefined && !/^[a-f\d]{40}$/iu.test(sourceSha)) ||
    (publishRunId !== undefined &&
      (!/^[1-9]\d*$/u.test(publishRunId) ||
        !Number.isSafeInteger(Number(publishRunId))))
  ) {
    throw new Error(
      'Invalid npm approval source. Where: --source-sha and --publish-run-id. Saw incomplete or malformed identity; wanted both exact values. Fix: provide the signed source SHA and successful publish run together.',
    )
  }
  const sourceBinding: LocalScanSource | undefined =
    sourceSha !== undefined && publishRunId !== undefined
      ? { sourceSha, publishRunId: Number(publishRunId) }
      : undefined
  const outcome = await runApproveStep({
    cwd: REPO_ROOT,
    dryRun: values['dry-run'],
    sourceBinding,
    yes: true,
    verifyLocalVersion: false,
  })
  logger.log(outcome.detail)
  if (outcome.status === 'blocked' || outcome.status === 'failed') {
    process.exitCode = 1
  }
}

export async function runNpmPublish(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'dry-run': { default: false, type: 'boolean' },
      'release-as': { type: 'string' },
      tag: { default: 'latest', type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  const dryRun = values['dry-run']
  const publishContext = await resolveNpmDispatchPublishContext({
    cwd: REPO_ROOT,
  })
  const dispatch = buildPublishDispatch(
    values.tag,
    values['release-as'],
    publishContext,
  )
  if (!dryRun) {
    assertGhAuth({ fix: GH_LOGIN_FIX, flow: 'publish:npm' })
  }
  await withPublishGhScope({ dryRun }, async () => {
    process.exitCode = await runWorkflowDispatch(dispatch, { dryRun })
  })
}

export async function runNpmStaged(): Promise<void> {
  parseArgs({
    args: getScriptArgs(),
    options: {},
    allowPositionals: false,
    strict: true,
  })
  await runPublishStatus()
}
