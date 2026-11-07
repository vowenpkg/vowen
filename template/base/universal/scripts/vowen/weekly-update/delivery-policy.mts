import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../paths.mts'

export const WEEKLY_UPDATE_BRANCH = 'weekly-update'

function workflowFile(pathValue: string): boolean {
  const normalized = normalizePath(pathValue)
  return (
    normalized === '.github/workflows' ||
    normalized.startsWith('.github/workflows/')
  )
}

async function assertBranchName(branch: string): Promise<void> {
  const result = await spawn('git', ['check-ref-format', '--branch', branch], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
    throws: false,
  })
  if (result.code !== 0) {
    throw new Error(
      `Weekly update delivery blocked. Where: branch ref. Saw: ${branch || '<empty>'}; wanted a valid branch name. Fix: preserve the checkout and inspect the workflow input.`,
    )
  }
}

export async function assertWeeklyUpdateBranchWrite(config: {
  readonly branch: string
  readonly changedFiles: readonly string[]
  readonly currentBranch: string
  readonly defaultBranch: string
}): Promise<void> {
  await assertBranchName(config.branch)
  await assertBranchName(config.defaultBranch)
  if (
    config.branch !== WEEKLY_UPDATE_BRANCH ||
    config.currentBranch !== config.branch ||
    config.branch === config.defaultBranch
  ) {
    throw new Error(
      `Weekly update delivery blocked. Where: PR App branch write. Saw: ${config.branch}; wanted the owned non-default ref ${WEEKLY_UPDATE_BRANCH}. Fix: restore the weekly update branch before delivery.`,
    )
  }
  const workflows = config.changedFiles.filter(workflowFile)
  if (workflows.length > 0) {
    throw new Error(
      `Weekly update delivery blocked. Where: PR App branch write. Saw: workflow-file changes (${workflows.join(', ')}); wanted a code-only delta supported by the PR App. Fix: land the workflow changes through signed local main or the canonical cascade, then rerun the weekly update.`,
    )
  }
}

export async function weeklyUpdateCurrentBranch(): Promise<string> {
  const result = await spawn(
    'git',
    ['symbolic-ref', '--quiet', '--short', 'HEAD'],
    { cwd: REPO_ROOT, stdioString: true, throws: false },
  )
  const branch = String(result.stdout ?? '').trim()
  if (result.code !== 0 || !branch) {
    throw new Error(
      'Weekly update delivery blocked. Where: current branch. Saw: detached or unreadable HEAD; wanted the owned weekly-update branch. Fix: restore the weekly update checkout before delivery.',
    )
  }
  return branch
}

export async function assertWeeklyUpdateBranchDelete(config: {
  readonly branch: string
  readonly defaultBranch: string
  readonly owned: boolean
}): Promise<void> {
  await assertBranchName(config.branch)
  await assertBranchName(config.defaultBranch)
  if (!config.owned || config.branch === config.defaultBranch) {
    throw new Error(
      `Weekly update deletion blocked. Where: PR App branch delete. Saw: ${config.branch}; wanted a proven owned non-default ref. Fix: keep the branch and verify its PR labels, bot author, and repository ownership.`,
    )
  }
}

function nulPaths(output: unknown): string[] {
  return String(output ?? '')
    .split('\0')
    .filter(Boolean)
}

export async function weeklyUpdateChangedFiles(
  baseRef: string,
): Promise<string[]> {
  const {
    0: { stdout: tracked },
    1: { stdout: untracked },
  } = await Promise.all([
    spawn('git', ['diff', '--name-only', '-z', baseRef, '--'], {
      cwd: REPO_ROOT,
      stdioString: true,
    }),
    spawn('git', ['ls-files', '--others', '--exclude-standard', '-z'], {
      cwd: REPO_ROOT,
      stdioString: true,
    }),
  ])
  return [...new Set([...nulPaths(tracked), ...nulPaths(untracked)])].toSorted()
}
