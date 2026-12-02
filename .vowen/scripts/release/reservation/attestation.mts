export interface ReservationAttestation {
  gitCommit: string
  repository: string
  ref: string
  subject: string
  sha512: string
  invocation: string
}

export function reservationRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function isReservationSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value)
}

export function readReservationAttestation(
  value: unknown,
): ReservationAttestation | undefined {
  const statement = reservationRecord(value)
  const predicate = reservationRecord(statement['predicate'])
  const build = reservationRecord(predicate['buildDefinition'])
  const workflow = reservationRecord(
    reservationRecord(build['externalParameters'])['workflow'],
  )
  const github = reservationRecord(
    reservationRecord(build['internalParameters'])['github'],
  )
  const run = reservationRecord(predicate['runDetails'])
  const dependencies = build['resolvedDependencies']
  const subjects = statement['subject']
  if (
    statement['_type'] !== 'https://in-toto.io/Statement/v1' ||
    statement['predicateType'] !== 'https://slsa.dev/provenance/v1' ||
    build['buildType'] !==
      'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1' ||
    workflow['path'] !== '.github/workflows/publish-npm.yml' ||
    github['event_name'] !== 'workflow_dispatch' ||
    reservationRecord(run['builder'])['id'] !==
      'https://github.com/actions/runner/github-hosted' ||
    !Array.isArray(dependencies) ||
    dependencies.length !== 1 ||
    !Array.isArray(subjects) ||
    subjects.length !== 1
  ) {
    return undefined
  }
  return readReservationIdentity(
    workflow,
    reservationRecord(dependencies[0]),
    reservationRecord(subjects[0]),
    run,
  )
}

function readReservationIdentity(
  workflow: Record<string, unknown>,
  dependency: Record<string, unknown>,
  subject: Record<string, unknown>,
  run: Record<string, unknown>,
): ReservationAttestation | undefined {
  const repositoryUrl = workflow['repository']
  const ref = workflow['ref']
  const gitCommit = reservationRecord(dependency['digest'])['gitCommit']
  const sha512 = reservationRecord(subject['digest'])['sha512']
  const invocation = reservationRecord(run['metadata'])['invocationId']
  const repositoryMatch =
    typeof repositoryUrl === 'string'
      ? /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/u.exec(
          repositoryUrl,
        )
      : undefined
  if (
    !repositoryMatch ||
    typeof ref !== 'string' ||
    !ref.startsWith('refs/heads/') ||
    !isReservationSha(gitCommit) ||
    dependency['uri'] !== 'git+' + repositoryUrl + '@' + ref ||
    typeof subject['name'] !== 'string' ||
    typeof sha512 !== 'string' ||
    !/^[a-f0-9]{128}$/u.test(sha512) ||
    typeof invocation !== 'string' ||
    !validReservationInvocation(invocation, String(repositoryUrl))
  ) {
    return undefined
  }
  return {
    gitCommit,
    invocation,
    ref,
    repository: repositoryMatch[1]!,
    sha512,
    subject: subject['name'],
  }
}

function validReservationInvocation(
  invocation: string,
  repositoryUrl: string,
): boolean {
  const prefix = repositoryUrl + '/actions/runs/'
  if (!invocation.startsWith(prefix)) {
    return false
  }
  // Require positive decimal run and attempt numbers without URL suffixes.
  const runMatch = /^([1-9]\d*)\/attempts\/([1-9]\d*)$/u.exec(
    invocation.slice(prefix.length),
  )
  if (
    !runMatch ||
    !Number.isSafeInteger(Number(runMatch[1])) ||
    !Number.isSafeInteger(Number(runMatch[2]))
  ) {
    return false
  }
  return true
}
