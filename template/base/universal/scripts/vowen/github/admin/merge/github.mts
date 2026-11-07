import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { readAdminPushRepository } from '../push/github.mts'
import type { AdminPushDestination } from '../push/git.mts'
import { parseCheckOutput } from './model.mts'
import { classifyMergeReceipt } from './model.mts'
import type {
  MergeReceiptClassification,
  PullRequestState,
  RequiredCheck,
} from './model.mts'
import type { AdminMergeRecoveryRecord } from '../../../state/db.mts'

function runGh(args: readonly string[]): string {
  const result = spawnSync('gh', [...args], {
    encoding: 'utf8',
    env: { ...safeProcessEnv(), GH_PROMPT_DISABLED: '1' },
  })
  if (result.status !== 0) {
    throw new Error(
      `GitHub read failed. Saw: ${String(result.stderr ?? '').trim() || `gh exit ${result.status ?? 1}`}. Fix: resolve GitHub access and retry.`,
    )
  }
  return String(result.stdout ?? '').trim()
}

function readJson(args: readonly string[]): unknown {
  const output = runGh(['api', ...args])
  try {
    return JSON.parse(output)
  } catch {
    throw new Error('GitHub returned invalid JSON for an admin merge read.')
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error('GitHub returned an invalid admin merge record.')
  }
  return value
}

export function readPullRequest(
  destination: AdminPushDestination,
  number: number,
): PullRequestState {
  const raw = asRecord(
    readJson([
      `repos/${destination.owner}/${destination.repo}/pulls/${number}`,
    ]),
  )
  const base = asRecord(raw['base'])
  const baseRepo = asRecord(base['repo'])
  const head = asRecord(raw['head'])
  const mergeCommitSha = raw['merge_commit_sha']
  return {
    baseRef: typeof base['ref'] === 'string' ? base['ref'] : '',
    baseSha: typeof base['sha'] === 'string' ? base['sha'] : '',
    baseRepo:
      typeof baseRepo['full_name'] === 'string' ? baseRepo['full_name'] : '',
    draft: raw['draft'] === true,
    headSha: typeof head['sha'] === 'string' ? head['sha'] : '',
    headRef: typeof head['ref'] === 'string' ? head['ref'] : '',
    mergeable:
      raw['mergeable'] === true || raw['mergeable'] === false
        ? raw['mergeable']
        : undefined,
    merged: raw['merged'] === true,
    mergeCommitSha:
      typeof mergeCommitSha === 'string' ? mergeCommitSha : undefined,
    number: typeof raw['number'] === 'number' ? raw['number'] : 0,
    state: typeof raw['state'] === 'string' ? raw['state'] : '',
  }
}

export function resolveAdminMergeDelivery(
  destination: AdminPushDestination,
  record: AdminMergeRecoveryRecord,
): MergeReceiptClassification {
  try {
    return classifyMergeReceipt(readPullRequest(destination, record.pr), record)
  } catch {
    return classifyMergeReceipt(undefined, record)
  }
}

export function verifyAdmin(destination: AdminPushDestination): string {
  const repository = readAdminPushRepository(destination)
  if (!repository.admin) {
    throw new Error(
      'The authenticated GitHub account lacks live repository admin permission.',
    )
  }
  return repository.branch
}

export function readVerifiedCommit(
  destination: AdminPushDestination,
  sha: string,
): { readonly sha: string; readonly verified: boolean } {
  const commit = asRecord(
    readJson([`repos/${destination.owner}/${destination.repo}/commits/${sha}`]),
  )
  const verification = asRecord(asRecord(commit['commit'])['verification'])
  return {
    sha: typeof commit['sha'] === 'string' ? commit['sha'] : '',
    verified: verification['verified'] === true,
  }
}

export function readPullRequestChecks(
  destination: AdminPushDestination,
  number: number,
): RequiredCheck[] {
  return parseCheckOutput(
    runGh([
      'pr',
      'checks',
      String(number),
      '--repo',
      `${destination.owner}/${destination.repo}`,
      '--json',
      'name,state,bucket,workflow,link',
    ]),
  )
}

export function mergePullRequest(
  destination: AdminPushDestination,
  number: number,
  expectedSource: string,
): void {
  runGh([
    'pr',
    'merge',
    String(number),
    '--repo',
    `${destination.owner}/${destination.repo}`,
    '--squash',
    '--admin',
    '--match-head-commit',
    expectedSource,
  ])
}

export function repositoryName(destination: AdminPushDestination): string {
  return `${destination.owner}/${destination.repo}`
}
