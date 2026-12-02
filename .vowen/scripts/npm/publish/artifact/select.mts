import {
  downloadGithubDispatchApi,
  requestGithubDispatchApi,
} from '../../../registry/github-dispatch.mts'
import { npmReleaseArtifactName } from './read.mts'
import type { NpmArtifactTransport } from './read.mts'
import { validateNpmArtifactReceiptExpectation } from './receipt.mts'
import { validateNpmArtifactRun } from './run.mts'
import { readNpmReleaseArtifact } from './verify.mts'
import type {
  NpmReleaseArtifactExpectation,
  VerifiedNpmReleaseArtifact,
} from './verify.mts'

export const NPM_ARTIFACT_PRODUCER_JOB_NAME = 'Build signed npm artifact'

const MAX_PRODUCER_ATTEMPTS = 20
const MAX_LIST_ENTRIES = 100
const SELECTION_DEADLINE_MS = 120_000

export type NpmArtifactSelectionExpectation = Omit<
  NpmReleaseArtifactExpectation,
  'artifactId' | 'runAttempt'
>

export interface NpmArtifactSelectionOptions {
  transport?: NpmArtifactTransport | undefined
  readArtifact?: typeof readNpmReleaseArtifact | undefined
}

export interface SelectedNpmReleaseArtifact {
  selected: NpmReleaseArtifactExpectation
  artifact: VerifiedNpmReleaseArtifact
}

function isNpmSelectionRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNpmSelectionNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function readNpmSelectionList(
  value: unknown,
  key: 'jobs' | 'artifacts',
): Array<Record<string, unknown>> {
  if (!isNpmSelectionRecord(value)) {
    throw new Error(
      `Invalid ${key} response during artifact selection. Retry the GitHub request.`,
    )
  }
  const count = value['total_count']
  const entries: unknown = value[key]
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > MAX_LIST_ENTRIES ||
    !Array.isArray(entries) ||
    count !== entries.length ||
    !entries.every(isNpmSelectionRecord)
  ) {
    throw new Error(
      `Invalid ${key} listing during artifact selection. Expected at most ${MAX_LIST_ENTRIES} complete entries; retry with a bounded run.`,
    )
  }
  return entries
}

function readNpmProducerExecution(
  jobs: Array<Record<string, unknown>>,
  expected: NpmArtifactSelectionExpectation,
  attempt: number,
): boolean {
  const matches = jobs.filter(
    job => job['name'] === NPM_ARTIFACT_PRODUCER_JOB_NAME,
  )
  if (matches.length === 0) {
    return false
  }
  const job = matches[0]
  if (matches.length !== 1 || job === undefined) {
    throw new Error(
      `Duplicate producer jobs at attempt ${attempt}. Expected one named producer; fix the workflow job names.`,
    )
  }
  const headSha = job['head_sha']
  if (
    !isNpmSelectionNumber(job['id']) ||
    job['run_id'] !== expected.runId ||
    typeof headSha !== 'string' ||
    headSha.toLowerCase() !== expected.sourceSha ||
    (job['run_attempt'] !== undefined && job['run_attempt'] !== attempt)
  ) {
    throw new Error(
      `Producer identity differs at attempt ${attempt}. Expected the selected source and run; retry with matching job metadata.`,
    )
  }
  if (job['status'] === 'completed' && job['conclusion'] === 'skipped') {
    return false
  }
  if (job['status'] !== 'completed' || job['conclusion'] !== 'success') {
    throw new Error(
      `Producer attempt ${attempt} did not succeed. Complete a full producer and qualification run.`,
    )
  }
  return true
}

async function findNpmProducerAttempt(
  expected: NpmArtifactSelectionExpectation,
  transport: NpmArtifactTransport,
): Promise<number> {
  const prefix = `repos/${expected.repository}/actions/runs/${expected.runId}`
  const minimumAttempt = Math.max(
    1,
    expected.qualificationRunAttempt - MAX_PRODUCER_ATTEMPTS + 1,
  )
  for (
    let attempt = expected.qualificationRunAttempt;
    attempt >= minimumAttempt;
    attempt -= 1
  ) {
    const jobs = readNpmSelectionList(
      // Attempts are inspected newest first; a failed producer forbids fallback.
      // eslint-disable-next-line no-await-in-loop -- ordered producer history
      await transport.json(
        `${prefix}/attempts/${attempt}/jobs?per_page=100&page=1`,
      ),
      'jobs',
    )
    if (readNpmProducerExecution(jobs, expected, attempt)) {
      return attempt
    }
  }
  throw new Error(
    `No producer found within ${MAX_PRODUCER_ATTEMPTS} attempts. Run the full artifact workflow again.`,
  )
}

async function findNpmSelectedArtifact(
  expected: NpmArtifactSelectionExpectation,
  runAttempt: number,
  transport: NpmArtifactTransport,
): Promise<NpmReleaseArtifactExpectation> {
  const prefix = `repos/${expected.repository}/actions/runs/${expected.runId}`
  const artifacts = readNpmSelectionList(
    await transport.json(`${prefix}/artifacts?per_page=100&page=1`),
    'artifacts',
  )
  const matches: NpmReleaseArtifactExpectation[] = []
  for (const artifact of artifacts) {
    const artifactId = artifact['id']
    if (!isNpmSelectionNumber(artifactId)) {
      throw new Error(
        'Invalid artifact ID in the run listing. Expected a positive integer; retry the GitHub request.',
      )
    }
    const selected = { ...expected, artifactId, runAttempt }
    if (artifact['name'] === npmReleaseArtifactName(selected)) {
      if (artifact['expired'] !== false) {
        throw new Error(
          `Artifact for producer attempt ${runAttempt} expired. Run the full artifact workflow again.`,
        )
      }
      matches.push(selected)
    }
  }
  const selected = matches[0]
  if (matches.length !== 1 || selected === undefined) {
    throw new Error(
      `Found ${matches.length} artifacts for producer attempt ${runAttempt}; expected one. Run the full artifact workflow again.`,
    )
  }
  return selected
}

export async function selectNpmReleaseArtifact(
  expected: NpmArtifactSelectionExpectation,
  options?: NpmArtifactSelectionOptions | undefined,
): Promise<SelectedNpmReleaseArtifact> {
  const opts = { __proto__: null, ...options } as typeof options
  validateNpmArtifactReceiptExpectation({
    ...expected,
    runAttempt: expected.qualificationRunAttempt,
  })
  const normalized = {
    ...expected,
    sourceSha: expected.sourceSha.toLowerCase(),
  }
  const deadlineMs = Date.now() + SELECTION_DEADLINE_MS
  const transport: NpmArtifactTransport = opts?.transport ?? {
    download: downloadGithubDispatchApi,
    async json(endpoint): Promise<unknown> {
      const bytes = await requestGithubDispatchApi(endpoint, { deadlineMs })
      return JSON.parse(bytes.toString('utf8')) as unknown
    },
  }
  const prefix = `repos/${normalized.repository}/actions/runs/${normalized.runId}`
  const qualification = await transport.json(
    `${prefix}/attempts/${normalized.qualificationRunAttempt}`,
  )
  validateNpmArtifactRun(qualification, {
    ...normalized,
    runAttempt: normalized.qualificationRunAttempt,
  })
  const runAttempt = await findNpmProducerAttempt(normalized, transport)
  const selected = await findNpmSelectedArtifact(
    normalized,
    runAttempt,
    transport,
  )
  const readArtifact = opts?.readArtifact ?? readNpmReleaseArtifact
  const artifact = await readArtifact(selected, { transport })
  return { selected, artifact }
}
