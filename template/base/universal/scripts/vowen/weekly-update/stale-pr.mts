import process from 'node:process'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../paths.mts'
import { WEEKLY_UPDATE_BRANCH } from './delivery-policy.mts'
import { prAuthorIsBot, prLabelNames } from './superseded-cli.mts'
import { REQUIRED_LABELS } from './superseded.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'

export type WeeklyUpdateGhJson = (args: readonly string[]) => Promise<unknown>

export interface StaleWeeklyUpdatePrOptions {
  ghJson?: WeeklyUpdateGhJson | undefined
  warn?: ((message: string) => void) | undefined
}

export async function runWeeklyUpdateGhJson(
  args: readonly string[],
): Promise<unknown> {
  const result = await spawn('gh', [...args], {
    cwd: REPO_ROOT,
    shell: isWin32(),
    stdioString: true,
  })
  return JSON.parse(String(result.stdout ?? '')) as unknown
}

export function warnWeeklyUpdateStalePr(message: string): void {
  process.stderr.write(`[weekly-update] stale PR check: ${message}\n`)
}

function weeklyUpdateRepository(
  value: unknown,
): { defaultBranch: string; nameWithOwner: string } | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const metadata = value as Record<string, unknown>
  const nameWithOwner = metadata['nameWithOwner']
  const defaultBranchRef = metadata['defaultBranchRef']
  const defaultBranch =
    typeof defaultBranchRef === 'object' && defaultBranchRef !== null
      ? (defaultBranchRef as Record<string, unknown>)['name']
      : undefined
  return typeof nameWithOwner === 'string' &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(nameWithOwner) &&
    typeof defaultBranch === 'string' &&
    defaultBranch
    ? { defaultBranch, nameWithOwner }
    : undefined
}

function ownedWeeklyUpdatePr(value: unknown, defaultBranch: string): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const pr = value as Record<string, unknown>
  const labels = prLabelNames(pr['labels'])
  return (
    pr['headRefName'] === WEEKLY_UPDATE_BRANCH &&
    pr['baseRefName'] === defaultBranch &&
    pr['isCrossRepository'] === false &&
    prAuthorIsBot(pr['author']) &&
    REQUIRED_LABELS.every(label => labels.includes(label))
  )
}

export async function staleWeeklyUpdatePr(
  options: StaleWeeklyUpdatePrOptions = {},
): Promise<boolean> {
  const ghJson = options.ghJson ?? runWeeklyUpdateGhJson
  const warn = options.warn ?? warnWeeklyUpdateStalePr
  try {
    const metadata = await ghJson([
      'repo',
      'view',
      '--json',
      'nameWithOwner,defaultBranchRef',
    ])
    const repository = weeklyUpdateRepository(metadata)
    if (!repository) {
      warn(
        'Repository metadata was malformed. Fix: retry weekly-update when GitHub is available.',
      )
      return false
    }
    const { defaultBranch, nameWithOwner } = repository

    const payload = await ghJson([
      'pr',
      'list',
      '--repo',
      nameWithOwner,
      '--state',
      'open',
      '--head',
      WEEKLY_UPDATE_BRANCH,
      '--json',
      'author,baseRefName,headRefName,headRefOid,isCrossRepository,labels',
    ])
    if (!Array.isArray(payload)) {
      warn(
        'Pull request data was malformed. Fix: retry weekly-update when GitHub is available.',
      )
      return false
    }
    const owned = payload.filter(item =>
      ownedWeeklyUpdatePr(item, defaultBranch),
    )
    if (owned.length === 0) {
      return false
    }
    if (owned.length !== 1) {
      warn(
        'Multiple owned rolling pull requests matched. Fix: resolve the duplicate PRs, then retry weekly-update.',
      )
      return false
    }
    const headSha = (owned[0] as Record<string, unknown>)['headRefOid']
    if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/iu.test(headSha)) {
      warn(
        'The rolling pull request head SHA was malformed. Fix: retry weekly-update when GitHub is available.',
      )
      return false
    }

    const comparison = await ghJson([
      'api',
      `repos/${nameWithOwner}/compare/${encodeURIComponent(defaultBranch)}...${headSha}`,
    ])
    if (typeof comparison !== 'object' || comparison === null) {
      warn(
        'The branch comparison was malformed. Fix: retry weekly-update when GitHub is available.',
      )
      return false
    }
    const behindBy = (comparison as Record<string, unknown>)['behind_by']
    if (!Number.isSafeInteger(behindBy) || (behindBy as number) < 0) {
      warn(
        'The branch comparison count was malformed. Fix: retry weekly-update when GitHub is available.',
      )
      return false
    }
    return (behindBy as number) > 0
  } catch (error) {
    warn(
      `GitHub data was unavailable (${errorMessage(error)}). Fix: retry weekly-update when GitHub is available.`,
    )
    return false
  }
}
