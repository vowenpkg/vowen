export interface NpmArtifactRunExpectation {
  repository: string
  sourceSha: string
  workflowPath: string
  runId?: number | undefined
  runAttempt?: number | undefined
}

export interface ValidatedNpmArtifactRun {
  runId: number
  runAttempt: number
  sourceSha: string
}

export const NPM_ARTIFACT_WORKFLOW_PATTERN =
  '^\\.github/workflows/[A-Za-z0-9][A-Za-z0-9._-]*\\.yml(?![\\s\\S])'

const NPM_ARTIFACT_WORKFLOW_PATH = new RegExp(
  NPM_ARTIFACT_WORKFLOW_PATTERN,
  'u',
)

export function isNpmArtifactWorkflowPath(value: unknown): value is string {
  // Use an absolute-end check because `$` also matches before a final newline.
  return typeof value === 'string' && NPM_ARTIFACT_WORKFLOW_PATH.test(value)
}

function isNpmArtifactRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveSafeRunNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function isFullNpmArtifactSha(value: unknown): value is string {
  // GitHub returns a full 40-character hexadecimal commit SHA.
  return typeof value === 'string' && /^[a-f\d]{40}$/iu.test(value)
}

function isNpmArtifactRepository(value: unknown): value is string {
  // Owner and repository components start with alphanumeric characters.
  return (
    typeof value === 'string' &&
    /^[a-z\d][a-z\d_.-]*\/[a-z\d][a-z\d_.-]*$/iu.test(value)
  )
}

export function validateNpmArtifactExpectation(
  expected: NpmArtifactRunExpectation,
): void {
  if (
    !isNpmArtifactRepository(expected.repository) ||
    !isFullNpmArtifactSha(expected.sourceSha) ||
    !isNpmArtifactWorkflowPath(expected.workflowPath) ||
    (expected.runId !== undefined &&
      !isPositiveSafeRunNumber(expected.runId)) ||
    (expected.runAttempt !== undefined &&
      !isPositiveSafeRunNumber(expected.runAttempt))
  ) {
    throw new Error('Invalid npm artifact run expectation.')
  }
}

interface NpmArtifactRunNumbers extends Record<string, unknown> {
  id: number
  run_attempt: number
  head_sha: string
}

function hasExpectedNpmArtifactRunIdentity(
  value: Record<string, unknown>,
  expected: NpmArtifactRunExpectation,
): boolean {
  const repository = value['repository']
  const headRepository = value['head_repository']
  if (
    !isNpmArtifactRecord(repository) ||
    !isNpmArtifactRecord(headRepository)
  ) {
    return false
  }
  const headSha = value['head_sha']
  return (
    repository['full_name'] === expected.repository &&
    headRepository['full_name'] === expected.repository &&
    value['event'] === 'workflow_dispatch' &&
    value['status'] === 'completed' &&
    value['conclusion'] === 'success' &&
    value['path'] === expected.workflowPath &&
    isFullNpmArtifactSha(headSha) &&
    headSha.toLowerCase() === expected.sourceSha.toLowerCase()
  )
}

function hasExpectedNpmArtifactRunNumbers(
  value: Record<string, unknown>,
  expected: NpmArtifactRunExpectation,
): value is NpmArtifactRunNumbers {
  const runId = value['id']
  const runAttempt = value['run_attempt']
  return (
    isPositiveSafeRunNumber(runId) &&
    isPositiveSafeRunNumber(runAttempt) &&
    (expected.runId === undefined || runId === expected.runId) &&
    (expected.runAttempt === undefined || runAttempt === expected.runAttempt)
  )
}

export function validateNpmArtifactRun(
  value: unknown,
  expected: NpmArtifactRunExpectation,
): ValidatedNpmArtifactRun {
  validateNpmArtifactExpectation(expected)
  if (!isNpmArtifactRecord(value)) {
    throw new Error('Invalid npm artifact workflow run.')
  }
  if (
    !hasExpectedNpmArtifactRunIdentity(value, expected) ||
    !hasExpectedNpmArtifactRunNumbers(value, expected)
  ) {
    throw new Error('Invalid npm artifact workflow run.')
  }
  return {
    runId: value.id,
    runAttempt: value.run_attempt,
    sourceSha: value.head_sha.toLowerCase(),
  }
}
