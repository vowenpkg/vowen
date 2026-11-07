#!/usr/bin/env node

import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { getScriptLogger } from '../process/script-output.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  ACTIONS_LOCK_PATH,
  trackedWorkflowFiles,
} from './workflow-actions-are-locked.mts'
import { parseActionsLock } from '../workflow/actions-lock/parse.mts'
import { discoverWorkflowSources } from '../workflow/actions-lock/sources.mts'
import {
  createActionsLockGitHubReader,
  verifyActionsLock,
} from '../workflow/actions-lock/verification.mts'

const logger = getScriptLogger()

export interface WorkflowActionsLockProvenanceDependencies {
  readonly discoverSources?: typeof discoverWorkflowSources | undefined
  readonly getRevision?: ((repositoryRoot: string) => string) | undefined
  readonly getToken?: (() => string | undefined) | undefined
  readonly listWorkflowFiles?:
    | ((repositoryRoot: string) => string[])
    | undefined
  readonly verify?:
    | ((workflowPaths: readonly string[]) => Promise<number>)
    | undefined
}

export interface WorkflowActionsLockProvenanceResult {
  readonly exitCode: number
  readonly verifiedWorkflows: readonly string[]
  readonly skipped: boolean
}

interface ProvenanceInputs {
  readonly fingerprint: string
  readonly lockPresent: boolean
  readonly workflowPaths: readonly string[]
  readonly trackedWorkflowPaths: readonly string[]
}

function readRevision(repositoryRoot: string): string {
  const result = gitSync(['rev-parse', '--verify', 'HEAD'], {
    cwd: repositoryRoot,
  })
  if (result.status !== 0) {
    throw new Error('could not read the repository revision')
  }
  return String(result.stdout ?? '').trim()
}

function collectProvenanceInputs(config: {
  readonly discoverSources: typeof discoverWorkflowSources
  readonly getRevision: (repositoryRoot: string) => string
  readonly listWorkflowFiles: (repositoryRoot: string) => string[]
  readonly repositoryRoot: string
}): ProvenanceInputs {
  const { repositoryRoot } = config
  const lockPath = path.join(repositoryRoot, ACTIONS_LOCK_PATH)
  if (!existsSync(lockPath)) {
    return {
      fingerprint: '',
      lockPresent: false,
      trackedWorkflowPaths: [],
      workflowPaths: [],
    }
  }
  const lockBytes = readFileSync(lockPath)
  const lock = parseActionsLock(lockBytes.toString('utf8'), 'github.com')
  const trackedWorkflowPaths = config
    .listWorkflowFiles(repositoryRoot)
    .toSorted()
  const existing = new Set(trackedWorkflowPaths)
  const workflowPaths = [...lock.workflows.keys()]
    .filter(workflowPath => existing.has(workflowPath))
    .toSorted()
  const inputPaths = new Set<string>([ACTIONS_LOCK_PATH])
  for (let i = 0, { length } = workflowPaths; i < length; i += 1) {
    const workflowPath = workflowPaths[i]!
    const discovery = config.discoverSources(repositoryRoot, workflowPath)
    for (
      let j = 0, { length: inputLength } = discovery.inputPaths;
      j < inputLength;
      j += 1
    ) {
      inputPaths.add(discovery.inputPaths[j]!)
    }
  }
  const fingerprint = crypto.createHash('sha256')
  fingerprint.update(config.getRevision(repositoryRoot))
  fingerprint.update('\0')
  const orderedInputPaths = [...inputPaths].toSorted()
  for (let i = 0, { length } = orderedInputPaths; i < length; i += 1) {
    const inputPath = orderedInputPaths[i]!
    fingerprint.update(inputPath)
    fingerprint.update('\0')
    fingerprint.update(readFileSync(path.join(repositoryRoot, inputPath)))
    fingerprint.update('\0')
  }
  fingerprint.update(workflowPaths.join('\0'))
  fingerprint.update('\0')
  fingerprint.update(trackedWorkflowPaths.join('\0'))
  return {
    fingerprint: fingerprint.digest('hex'),
    lockPresent: true,
    trackedWorkflowPaths,
    workflowPaths,
  }
}

export async function verifyWorkflowActionsLockProvenance(config: {
  readonly dependencies?: WorkflowActionsLockProvenanceDependencies | undefined
  readonly repositoryRoot: string
}): Promise<WorkflowActionsLockProvenanceResult> {
  const dependencies = config.dependencies ?? {}
  const getRevision = dependencies.getRevision ?? readRevision
  const discoverSources =
    dependencies.discoverSources ?? discoverWorkflowSources
  const listWorkflowFiles =
    dependencies.listWorkflowFiles ?? trackedWorkflowFiles
  const inputs = collectProvenanceInputs({
    discoverSources,
    getRevision,
    listWorkflowFiles,
    repositoryRoot: config.repositoryRoot,
  })
  if (!inputs.lockPresent) {
    return { exitCode: 0, verifiedWorkflows: [], skipped: true }
  }
  if (inputs.workflowPaths.length === 0) {
    return { exitCode: 0, verifiedWorkflows: [], skipped: true }
  }
  const verification = await runProvenanceVerification(
    inputs.workflowPaths,
    dependencies,
    config.repositoryRoot,
  )
  const after = collectProvenanceInputs({
    discoverSources,
    getRevision,
    listWorkflowFiles,
    repositoryRoot: config.repositoryRoot,
  })
  if (
    !after.lockPresent ||
    after.fingerprint !== inputs.fingerprint ||
    after.workflowPaths.join('\0') !== inputs.workflowPaths.join('\0') ||
    after.trackedWorkflowPaths.join('\0') !==
      inputs.trackedWorkflowPaths.join('\0')
  ) {
    throw new Error(
      'Verification inputs changed during the network check. Where: actions.lock, tracked workflows, and local action sources. Saw different input bytes or revision; wanted the original snapshot. Fix: restore the inputs and rerun verification.',
    )
  }
  if (verification.error !== undefined) {
    throw verification.error
  }
  if (verification.exitCode !== 0) {
    throw new Error(
      `Official workflow provenance verification failed. Where: workflow:actions:lock:ci:remote. Saw exit code ${verification.exitCode}; wanted 0. Fix: inspect the gh-actions-lock report and refresh the lock only after reviewing upstream changes.`,
    )
  }
  return {
    exitCode: 0,
    verifiedWorkflows: inputs.workflowPaths,
    skipped: false,
  }
}

async function runProvenanceVerification(
  workflowPaths: readonly string[],
  dependencies: WorkflowActionsLockProvenanceDependencies,
  repositoryRoot: string,
): Promise<{ readonly error: unknown; readonly exitCode: number }> {
  const token = (dependencies.getToken ?? (() => getEnvValue('GH_TOKEN')))()
  if (!token?.trim()) {
    throw new Error(
      'GitHub token is required for provenance verification. Where: GH_TOKEN. Saw an empty token; wanted the read-only CI token. Fix: provide GH_TOKEN with contents:read permission.',
    )
  }
  const verify =
    dependencies.verify ??
    (async (paths: readonly string[]) => {
      const result = await verifyActionsLock({
        mode: 'ci:remote',
        repositoryRoot,
        workflowPaths: paths,
        reader: createActionsLockGitHubReader(token!),
      })
      return result.errors.length === 0 ? 0 : 1
    })
  try {
    return { error: undefined, exitCode: await verify(workflowPaths) }
  } catch (error) {
    return { error, exitCode: 2 }
  }
}

export async function main(): Promise<void> {
  const result = await verifyWorkflowActionsLockProvenance({
    repositoryRoot: REPO_ROOT,
  })
  logger.log(
    result.skipped
      ? 'No onboarded tracked workflow requires provenance verification.'
      : `Official provenance is current for ${result.verifiedWorkflows.length} workflow(s).`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies actions.lock provenance against GitHub without changing its inputs',
  help: `Usage: node scripts/vowen/check/workflow-actions-lock-provenance-is-verified.mts

Requires GH_TOKEN with contents:read permission. Verifies only tracked workflows
listed in .github/workflows/actions.lock and fails if an input byte changes.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
