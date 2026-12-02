#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { readRepositoryHistoryPolicy } from './context.mts'
import { planRepositoryHistory } from './plan.mts'
import { collectHistoryEvidence } from './read.mts'
import { probeMemberReleaseSources } from '../../release/member-probe.mts'
import type { HistoryPlanInput } from './plan.mts'

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Preview vowen history changes with verified release tags and an admin-status warning.',
  help: 'Usage: pnpm run git:history --dry-run [--repo-root <path>] [--stage-size <count>] [--json]',
  json: 'result',
}

type ActiveHistoryPolicy = Exclude<
  ReturnType<typeof readRepositoryHistoryPolicy>['policy'],
  { readonly mode: 'none' }
>

interface ReleasePlanContext {
  readonly mode: HistoryPlanInput['mode']
  readonly policy: ActiveHistoryPolicy
  readonly releaseSourceShas: string[]
  readonly failure?:
    | { readonly reason: string; readonly release: unknown }
    | undefined
}

async function resolveReleasePlanContext(
  policy: ActiveHistoryPolicy,
  repository: ReturnType<typeof readRepositoryHistoryPolicy>['repository'],
): Promise<ReleasePlanContext> {
  let mode = policy.mode
  let resolvedPolicy = policy
  let releaseSourceShas: string[] = []
  if (
    !repository?.publishes?.some(
      publish => publish === 'cargo' || publish === 'js',
    )
  ) {
    return { mode, policy: resolvedPolicy, releaseSourceShas }
  }
  const release = await probeMemberReleaseSources(repository)
  if (release.verdict === 'unverified') {
    const reason =
      'Package release state cannot be verified; refusing a history plan. ' +
      (release.reason ?? '')
    return {
      mode,
      policy: resolvedPolicy,
      releaseSourceShas,
      failure: { reason: reason.trim(), release },
    }
  }
  releaseSourceShas = [...release.sourceShas]
  if (releaseSourceShas.length > 0) {
    mode = 'consolidate'
    resolvedPolicy = {
      mode,
      reason: 'A published package source SHA requires logical consolidation.',
    }
  }
  return { mode, policy: resolvedPolicy, releaseSourceShas }
}

function historyPlanSummary(
  plan: ReturnType<typeof planRepositoryHistory>,
  mode: HistoryPlanInput['mode'],
): string {
  if (plan.reason) {
    return plan.reason + '\n'
  }
  const commits = plan.stages.reduce(
    (count, stage) => count + stage.commits.length,
    0,
  )
  const stages = plan.stages
    .map(
      (stage, index) =>
        `  ${index + 1}. ${stage.base}..${stage.tip}: ${stage.commits.length} commits into ${stage.groups.length} group(s)`,
    )
    .join('\n')
  return `${mode}: ${commits} commits across ${plan.stages.length} stage(s) and ${plan.groups.length} signed commit group(s).\n${stages}\n`
}

export async function main() {
  const { values } = parseArgs({
    args: getScriptArgs(),
    strict: true,
    options: {
      'dry-run': { type: 'boolean' },
      'repo-root': { type: 'string' },
      'stage-size': { type: 'string' },
    },
  })
  if (!values['dry-run']) {
    throw new Error('History preview requires --dry-run.')
  }
  const repoRoot = path.resolve(values['repo-root'] ?? REPO_ROOT)
  const context = readRepositoryHistoryPolicy(repoRoot, { refresh: true })
  const repositorySlug = context.access?.repository ?? context.repositorySlug
  const branch = context.access?.branch ?? context.branch
  const warnings: string[] = []
  if (context.access?.admin !== true) {
    warnings.push(
      'Repository admin access was not confirmed. This preview does not authorize a history rewrite or push.',
    )
    writeScriptStdout('Warning: ' + warnings[0] + '\n')
  }
  if (context.policy.mode === 'none' || !repositorySlug || !branch) {
    writeScriptStdout(context.policy.reason + '\n')
    return {
      __proto__: null,
      exitCode: 1,
      data: { policy: context.policy, warnings },
    }
  }
  const evidence = await collectHistoryEvidence({
    repoRoot,
    repository: repositorySlug,
    branch,
  })
  const releaseContext = await resolveReleasePlanContext(
    context.policy,
    context.repository,
  )
  if (releaseContext.failure) {
    writeScriptStdout(releaseContext.failure.reason + '\n')
    return {
      __proto__: null,
      exitCode: 1,
      data: {
        policy: releaseContext.policy,
        release: releaseContext.failure.release,
        reason: releaseContext.failure.reason,
      },
    }
  }
  const plan = planRepositoryHistory({
    ...evidence,
    mode: releaseContext.mode,
    releaseSourceShas: releaseContext.releaseSourceShas,
    ...(values['stage-size'] === undefined
      ? {}
      : { maxStageCommits: Number(values['stage-size']) }),
  })
  writeScriptStdout(historyPlanSummary(plan, releaseContext.mode))
  return {
    __proto__: null,
    exitCode: 0,
    data: {
      repository: repositorySlug,
      branch,
      policy: releaseContext.policy,
      releaseSourceShas: releaseContext.releaseSourceShas,
      maxStageCommits: Number(values['stage-size'] ?? 15),
      plan,
      warnings,
    },
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
