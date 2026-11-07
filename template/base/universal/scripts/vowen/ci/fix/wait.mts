import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import type { CiRunListQuery, CiRunQuery } from './api.mts'
import { RUNNER_IMAGE_POLICY } from '../../github/runner-images.mts'
import type { CiWorkflowPolicy } from '../workflow-policy.mts'

const CI_DISCOVERY_ATTEMPTS = 24
const CI_DISCOVERY_INTERVAL_MS = 5 * MILLISECONDS_PER_SECOND
const CI_FIX_REQUIRED_JOBS = ['Check']
const CI_FIX_MATRIX_JOBS = (
  ['linux-x64', 'macos-arm64', 'windows-x64'] as const
).map(role => {
  const image = RUNNER_IMAGE_POLICY.roles[role]!
  return [image.label, ...image.aliases, ...(image.previousLabels ?? [])].map(
    label => `Test (${label})`,
  )
})

interface CiNamedResult {
  readonly name: string
  readonly conclusion?: unknown | undefined
  readonly steps?: unknown | undefined
}

export interface CiRun {
  readonly conclusion?: string | null | undefined
  readonly databaseId?: number | undefined
  readonly event?: string | undefined
  readonly headSha?: string | undefined
  readonly status?: string | undefined
  readonly workflowPath?: string | undefined
  readonly branch?: string | undefined
  readonly repository?: string | undefined
}

export interface CiRunDeps {
  readonly listCiRuns: (query: CiRunListQuery) => Promise<CiRun[]>
  readonly readCiRun: (query: CiRunQuery) => Promise<CiRun>
  readonly listCiJobs: (query: CiRunQuery) => Promise<unknown[]>
  readonly sleep: (milliseconds: number) => Promise<void>
  readonly now?: (() => number) | undefined
}

export interface CiRunWaitConfig {
  readonly attempts?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly branch: string
  readonly deps: CiRunDeps
  readonly expectedEvent?: string | undefined
  readonly monitorToken?: string | undefined
  readonly onRunSelected?: ((runId: number) => void) | undefined
  readonly onProgress?: ((progress: CiRunProgress) => void) | undefined
  readonly repo: string
  readonly requiredJobs?: readonly string[] | undefined
  readonly policy?: CiWorkflowPolicy | undefined
  readonly runId?: number | undefined
  readonly sha: string
}

export type CiRunProgress =
  | {
      readonly phase: 'start'
      readonly branch: string
      readonly sha: string
    }
  | {
      readonly phase: 'discover'
      readonly attempt: number
      readonly attempts: number
      readonly sha: string
    }
  | {
      readonly phase: 'run'
      readonly runId: number
      readonly status: string
    }

export async function waitForExactCiRun(
  config: CiRunWaitConfig,
): Promise<number> {
  const { deps } = config
  const now = deps.now ?? Date.now
  const timeoutMs = config.timeoutMs ?? 60 * 60 * MILLISECONDS_PER_SECOND
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      'CI timeout is invalid. Where: exact-run monitor. Saw: invalid allowance; wanted positive finite milliseconds. Fix: provide a bounded timeout.',
    )
  }
  const deadlineMs = now() + timeoutMs
  const attempts = config.attempts ?? CI_DISCOVERY_ATTEMPTS
  config.onProgress?.({
    phase: 'start',
    branch: config.branch,
    sha: config.sha,
  })
  for (
    let attempt = 0;
    attempt < attempts && now() < deadlineMs;
    attempt += 1
  ) {
    const candidates = await deps.listCiRuns({
      branch: config.branch,
      repo: config.repo,
      sha: config.sha,
      ...(config.policy === undefined
        ? {}
        : { workflow: config.policy.workflow }),
      token: config.monitorToken,
      deadlineMs,
    })
    const run = selectExactCiRun(candidates, config)
    if (run) {
      return pollSelectedCiRun(run, config, deadlineMs)
    }
    if (attempt + 1 < attempts && now() < deadlineMs) {
      await deps.sleep(Math.min(CI_DISCOVERY_INTERVAL_MS, deadlineMs - now()))
      if ((attempt + 1) % 6 === 0) {
        config.onProgress?.({
          phase: 'discover',
          attempt: attempt + 1,
          attempts,
          sha: config.sha,
        })
      }
    }
  }
  throw new Error(
    `CI delivery failed. Where: exact-run lookup. Saw: no run for ${config.sha}; wanted ci-gates.yml to start. Fix: verify the workflow trigger and retry delivery.`,
  )
}

export async function readPassingExactCiRun(
  config: Omit<CiRunWaitConfig, 'attempts' | 'timeoutMs' | 'runId'>,
): Promise<number> {
  const { deps } = config
  const now = deps.now ?? Date.now
  const deadlineMs = now() + 30_000
  const candidates = await deps.listCiRuns({
    branch: config.branch,
    repo: config.repo,
    sha: config.sha,
    ...(config.policy === undefined
      ? {}
      : { workflow: config.policy.workflow }),
    token: config.monitorToken,
    deadlineMs,
  })
  const run = selectExactCiRun(candidates, config)
  const runId = await completeExactCiRun(run, config, deps, deadlineMs, now)
  if (runId === undefined) {
    throw new Error(
      `CI evidence is no longer passing for ${config.sha}; an exact completed run with required jobs is required before merge.`,
    )
  }
  return runId
}

function selectExactCiRun(
  candidates: readonly CiRun[],
  config: Pick<
    CiRunWaitConfig,
    'branch' | 'expectedEvent' | 'policy' | 'repo' | 'runId' | 'sha'
  >,
): CiRun | undefined {
  return candidates.find(
    candidate =>
      candidate.headSha === config.sha &&
      (config.policy === undefined ||
        (candidate.workflowPath ===
          `.github/workflows/${config.policy.workflow}` &&
          candidate.branch === config.branch &&
          candidate.repository === config.repo)) &&
      (config.runId === undefined || candidate.databaseId === config.runId) &&
      (config.expectedEvent === undefined ||
        candidate.event === config.expectedEvent),
  )
}

async function pollSelectedCiRun(
  run: CiRun,
  config: CiRunWaitConfig,
  deadlineMs: number,
): Promise<number> {
  const { deps } = config
  const now = deps.now ?? Date.now
  const runId = assertPositiveCiRunId(run.databaseId, config.sha)
  config.onRunSelected?.(runId)
  let selected = run
  while (now() < deadlineMs) {
    assertSelectedCiRunIdentity(selected, runId, config)
    config.onProgress?.({
      phase: 'run',
      runId,
      status: selected.status ?? 'unknown',
    })
    const completed = await completeExactCiRun(
      selected,
      config,
      deps,
      deadlineMs,
      now,
    )
    if (completed !== undefined && now() < deadlineMs) {
      return completed
    }
    await waitForCiRunUpdate(deps, deadlineMs, now)
    if (now() >= deadlineMs) {
      break
    }
    selected = await deps.readCiRun({
      repo: config.repo,
      runId,
      token: config.monitorToken,
      deadlineMs,
    })
  }
  throw new Error(
    `CI monitoring stopped. Where: run ${runId}. Saw: elapsed deadline; wanted completed gates for ${config.sha}. Fix: resume monitoring the same run.`,
  )
}

function assertSelectedCiRunIdentity(
  selected: CiRun,
  runId: number,
  config: CiRunWaitConfig,
): void {
  const workflowChanged =
    config.policy !== undefined &&
    (selected.workflowPath !== `.github/workflows/${config.policy.workflow}` ||
      selected.branch !== config.branch ||
      selected.repository !== config.repo)
  const eventChanged =
    config.expectedEvent !== undefined &&
    selected.event !== config.expectedEvent
  if (
    selected.databaseId !== runId ||
    selected.headSha !== config.sha ||
    workflowChanged ||
    eventChanged
  ) {
    throw new Error(
      `CI delivery failed. Where: selected run ${runId}. Saw: changed identity; wanted ${config.sha}. Fix: inspect the selected run before retrying.`,
    )
  }
}

async function waitForCiRunUpdate(
  deps: CiRunDeps,
  deadlineMs: number,
  now: () => number,
): Promise<void> {
  const remainingMs = Math.max(0, deadlineMs - now())
  await deps.sleep(Math.min(30 * MILLISECONDS_PER_SECOND, remainingMs))
}

async function completeExactCiRun(
  run: CiRun | undefined,
  config: Parameters<typeof waitForExactCiRun>[0],
  deps: CiRunDeps,
  deadlineMs: number,
  now: () => number,
): Promise<number | undefined> {
  if (run) {
    const runId = assertPositiveCiRunId(run.databaseId, config.sha)
    const requiredPolicy =
      config.policy !== undefined &&
      config.policy.workflow !== 'ci-gates.yml' &&
      config.policy.jobs.length > 0
    if (requiredPolicy) {
      const requiredJobsComplete = await assertRequiredCiJobs(
        runId,
        config,
        deps,
        deadlineMs,
        run.status === 'completed',
      )
      return requiredJobsComplete && now() < deadlineMs ? runId : undefined
    }
    if (run.status !== 'completed') {
      return undefined
    }
    if (run.conclusion !== 'success') {
      throw new Error(
        `CI delivery failed. Where: run ${runId}. Saw: ${run.conclusion ?? 'no conclusion'}; wanted success for ${config.sha}. Fix: inspect that run and repair its failed phase.`,
      )
    }
    await assertRequiredCiJobs(runId, config, deps, deadlineMs)
    return runId
  }
  return undefined
}

function assertEveryCiJobSucceeded(
  runId: number,
  jobs: readonly unknown[],
  requiredJobs: readonly string[],
): void {
  if (jobs.length === 0) {
    throw new Error(
      `CI delivery failed. Where: run ${runId}. Saw: no jobs; wanted at least one completed gate for the exact source. Fix: inspect the workflow run and repair its trigger or job configuration.`,
    )
  }
  const names = new Set<string>()
  for (const job of jobs) {
    if (
      !isPlainObject(job) ||
      typeof job['name'] !== 'string' ||
      !('conclusion' in job)
    ) {
      throw new Error(
        `CI delivery failed. Where: run ${runId}. Saw: malformed job record; wanted named jobs with a conclusion. Fix: inspect the exact workflow run and repair its job output.`,
      )
    }
    const name = job['name']
    if (names.has(name)) {
      throw new Error(
        `CI delivery failed. Where: run ${runId}. Saw: duplicate job ${name}; wanted unique job records. Fix: inspect the workflow run and repair duplicate job names.`,
      )
    }
    names.add(name)
    if (job['conclusion'] !== 'success') {
      throw new Error(
        `CI delivery failed. Where: run ${runId}. Saw: ${name} concluded ${String(job['conclusion'])}; wanted every job to succeed. Fix: inspect the exact workflow run and repair its failed gate.`,
      )
    }
  }
  const missing = requiredJobs.filter(job => !names.has(job))
  if (missing.length > 0) {
    throw new Error(
      `CI delivery failed. Where: run ${runId}. Saw: missing required jobs (${missing.join(', ')}); wanted every configured required job. Fix: inspect the workflow policy and run output.`,
    )
  }
}

function assertPositiveCiRunId(runId: number | undefined, sha: string): number {
  if (typeof runId !== 'number' || !Number.isSafeInteger(runId) || runId < 1) {
    throw new Error(
      `CI delivery failed. Where: exact run. Saw: invalid run ID; wanted a positive Actions run ID for ${sha}. Fix: retry after Actions records the workflow run.`,
    )
  }
  return runId
}

async function assertRequiredCiJobs(
  runId: number,
  config: Parameters<typeof waitForExactCiRun>[0],
  deps: CiRunDeps,
  deadlineMs: number,
  workflowCompleted = true,
): Promise<boolean> {
  const jobs = await deps.listCiJobs({
    repo: config.repo,
    runId,
    token: config.monitorToken,
    deadlineMs,
  })
  const genericGatePolicy =
    config.policy?.workflow === 'ci-gates.yml' &&
    config.policy.jobs.length === 0
  if (config.policy !== undefined && !genericGatePolicy) {
    const observed = new Map<string, Record<string, unknown>>()
    for (const job of jobs) {
      if (!isPlainObject(job) || typeof job['name'] !== 'string') {
        throw ciPolicyFailure(runId, 'malformed job list')
      }
      if (observed.has(job['name'])) {
        throw ciPolicyFailure(runId, `duplicate job ${job['name']}`)
      }
      observed.set(job['name'], job)
    }
    const pending = config.policy.jobs.some(policyJob => {
      const job = observed.get(policyJob.name)
      return (
        policyJob.required &&
        (!job ||
          !Object.hasOwn(job, 'conclusion') ||
          job['conclusion'] === null ||
          job['conclusion'] === undefined ||
          job['conclusion'] === '')
      )
    })
    if (pending && !workflowCompleted) {
      return false
    }
    validateCiWorkflowJobs(runId, jobs, config.policy)
    return true
  }
  const checkJobExists = jobs.some(
    job =>
      typeof job === 'object' &&
      job !== null &&
      'name' in job &&
      job.name === 'Check',
  )
  if (genericGatePolicy || !checkJobExists) {
    if (!workflowCompleted) {
      return false
    }
    assertEveryCiJobSucceeded(runId, jobs, config.requiredJobs ?? [])
    return true
  }
  const completed = new Set(
    jobs.flatMap(job =>
      typeof job === 'object' &&
      job !== null &&
      'name' in job &&
      'conclusion' in job &&
      typeof job.name === 'string' &&
      job.conclusion === 'success'
        ? [job.name]
        : [],
    ),
  )
  const missing = [
    ...new Set([...CI_FIX_REQUIRED_JOBS, ...(config.requiredJobs ?? [])]),
  ].filter(job => !completed.has(job))
  if (missing.length > 0) {
    throw new Error(
      `CI delivery failed. Where: run ${runId}. Saw: missing or skipped required jobs (${missing.join(', ')}); wanted successful required gates. Fix: inspect the exact workflow run and repair its trigger or jobs.`,
    )
  }
  const check = findCiNamedResult(jobs, 'Check')
  // A ci-gates run has no Check job; its success conclusion is the whole gate.
  if (check === undefined) {
    return true
  }
  const steps = readCiJobSteps(check)
  const affected = findCiNamedResult(steps, 'Test affected changes')
  const testsPassed = affected
    ? affected.conclusion === 'success'
    : CI_FIX_MATRIX_JOBS.every(names =>
        names.some(name => {
          const job = findCiNamedResult(jobs, name)
          return (
            job?.conclusion === 'success' &&
            findCiNamedResult(readCiJobSteps(job), 'Run tests')?.conclusion ===
              'success'
          )
        }),
      )
  if (
    findCiNamedResult(steps, 'Check')?.conclusion !== 'success' ||
    !testsPassed
  ) {
    throw new Error(
      `CI delivery failed. Where: run ${runId}. Saw: missing or unsuccessful gate steps; wanted Check and either Test affected changes or Run tests in every baseline platform job. Fix: inspect the exact workflow run and repair its gates.`,
    )
  }
  return true
}

export function validateCiWorkflowJobs(
  runId: number,
  jobs: readonly unknown[],
  policy: CiWorkflowPolicy,
): void {
  if (policy.jobs.length === 0) {
    throw ciPolicyFailure(runId, 'workflow policy has no jobs')
  }
  const expected = new Map<string, CiWorkflowPolicy['jobs'][number]>()
  for (const job of policy.jobs) {
    expected.set(job.name, job)
  }
  const observed = new Map<string, CiNamedResult>()
  for (let i = 0, { length } = jobs; i < length; i += 1) {
    const value = jobs[i]!
    if (!isPlainObject(value) || typeof value['name'] !== 'string') {
      throw ciPolicyFailure(runId, 'malformed job list')
    }
    const name = value['name']
    if (observed.has(name)) {
      throw ciPolicyFailure(runId, `duplicate job ${name}`)
    }
    observed.set(name, {
      name,
      conclusion: value['conclusion'],
      steps: value['steps'],
    })
  }
  for (const [name, policyJob] of expected) {
    validateCiPolicyJob(runId, name, policyJob, observed.get(name))
  }
  validateNoUnexpectedCiJobs(runId, expected, observed)
}

function validateCiPolicyJob(
  runId: number,
  name: string,
  policyJob: CiWorkflowPolicy['jobs'][number],
  job: CiNamedResult | undefined,
): void {
  if (!policyJob.required) {
    return
  }
  if (job?.conclusion !== 'success') {
    throw ciPolicyFailure(runId, `missing or unsuccessful job ${name}`)
  }
  const steps = readCiJobSteps(job)
  for (const stepName of policyJob.steps) {
    const matches = steps.filter(
      step => isPlainObject(step) && step['name'] === stepName,
    )
    if (!isSuccessfulCiPolicyStep(matches)) {
      throw ciPolicyFailure(
        runId,
        `missing or unsuccessful step ${name}/${stepName}`,
      )
    }
  }
}

function isSuccessfulCiPolicyStep(matches: unknown[]): boolean {
  const step = matches[0]
  return (
    matches.length === 1 &&
    isPlainObject(step) &&
    step['conclusion'] === 'success'
  )
}

function validateNoUnexpectedCiJobs(
  runId: number,
  expected: ReadonlyMap<string, CiWorkflowPolicy['jobs'][number]>,
  observed: ReadonlyMap<string, CiNamedResult>,
): void {
  for (const name of observed.keys()) {
    if (!expected.has(name)) {
      throw ciPolicyFailure(runId, `unexpected job ${name}`)
    }
  }
}

function ciPolicyFailure(runId: number, detail: string): Error {
  return new Error(
    `CI delivery failed. Where: run ${runId}. Saw: ${detail}; wanted every job and mandatory step in the trusted workflow to succeed. Fix: inspect the exact workflow run.`,
  )
}

function findCiNamedResult(
  results: readonly unknown[],
  name: string,
): CiNamedResult | undefined {
  return results.find(
    (result): result is CiNamedResult =>
      typeof result === 'object' &&
      result !== null &&
      'name' in result &&
      result.name === name,
  )
}

function readCiJobSteps(job: CiNamedResult | undefined): unknown[] {
  return Array.isArray(job?.steps) ? job.steps : []
}
