#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { checkActionsLockCoverage } from '../workflow/actions-lock/coverage.mts'
import { parseActionsLock } from '../workflow/actions-lock/parse.mts'
import { isActionsCommitDigest } from '../workflow/actions-lock/refs.mts'
import { discoverWorkflowSources } from '../workflow/actions-lock/sources.mts'
import { projectWorkflowSources } from '../workflow/actions-lock/projection.mts'

const logger = getScriptLogger()
export const ACTIONS_LOCK_PATH = '.github/workflows/actions.lock'

export interface WorkflowLockCoverage {
  readonly coveredWorkflows: ReadonlySet<string>
  readonly findings: readonly string[]
  readonly lockPresent: boolean
}

export interface WorkflowLockCoverageDependencies {
  readonly discoverSources?: typeof discoverWorkflowSources | undefined
  readonly listWorkflowFiles?: typeof trackedWorkflowFiles | undefined
  readonly projectSources?: typeof projectWorkflowSources | undefined
}

export function trackedWorkflowFiles(repositoryRoot: string): string[] {
  const result = gitSync(['ls-files', '-z', '.github/workflows'], {
    cwd: repositoryRoot,
  })
  if (result.status !== 0) {
    throw new Error('could not read tracked workflow paths')
  }
  return String(result.stdout ?? '')
    .split('\0')
    .filter(file => file.endsWith('.yml') || file.endsWith('.yaml'))
    .toSorted()
}

export function checkWorkflowActionsLockCoverage(config: {
  readonly repositoryRoot: string
  readonly dependencies?: WorkflowLockCoverageDependencies | undefined
}): WorkflowLockCoverage {
  const { repositoryRoot } = config
  const options = { __proto__: null, ...config.dependencies }
  const existing = new Set(
    (options.listWorkflowFiles ?? trackedWorkflowFiles)(repositoryRoot),
  )
  const lockPath = path.join(repositoryRoot, ACTIONS_LOCK_PATH)
  if (!existsSync(lockPath)) {
    return {
      coveredWorkflows: new Set(),
      findings:
        existing.size > 0
          ? [
              `${ACTIONS_LOCK_PATH}: required for every workflow, including inline-only workflows; run gh actions-lock`,
            ]
          : [],
      lockPresent: false,
    }
  }

  let lock
  try {
    lock = parseActionsLock(readFileSync(lockPath, 'utf8'), 'github.com')
  } catch (error) {
    return {
      coveredWorkflows: new Set(),
      findings: [`${ACTIONS_LOCK_PATH}: invalid lock: ${String(error)}`],
      lockPresent: true,
    }
  }

  const coveredWorkflows = new Set<string>()
  const findings: string[] = []
  for (const workflowPath of existing) {
    if (!lock.workflows.has(workflowPath)) {
      findings.push(
        `${workflowPath}: missing from actions.lock; run gh actions-lock`,
      )
    }
  }
  for (const workflowPath of lock.workflows.keys()) {
    if (!existing.has(workflowPath)) {
      findings.push(
        `${workflowPath}: actions.lock names a workflow that is not tracked`,
      )
      continue
    }
    const workflowResult = checkOnboardedWorkflow(
      repositoryRoot,
      lock,
      workflowPath,
      options,
    )
    findings.push(...workflowResult.findings)
    if (workflowResult.covered) {
      coveredWorkflows.add(workflowPath)
    }
  }
  return { coveredWorkflows, findings: findings.toSorted(), lockPresent: true }
}

function checkOnboardedWorkflow(
  repositoryRoot: string,
  lock: ReturnType<typeof parseActionsLock>,
  workflowPath: string,
  dependencies: WorkflowLockCoverageDependencies,
): { readonly covered: boolean; readonly findings: readonly string[] } {
  let sources
  try {
    sources = (dependencies.discoverSources ?? discoverWorkflowSources)(
      repositoryRoot,
      workflowPath,
    ).sources
  } catch (error) {
    return {
      covered: false,
      findings: [
        `${workflowPath}: could not read action sources: ${String(error)}`,
      ],
    }
  }
  const findings = [
    ...findSourceCoverageProblems(lock, workflowPath, sources),
    ...findProjectionProblems(
      lock,
      workflowPath,
      sources,
      dependencies.projectSources ?? projectWorkflowSources,
    ),
  ]
  return { covered: findings.length === 0, findings }
}

function findSourceCoverageProblems(
  lock: ReturnType<typeof parseActionsLock>,
  workflowPath: string,
  sources: ReturnType<typeof discoverWorkflowSources>['sources'],
): string[] {
  const sourceGroups = new Map<string, string[]>()
  for (const source of sources) {
    const references = sourceGroups.get(source.workflowPath) ?? []
    references.push(source.raw)
    sourceGroups.set(source.workflowPath, references)
  }
  const contexts =
    sourceGroups.size > 0 ? sourceGroups : new Map([[workflowPath, []]])
  const findings: string[] = []
  for (const [contextPath, references] of contexts) {
    if (!lock.workflows.has(contextPath)) {
      continue
    }
    const result = checkActionsLockCoverage(lock, contextPath, references)
    if (!result.covered) {
      findings.push(
        `${contextPath}: ${result.error ?? `actions.lock does not cover ${result.missing.join(', ')}`}`,
      )
    }
  }
  return findings
}

function findProjectionProblems(
  lock: ReturnType<typeof parseActionsLock>,
  workflowPath: string,
  sources: ReturnType<typeof discoverWorkflowSources>['sources'],
  projectSources: typeof projectWorkflowSources,
): string[] {
  const findings: string[] = []
  const projected = projectSources(lock, workflowPath, sources)
  for (const source of projected) {
    if (source.error) {
      findings.push(`${source.sourcePath}: ${source.error}`)
    } else if (
      (source.reference.kind === 'external-action' ||
        source.reference.kind === 'reusable-workflow') &&
      (!source.commit || !isActionsCommitDigest(source.commit))
    ) {
      findings.push(
        `${source.sourcePath}: ${source.raw} does not project to a full commit digest`,
      )
    }
  }
  return findings
}

export function main(): void {
  const result = checkWorkflowActionsLockCoverage({ repositoryRoot: REPO_ROOT })
  for (const finding of result.findings) {
    logger.fail(finding)
  }
  if (result.findings.length > 0) {
    logger.error('')
    logger.error(`${result.findings.length} actions.lock coverage finding(s).`)
    process.exitCode = 1
    return
  }
  logger.log(
    result.lockPresent
      ? `actions.lock coverage is valid for ${result.coveredWorkflows.size} tracked workflow(s).`
      : 'No tracked workflows require actions.lock.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks offline coverage and exact SHA projection for actions.lock workflows',
  help: `Usage: node .vowen/scripts/check/workflow-actions-are-locked.mts

Requires .github/workflows/actions.lock for every tracked workflow, including
inline-only workflows, and checks coverage without network access.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
