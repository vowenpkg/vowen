import {
  hasRepositoryAdminBypass,
  parseRulesetSnapshot,
} from '../../../grant-ruleset-bypass/ruleset-model.mts'

import type { AsyncAdminPushGithubOptions, GhApiResponse } from './github.mts'

const MANAGED_RULESET_NAME = 'vowen-main-protection'

interface EnterpriseRulesetEvidence {
  readonly enforcement: string
  readonly name: string
  readonly source_type: string
  readonly target: string
}

function isCompleteRulesetPage(
  response: GhApiResponse,
  payload: unknown,
): payload is unknown[] {
  return (
    Array.isArray(payload) &&
    payload.length < 100 &&
    !/rel="next"/u.test(response.headers['link'] ?? '')
  )
}

function isEnterpriseRulesetEvidence(
  entry: unknown,
): entry is EnterpriseRulesetEvidence {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'name' in entry &&
    typeof entry.name === 'string' &&
    'target' in entry &&
    typeof entry.target === 'string' &&
    'enforcement' in entry &&
    typeof entry.enforcement === 'string' &&
    ['active', 'disabled', 'evaluate'].includes(entry.enforcement) &&
    'source_type' in entry &&
    typeof entry.source_type === 'string' &&
    ['Repository', 'Organization', 'Enterprise'].includes(entry.source_type)
  )
}

function isActiveEnterpriseBranchRuleset(
  entry: EnterpriseRulesetEvidence,
): boolean {
  return (
    entry.source_type === 'Enterprise' &&
    entry.target === 'branch' &&
    entry.enforcement === 'active'
  )
}

export function readAdminPushEnterpriseExemptions(response: GhApiResponse): {
  audit: boolean
  review: boolean
} {
  const payload: unknown = JSON.parse(response.body)
  if (!isCompleteRulesetPage(response, payload)) {
    throw new Error(
      'Incomplete ruleset evidence. Where: admin push. Saw an invalid or paginated list; wanted all applicable repository rulesets. Fix: inspect the full ruleset listing before delivery.',
    )
  }
  let audit = false
  let review = false
  for (const entry of payload) {
    if (!isEnterpriseRulesetEvidence(entry)) {
      throw new Error(
        'Invalid ruleset evidence. Where: admin push. Saw malformed rule metadata; wanted named rules with source, target, and enforcement. Fix: inspect the GitHub ruleset response before delivery.',
      )
    }
    if (!isActiveEnterpriseBranchRuleset(entry)) {
      continue
    }
    audit ||=
      entry.name ===
      'Audit GHA Workflows - add disable-github-actions-security to disable'
    review ||=
      entry.name ===
      'Require PRs + reviews + audit GHA workflows - add doesnt-touch-customers to disable'
  }
  return { audit, review }
}

export interface VerifyAdminPushProtectionOptions {
  prefetchedList?: GhApiResponse | undefined
  github?: AsyncAdminPushGithubOptions | undefined
}

type RunRulesetApi = (
  args: readonly string[],
  options?: AsyncAdminPushGithubOptions | undefined,
) => Promise<GhApiResponse>

export async function verifyAdminPushProtection(
  config: { host: string; owner: string; repo: string; branch: string },
  runApi: RunRulesetApi,
  options?: VerifyAdminPushProtectionOptions | undefined,
): Promise<void> {
  const opts = {
    __proto__: null,
    ...options,
  } as VerifyAdminPushProtectionOptions
  const endpoint = `repos/${config.owner}/${config.repo}`
  const list =
    opts.prefetchedList ??
    (await readAdminPushRulesetList(config, runApi, opts.github))
  const payload = parseRulesetList(list.body, config)
  const managedId = findUniqueManagedRulesetId(payload)
  if (managedId === undefined) {
    throw new Error(
      `Could not verify admin bypass. Where: ${config.owner}/${config.repo}. Saw: vowen-main-protection is missing. Fix: run main-branch-rules-are-enforced --fix before using temporary exemptions.`,
    )
  }
  const detailArgs = [
    'api',
    '--include',
    '--hostname',
    config.host,
    `${endpoint}/rulesets/${managedId}`,
    '--method',
    'GET',
  ]
  const detail = await runApi(detailArgs, opts.github)
  verifyManagedProtection(config, managedId, detail.body)
}

export async function readAdminPushRulesetList(
  config: { host: string; owner: string; repo: string },
  runApi: RunRulesetApi,
  options?: AsyncAdminPushGithubOptions | undefined,
): Promise<GhApiResponse> {
  const endpoint = `repos/${config.owner}/${config.repo}`
  return runApi(
    [
      'api',
      '--include',
      '--hostname',
      config.host,
      `${endpoint}/rulesets`,
      '--method',
      'GET',
      '-F',
      'per_page=100',
      '-F',
      'includes_parents=true',
    ],
    options,
  )
}

function verifyManagedProtection(
  config: { owner: string; repo: string; branch: string },
  managedId: number,
  body: string,
): void {
  const snapshot = parseRulesetSnapshot(body)
  if (
    snapshot === undefined ||
    snapshot.id !== managedId ||
    snapshot.name !== MANAGED_RULESET_NAME
  ) {
    throw new Error(
      `Could not verify required PR protection. Where: ${config.owner}/${config.repo}:${config.branch}. Saw: vowen-main-protection details were unreadable. Fix: converge vowen-main-protection and retry.`,
    )
  }
  if (!hasActiveDefaultBranchPullRequestRule(snapshot)) {
    throw new Error(
      `Managed PR ruleset is not active with one approval on the default branch. Where: ${config.owner}/${config.repo}. Saw: vowen-main-protection did not match its canonical rule shape. Fix: converge the managed ruleset before using temporary exemptions.`,
    )
  }
  if (
    snapshot.bypassActors.length !== 1 ||
    !hasRepositoryAdminBypass(snapshot.bypassActors)
  ) {
    throw new Error(
      `Admin-only bypass is not effective. Where: ${config.owner}/${config.repo}. Saw: vowen-main-protection lacks RepositoryRole Admin Always. Fix: converge the managed ruleset before using temporary exemptions.`,
    )
  }
}

function parseRulesetList(
  body: string,
  config: { owner: string; repo: string; branch: string },
): unknown[] {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Error(
      `Could not verify required PR protection. Where: ${config.owner}/${config.repo}:${config.branch}. Saw: invalid ruleset-list JSON. Fix: converge vowen-main-protection and retry.`,
    )
  }
  if (!Array.isArray(payload)) {
    throw new Error(
      `Could not verify required PR protection. Where: ${config.owner}/${config.repo}:${config.branch}. Saw: ruleset listing was not an array. Fix: converge vowen-main-protection and retry.`,
    )
  }
  return payload
}

function findUniqueManagedRulesetId(
  payload: readonly unknown[],
): number | undefined {
  let id: number | undefined
  for (const item of payload) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    if (
      Reflect.get(item, 'name') === MANAGED_RULESET_NAME &&
      Reflect.get(item, 'source_type') === 'Repository'
    ) {
      const candidateId = Reflect.get(item, 'id')
      if (
        typeof candidateId !== 'number' ||
        !Number.isSafeInteger(candidateId) ||
        candidateId <= 0 ||
        id !== undefined
      ) {
        return undefined
      }
      id = candidateId
    }
  }
  return id
}

function hasActiveDefaultBranchPullRequestRule(
  snapshot: NonNullable<ReturnType<typeof parseRulesetSnapshot>>,
): boolean {
  const branchCondition = Reflect.get(snapshot, 'conditions')
  const refName =
    typeof branchCondition === 'object' && branchCondition !== null
      ? Reflect.get(branchCondition, 'ref_name')
      : undefined
  const include =
    typeof refName === 'object' && refName !== null
      ? Reflect.get(refName, 'include')
      : undefined
  const exclude =
    typeof refName === 'object' && refName !== null
      ? Reflect.get(refName, 'exclude')
      : undefined
  const rules = Reflect.get(snapshot, 'rules')
  return (
    snapshot.enforcement === 'active' &&
    snapshot.target === 'branch' &&
    snapshot.name === MANAGED_RULESET_NAME &&
    Array.isArray(include) &&
    include.includes('~DEFAULT_BRANCH') &&
    Array.isArray(exclude) &&
    exclude.length === 0 &&
    hasOneApprovalPullRequestRule(rules)
  )
}

function hasOneApprovalPullRequestRule(rules: unknown): boolean {
  return (
    Array.isArray(rules) &&
    rules.some(rule => {
      if (
        typeof rule !== 'object' ||
        rule === null ||
        Reflect.get(rule, 'type') !== 'pull_request'
      ) {
        return false
      }
      const parameters = Reflect.get(rule, 'parameters')
      return (
        typeof parameters === 'object' &&
        parameters !== null &&
        Reflect.get(parameters, 'required_approving_review_count') === 1 &&
        Reflect.get(parameters, 'dismiss_stale_reviews_on_push') === false &&
        Reflect.get(parameters, 'require_last_push_approval') === false &&
        Reflect.get(parameters, 'require_code_owner_review') === false &&
        Reflect.get(parameters, 'required_review_thread_resolution') === true
      )
    })
  )
}
