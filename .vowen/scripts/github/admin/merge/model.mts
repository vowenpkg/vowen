export interface AdminMergeArgv {
  readonly json: boolean
  readonly pr: number
  readonly repoRoot: string
  readonly expectedSource: string
}

export function parseAdminMergeArgv(
  argv: readonly string[],
  defaultRepoRoot: string,
): AdminMergeArgv {
  let repoRoot = defaultRepoRoot
  let json = false
  let pr: number | undefined
  let expectedSource: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (argument === '--json') {
      json = true
    } else if (argument === '--repo-root') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error('Pass a path after --repo-root.')
      }
      repoRoot = value
      index += 1
    } else if (argument === '--pr') {
      const value = argv[index + 1]
      const parsed = Number(value)
      if (
        !value ||
        !/^[1-9]\d*$/u.test(value) ||
        !Number.isSafeInteger(parsed)
      ) {
        throw new Error('Pass a positive PR number after --pr.')
      }
      pr = parsed
      index += 1
    } else if (argument === '--expected-source') {
      const value = argv[index + 1]
      if (!value || !/^[a-f\d]{40}$/iu.test(value)) {
        throw new Error('Pass a full 40-character SHA after --expected-source.')
      }
      expectedSource = value.toLowerCase()
      index += 1
    } else {
      throw new Error(`Unknown admin merge option: ${argument}`)
    }
  }
  if (pr === undefined || expectedSource === undefined) {
    throw new Error('Both --pr and --expected-source are required.')
  }
  return { json, pr, repoRoot, expectedSource }
}

export interface PullRequestState {
  readonly baseRef: string
  readonly baseSha: string
  readonly baseRepo: string
  readonly draft: boolean
  readonly headSha: string
  readonly headRef: string
  readonly mergeable: boolean | undefined
  readonly merged: boolean
  readonly mergeCommitSha: string | undefined
  readonly number: number
  readonly state: string
}

export function isEligibleAdminMerge(
  pull: PullRequestState,
  config: {
    readonly baseBranch: string
    readonly baseRepo: string
    readonly expectedSource: string
    readonly pr: number
  },
): boolean {
  return (
    pull.number === config.pr &&
    pull.baseRepo.toLowerCase() === config.baseRepo.toLowerCase() &&
    pull.baseRef === config.baseBranch &&
    pull.state === 'open' &&
    !pull.draft &&
    pull.headSha.toLowerCase() === config.expectedSource.toLowerCase() &&
    /^[a-f\d]{40}$/iu.test(pull.baseSha) &&
    pull.headRef.length > 0 &&
    pull.mergeable === true &&
    !pull.merged
  )
}

export interface RequiredCheck {
  readonly name: string
  readonly bucket: string
}

export function requiredChecksPassed(
  checks: readonly RequiredCheck[],
): boolean {
  return (
    checks.some(check => check.bucket === 'pass') &&
    checks.every(
      check => check.bucket === 'pass' || check.bucket === 'skipping',
    )
  )
}

export function parseCheckOutput(stdout: string): RequiredCheck[] {
  let payload: unknown
  try {
    payload = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!Array.isArray(payload)) {
    return []
  }
  const checks: RequiredCheck[] = []
  for (const value of payload) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return []
    }
    const name = Reflect.get(value, 'name')
    const bucket = Reflect.get(value, 'bucket')
    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      typeof bucket !== 'string'
    ) {
      return []
    }
    checks.push({ name, bucket })
  }
  return checks
}

export function sameMergeTuple(
  before: PullRequestState,
  after: PullRequestState,
): boolean {
  return (
    before.number === after.number &&
    before.baseRepo.toLowerCase() === after.baseRepo.toLowerCase() &&
    before.baseRef === after.baseRef &&
    before.baseSha.toLowerCase() === after.baseSha.toLowerCase() &&
    before.headSha.toLowerCase() === after.headSha.toLowerCase()
  )
}

export function hasVerifiedSignature(
  commit: { readonly sha: string; readonly verified: boolean },
  expectedSource: string,
): boolean {
  return (
    commit.sha.toLowerCase() === expectedSource.toLowerCase() && commit.verified
  )
}

export function isMergeReceipt(
  pull: PullRequestState,
  expectedSource: string,
): boolean {
  return (
    pull.merged &&
    pull.headSha.toLowerCase() === expectedSource.toLowerCase() &&
    pull.mergeCommitSha !== undefined &&
    /^[a-f\d]{40}$/iu.test(pull.mergeCommitSha)
  )
}

export function isBoundMergeReceipt(
  pull: PullRequestState,
  record: {
    readonly baseBranch: string
    readonly baseRepo: string
    readonly confirmedMergeSha?: string | undefined
    readonly expectedHeadSha: string
    readonly pr: number
  },
): pull is PullRequestState & { readonly mergeCommitSha: string } {
  return (
    pull.number === record.pr &&
    pull.baseRepo.toLowerCase() === record.baseRepo.toLowerCase() &&
    pull.baseRef === record.baseBranch &&
    pull.headSha.toLowerCase() === record.expectedHeadSha.toLowerCase() &&
    (record.confirmedMergeSha === undefined ||
      pull.mergeCommitSha?.toLowerCase() ===
        record.confirmedMergeSha.toLowerCase()) &&
    isMergeReceipt(pull, record.expectedHeadSha)
  )
}

export type MergeReceiptClassification =
  | { readonly kind: 'delivered'; readonly mergeSha: string }
  | { readonly kind: 'not-delivered' }
  | { readonly kind: 'unknown' }

export function classifyMergeReceipt(
  pull: PullRequestState | undefined,
  record: {
    readonly baseBranch: string
    readonly baseRepo: string
    readonly confirmedMergeSha?: string | undefined
    readonly expectedHeadSha: string
    readonly operationStarted: boolean
    readonly pr: number
  },
): MergeReceiptClassification {
  if (pull && isBoundMergeReceipt(pull, record)) {
    return { kind: 'delivered', mergeSha: pull.mergeCommitSha }
  }
  return record.operationStarted
    ? { kind: 'unknown' }
    : { kind: 'not-delivered' }
}

export function adminMergeExitCode(result: {
  readonly mergeConfirmed: boolean
  readonly postMergeCiPersisted: boolean
  readonly protectionsRestored: boolean
  readonly recoveryCleared: boolean
}): number {
  return result.mergeConfirmed &&
    result.postMergeCiPersisted &&
    result.protectionsRestored &&
    result.recoveryCleared
    ? 0
    : 1
}
