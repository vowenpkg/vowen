import crypto from 'node:crypto'

export interface CiFixFollowupRouteConfig {
  readonly repository: string
  readonly sourceBranch: string
  readonly defaultBranch: string
  readonly batchId: string
  readonly generation: number
  readonly writeRole: 'pr-branch' | 'release'
}

export interface CiFixFollowupRoute {
  readonly base: string
  readonly head: string
  readonly route: 'pr'
}

export interface CiFixFollowupPrObservation {
  readonly expectedBase: string
  readonly expectedHead: string
  readonly repository: string
  readonly actualBase: string
  readonly actualHead: string
  readonly actualRepository: string
  readonly owned: boolean
  readonly status: 'open' | 'merged' | 'closed'
  readonly expectedBranchSha: string
  readonly actualBranchSha: string
  readonly humanChanged: boolean
}

export type CiFixFollowupPrDecision = 'reuse' | 'conflict' | 'retire'

function isValidGitBranchName(branch: string): boolean {
  if (
    branch.length === 0 ||
    branch.startsWith('-') ||
    branch === 'HEAD' ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('//') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    branch.includes('\\') ||
    branch.includes('[') ||
    branch.includes(']') ||
    // Git refs reject control/space and these punctuation characters.
    /[\x00-\x20\x7f ~^:?*]/u.test(branch)
  ) {
    return false
  }
  return branch
    .split('/')
    .every(
      component =>
        component.length > 0 &&
        !component.startsWith('.') &&
        !component.endsWith('.lock') &&
        !component.endsWith('.'),
    )
}

function assertIdentity(value: string, label: string): void {
  if (value.trim().length === 0 || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new Error(`CI follow-up route requires a nonempty ${label}.`)
  }
}

export function createCiFixFollowupRoute(
  config: CiFixFollowupRouteConfig,
): CiFixFollowupRoute {
  assertIdentity(config.repository, 'repository')
  assertIdentity(config.sourceBranch, 'source branch')
  assertIdentity(config.defaultBranch, 'default branch')
  assertIdentity(config.batchId, 'batch ID')
  if (!Number.isSafeInteger(config.generation) || config.generation < 1) {
    throw new Error(
      'CI follow-up route requires a positive integer generation.',
    )
  }
  if (config.writeRole !== 'pr-branch') {
    throw new Error('CI follow-up route requires the pr-branch write role.')
  }
  if (
    !isValidGitBranchName(config.sourceBranch) ||
    !isValidGitBranchName(config.defaultBranch)
  ) {
    throw new Error(
      'CI follow-up route requires valid source and default branch names.',
    )
  }

  const identity = JSON.stringify([
    config.repository,
    config.sourceBranch,
    config.batchId,
  ])
  const digest = crypto
    .createHash('sha256')
    .update(identity)
    .digest('hex')
    .slice(0, 16)
  const head = `ci-fix/followup-${digest}-${config.generation}`
  if (!isValidGitBranchName(head) || head === config.sourceBranch) {
    throw new Error(
      'CI follow-up route produced an invalid or self-targeting branch.',
    )
  }
  return { base: config.sourceBranch, head, route: 'pr' }
}

export function decideCiFixFollowupPrReuse(
  observation: CiFixFollowupPrObservation,
): CiFixFollowupPrDecision {
  if (!matchesCiFixFollowupPrIdentity(observation)) {
    return 'conflict'
  }
  if (observation.status === 'closed' || observation.status === 'merged') {
    return 'retire'
  }
  if (
    observation.status !== 'open' ||
    observation.humanChanged ||
    !/^[a-f0-9]{40}$/u.test(observation.expectedBranchSha) ||
    !/^[a-f0-9]{40}$/u.test(observation.actualBranchSha) ||
    observation.actualBranchSha !== observation.expectedBranchSha
  ) {
    return 'conflict'
  }
  return 'reuse'
}

function matchesCiFixFollowupPrIdentity(
  observation: CiFixFollowupPrObservation,
): boolean {
  return (
    observation.owned &&
    observation.repository.trim().length > 0 &&
    isValidGitBranchName(observation.expectedBase) &&
    isValidGitBranchName(observation.expectedHead) &&
    observation.actualBase === observation.expectedBase &&
    observation.actualHead === observation.expectedHead &&
    observation.actualRepository === observation.repository
  )
}
