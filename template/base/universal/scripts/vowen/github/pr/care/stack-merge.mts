import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

import { buildGhSockeyeInvocation } from '../../../auth/gh/sockeye.mts'
import { getScriptLogger } from '../../../process/script-output.mts'

const logger = getScriptLogger()
const KNOWN_STACK_MERGE_STATUSES = new Set([
  'cancelled',
  'completed',
  'enqueued',
  'failed',
  'in_progress',
  'pending',
  'succeeded',
])

interface StackPullRequest {
  readonly baseRefName: string
  readonly baseRefOid: string
  readonly draft: boolean
  readonly headRefName: string
  readonly headRefOid: string
  readonly mergeable: string
  readonly mergedAt: string | undefined
  readonly number: number
  readonly reviewDecision: string | undefined
  readonly baseCurrent: boolean
  readonly state: string
  readonly statusCheckRollup: readonly StackCheck[]
}

interface StackCheck {
  readonly conclusion: string | undefined
  readonly name: string
  readonly status: string
}

interface StackPullRequestRef {
  readonly head: { readonly ref: string; readonly sha: string }
  readonly number: number
  readonly state: string
}

interface PullRequestStack {
  readonly base: { readonly ref: string }
  readonly number: number
  readonly pull_requests: readonly StackPullRequestRef[]
}

interface StackPlan {
  readonly boundary: number
  readonly members: readonly StackPullRequest[]
  readonly stackNumber: number
  readonly trunk: string
  readonly trunkHead: string
}

interface GhResult {
  readonly exitCode: number
  readonly stderr: string
  readonly stdout: string
}

interface StackMergePorts {
  readonly runGh: (args: readonly string[]) => Promise<GhResult>
}

const DEFAULT_PORTS: StackMergePorts = { runGh: runProtectedGh }

export async function runProtectedGh(
  args: readonly string[],
): Promise<GhResult> {
  const invocation = buildGhSockeyeInvocation(['gh', ...args])
  const result = await spawn(invocation.executable, invocation.args, {
    env: invocation.env,
    shell: false,
    stdio: 'pipe',
    stdioString: true,
    throws: false,
  })
  return {
    exitCode: result.code ?? 1,
    stderr: result.stderr ?? '',
    stdout: result.stdout ?? '',
  }
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`GitHub stack response is missing ${field}.`)
  }
  return value
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`GitHub stack response has an invalid ${field}.`)
  }
  return value
}

function requiredRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error(`GitHub stack response has an invalid ${field}.`)
  }
  return value
}

function requiredArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`GitHub stack response has an invalid ${field}.`)
  }
  return value
}

function parseStackPullRequest(value: unknown): StackPullRequest {
  const pr = requiredRecord(value, 'pull request')
  const checks = Array.isArray(pr['statusCheckRollup'])
    ? pr['statusCheckRollup'].map(parseStackCheck)
    : []
  return {
    baseRefName: requiredString(pr['baseRefName'], 'baseRefName'),
    baseRefOid: requiredString(pr['baseRefOid'], 'baseRefOid'),
    draft: pr['isDraft'] === true,
    headRefName: requiredString(pr['headRefName'], 'headRefName'),
    headRefOid: requiredString(pr['headRefOid'], 'headRefOid'),
    mergeable:
      typeof pr['mergeable'] === 'string' ? pr['mergeable'] : 'UNKNOWN',
    mergedAt: typeof pr['mergedAt'] === 'string' ? pr['mergedAt'] : undefined,
    number: requiredNumber(pr['number'], 'number'),
    reviewDecision:
      typeof pr['reviewDecision'] === 'string'
        ? pr['reviewDecision']
        : undefined,
    baseCurrent: true,
    state: requiredString(pr['state'], 'state'),
    statusCheckRollup: checks,
  }
}

function parseStackCheck(value: unknown): StackCheck {
  const check = requiredRecord(value, 'status check')
  return {
    conclusion:
      typeof check['conclusion'] === 'string' ? check['conclusion'] : undefined,
    name:
      typeof check['name'] === 'string'
        ? check['name']
        : typeof check['context'] === 'string'
          ? check['context']
          : 'unnamed check',
    status:
      typeof check['status'] === 'string'
        ? check['status']
        : typeof check['state'] === 'string'
          ? check['state']
          : 'UNKNOWN',
  }
}

function parsePullRequestRef(value: unknown): StackPullRequestRef {
  const pr = requiredRecord(value, 'stack member')
  const head = requiredRecord(pr['head'], 'stack member head')
  return {
    head: {
      ref: requiredString(head['ref'], 'stack member head ref'),
      sha: requiredString(head['sha'], 'stack member head sha'),
    },
    number: requiredNumber(pr['number'], 'stack member number'),
    state: requiredString(pr['state'], 'stack member state'),
  }
}

function parsePullRequestStack(value: unknown): PullRequestStack {
  const stack = requiredRecord(value, 'stack')
  const base = requiredRecord(stack['base'], 'stack base')
  return {
    base: { ref: requiredString(base['ref'], 'stack base ref') },
    number: requiredNumber(stack['number'], 'stack number'),
    pull_requests: requiredArray(stack['pull_requests'], 'stack members').map(
      parsePullRequestRef,
    ),
  }
}

async function ghJson(
  args: readonly string[],
  ports: StackMergePorts,
): Promise<unknown> {
  const result = await ports.runGh(args)
  if (result.exitCode !== 0) {
    throw new Error(
      `GitHub CLI request failed. ${result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`}`,
    )
  }
  try {
    return JSON.parse(result.stdout) as unknown
  } catch {
    throw new Error('GitHub CLI returned invalid JSON.')
  }
}

function parseRepository(repository: string): {
  readonly owner: string
  readonly name: string
} {
  // The two character classes accept GitHub owner and repository names.
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(repository)
  if (!match) {
    throw new Error('Repository must use owner/name form.')
  }
  return { owner: match[1]!, name: match[2]! }
}

async function readStack(
  repo: string,
  target: number,
  ports: StackMergePorts,
): Promise<PullRequestStack> {
  const stackList = await ghJson(
    ['api', `repos/${repo}/stacks?pull_request=${target}&per_page=100`],
    ports,
  )
  const matches = requiredArray(stackList, 'stack list')
    .map(parsePullRequestStack)
    .filter(stack => stack.pull_requests.some(pr => pr.number === target))
  if (matches.length !== 1) {
    throw new Error(
      `Expected one stack containing PR ${target}; found ${matches.length}.`,
    )
  }
  const stack = matches[0]!
  const detail = await ghJson(
    ['api', `repos/${repo}/stacks/${stack.number}`],
    ports,
  )
  return parsePullRequestStack(detail)
}

async function readPullRequest(
  repo: string,
  number: number,
  ports: StackMergePorts,
): Promise<StackPullRequest> {
  const fields = [
    'number',
    'state',
    'isDraft',
    'headRefName',
    'headRefOid',
    'baseRefName',
    'baseRefOid',
    'reviewDecision',
    'mergeable',
    'mergedAt',
    'statusCheckRollup',
  ].join(',')
  const result = await ghJson(
    ['pr', 'view', String(number), '--repo', repo, '--json', fields],
    ports,
  )
  return parseStackPullRequest(result)
}

async function readTrunkHead(
  repo: string,
  branch: string,
  ports: StackMergePorts,
): Promise<string> {
  const result = await ghJson(
    ['api', `repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`],
    ports,
  )
  const reference = requiredRecord(result, 'trunk ref')
  const object = requiredRecord(reference['object'], 'trunk ref object')
  return requiredString(object['sha'], 'trunk head SHA')
}

function isPassingCheck(check: StackCheck): boolean {
  return (
    check.conclusion === 'SUCCESS' ||
    check.conclusion === 'NEUTRAL' ||
    check.conclusion === 'SKIPPED' ||
    check.status === 'SUCCESS'
  )
}

function pullRequestBlockers(pr: StackPullRequest): readonly string[] {
  const blockers: string[] = []
  if (pr.state !== 'OPEN' || pr.mergedAt !== undefined) {
    blockers.push('not open')
  }
  if (pr.draft) {
    blockers.push('draft')
  }
  if (pr.mergeable !== 'MERGEABLE') {
    blockers.push(`mergeable=${pr.mergeable.toLowerCase()}`)
  }
  if (pr.reviewDecision !== 'APPROVED') {
    blockers.push(`review=${(pr.reviewDecision ?? 'unknown').toLowerCase()}`)
  }
  if (!pr.baseCurrent) {
    blockers.push('stale base')
  }
  const failedChecks = pr.statusCheckRollup.filter(
    check => !isPassingCheck(check),
  )
  if (pr.statusCheckRollup.length === 0) {
    blockers.push('no check evidence')
  } else if (failedChecks.length > 0) {
    blockers.push(`checks=${failedChecks.map(check => check.name).join(',')}`)
  }
  return blockers
}

function stackFingerprint(plan: StackPlan): string {
  return JSON.stringify({
    boundary: plan.boundary,
    members: plan.members.map(pr => [
      pr.number,
      pr.baseRefName,
      pr.baseRefOid,
      pr.headRefName,
      pr.headRefOid,
    ]),
    stackNumber: plan.stackNumber,
    trunk: plan.trunk,
    trunkHead: plan.trunkHead,
  })
}

async function readStackPlan(
  repo: string,
  target: number,
  ports: StackMergePorts,
): Promise<StackPlan> {
  parseRepository(repo)
  const stack = await readStack(repo, target, ports)
  const trunkHead = await readTrunkHead(repo, stack.base.ref, ports)
  const boundaryIndex = stack.pull_requests.findIndex(
    pr => pr.number === target,
  )
  if (boundaryIndex < 0) {
    throw new Error(`PR ${target} is no longer in stack ${stack.number}.`)
  }
  const refs = stack.pull_requests.slice(0, boundaryIndex + 1)
  const members = await Promise.all(
    refs.map(pr => readPullRequest(repo, pr.number, ports)),
  )
  const plannedMembers: StackPullRequest[] = []
  for (let index = 0, { length } = refs; index < length; index += 1) {
    const ref = refs[index]!
    const member = members[index]!
    if (
      ref.head.sha !== member.headRefOid ||
      ref.head.ref !== member.headRefName
    ) {
      throw new Error(
        `Stack topology changed while reading PR ${member.number}; refresh the plan.`,
      )
    }
    const expectedBase =
      index === 0 ? stack.base.ref : members[index - 1]!.headRefName
    const expectedBaseSha =
      index === 0 ? trunkHead : members[index - 1]!.headRefOid
    const baseCurrent =
      member.baseRefName === expectedBase &&
      member.baseRefOid === expectedBaseSha
    if (!baseCurrent) {
      logger.warn(
        `#${member.number}: base is stale; expected ${expectedBase}@${expectedBaseSha.slice(0, 12)}.`,
      )
    }
    plannedMembers.push({ ...member, baseCurrent })
  }
  return {
    boundary: target,
    members: plannedMembers,
    stackNumber: stack.number,
    trunk: stack.base.ref,
    trunkHead,
  }
}

export async function commandStackMergePlan(
  repo: string,
  target: number,
  ports: StackMergePorts = DEFAULT_PORTS,
): Promise<number> {
  const plan = await readStackPlan(repo, target, ports)
  logger.info(`Stack ${plan.stackNumber}: ${plan.trunk} → #${plan.boundary}`)
  let ready = true
  for (const pr of plan.members) {
    const blockers = pullRequestBlockers(pr)
    ready &&= blockers.length === 0
    logger.info(
      `#${pr.number} ${pr.baseRefName} → ${pr.headRefName} ${pr.headRefOid.slice(0, 12)} ${blockers.length ? `blocked: ${blockers.join('; ')}` : 'ready'}`,
    )
  }
  return ready ? 0 : 1
}

function requiredFlag(
  flags: ReadonlyMap<string, string>,
  name: string,
): string {
  const value = flags.get(name)
  if (!value) {
    throw new Error(`Missing --${name}.`)
  }
  return value
}

async function submitStackMerge(params: {
  readonly repo: string
  readonly pullRequest: number
  readonly sha: string
  readonly mergeMethod: string
  readonly ports: StackMergePorts
}): Promise<GhResult> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'pr-stack-merge-'))
  const input = path.join(directory, 'request.json')
  writeFileSync(
    input,
    JSON.stringify({
      bypass_rules: false,
      merge_action: 'default',
      merge_method: params.mergeMethod,
      sha: params.sha,
    }),
    'utf8',
  )
  try {
    return await params.ports.runGh([
      'api',
      `repos/${params.repo}/pulls/${params.pullRequest}/merge-async`,
      '--method',
      'PUT',
      '--include',
      '--input',
      input,
    ])
  } finally {
    safeDeleteSync(directory)
  }
}

function parseIncludedResponse(result: GhResult): {
  readonly body: Record<string, unknown>
  readonly statusCode: number
} {
  const statusLines = [...result.stdout.matchAll(/HTTP\/\S+\s+(\d{3})/gu)]
  const statusLine = statusLines.at(-1)
  const bodyStart = result.stdout.indexOf('{')
  const bodyEnd = result.stdout.lastIndexOf('}')
  if (!statusLine || bodyStart < 0 || bodyEnd < bodyStart) {
    throw new Error(
      `GitHub async merge response could not be parsed: ${result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`}`,
    )
  }
  const parsed: unknown = JSON.parse(
    result.stdout.slice(bodyStart, bodyEnd + 1),
  )
  return {
    body: requiredRecord(parsed, 'async merge response'),
    statusCode: Number(statusLine[1]),
  }
}

function reportStackMergeResult(result: GhResult, target: number): number {
  let response: {
    readonly body: Record<string, unknown>
    readonly statusCode: number
  }
  try {
    response = parseIncludedResponse(result)
  } catch (error) {
    logger.fail(`GitHub did not return an async merge result: ${String(error)}`)
    return 1
  }
  if (
    (response.statusCode < 200 || response.statusCode >= 300) &&
    response.statusCode !== 409
  ) {
    logger.fail(
      `GitHub rejected the merge request with HTTP ${response.statusCode}: ${result.stderr.trim() || JSON.stringify(response.body)}`,
    )
    return 1
  }
  const details = isPlainObject(response.body['details'])
    ? response.body['details']
    : response.body
  const status =
    typeof response.body['status'] === 'string'
      ? response.body['status']
      : response.statusCode === 409 || response.statusCode === 202
        ? 'pending'
        : 'unknown'
  const uuid = typeof details['uuid'] === 'string' ? details['uuid'] : undefined
  logger.info(
    uuid
      ? `Stack merge ${status}; uuid=${uuid}. Run merge-status ${target} --uuid ${uuid}.`
      : `Stack merge ${status}; verify the pull request state before reporting completion.`,
  )
  return status === 'failed' || status === 'unknown' ? 1 : 0
}

export async function commandStackMerge(
  repo: string,
  target: number,
  flags: ReadonlyMap<string, string>,
  ports: StackMergePorts = DEFAULT_PORTS,
): Promise<number> {
  const expectedHead = requiredFlag(flags, 'expected-head')
  const mergeMethod = requiredFlag(flags, 'merge-method')
  if (!['merge', 'squash', 'rebase'].includes(mergeMethod)) {
    throw new Error('--merge-method must be merge, squash, or rebase.')
  }
  const initial = await readStackPlan(repo, target, ports)
  const initialReady = initial.members.every(
    pr => pullRequestBlockers(pr).length === 0,
  )
  if (!initialReady) {
    logger.fail('Stack requirements are not met; run merge-plan for details.')
    return 1
  }
  const boundary = initial.members.at(-1)
  if (!boundary || boundary.headRefOid !== expectedHead) {
    logger.fail('Expected head SHA does not match the selected PR.')
    return 1
  }
  const refreshed = await readStackPlan(repo, target, ports)
  if (stackFingerprint(initial) !== stackFingerprint(refreshed)) {
    logger.fail('Stack heads or bases changed; run merge-plan again.')
    return 1
  }
  const result = await submitStackMerge({
    repo,
    pullRequest: target,
    sha: expectedHead,
    mergeMethod,
    ports,
  })
  return reportStackMergeResult(result, target)
}

export async function commandStackMergeStatus(
  repo: string,
  target: number,
  flags: ReadonlyMap<string, string>,
  ports: StackMergePorts = DEFAULT_PORTS,
): Promise<number> {
  const uuid = requiredFlag(flags, 'uuid')
  const result = await ghJson(
    ['api', `repos/${repo}/pulls/merge-async/${uuid}`],
    ports,
  )
  const payload = requiredRecord(result, 'async merge status')
  const status = requiredString(payload['status'], 'async merge status')
  const details = isPlainObject(payload['details']) ? payload['details'] : {}
  const message =
    typeof details['message'] === 'string' ? details['message'] : ''
  logger.info(
    `Stack merge ${status} for #${target}${message ? `: ${message}` : ''}`,
  )
  if (!KNOWN_STACK_MERGE_STATUSES.has(status)) {
    logger.fail(`Unknown async merge status: ${status}`)
    return 1
  }
  if (status === 'enqueued') {
    logger.info(
      'Enqueued does not mean merged; check the PR after the queue runs.',
    )
  }
  return status === 'cancelled' || status === 'failed' ? 1 : 0
}
