import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parse } from 'yaml'

export interface ReleaseCiRun {
  databaseId: number
  event: string
  headSha: string
  status: string
  workflowName: string
  attempt: number
}

export interface ReleaseCiJob {
  name: string
  status: string
  conclusion: string | null
}

export function selectReleaseCiRun(
  runs: readonly ReleaseCiRun[],
  sha: string,
): ReleaseCiRun | undefined {
  return runs
    .filter(
      run =>
        run.event === 'push' &&
        run.headSha === sha &&
        run.workflowName === 'ci: gates' &&
        Number.isSafeInteger(run.databaseId) &&
        run.databaseId > 0,
    )
    .toSorted((left, right) => right.databaseId - left.databaseId)[0]
}

export function requiredReleaseCiJobs(workflowText: string): string[] {
  const workflow: unknown = parse(workflowText)
  if (!isPlainObject(workflow) || !isPlainObject(workflow['jobs']))
    throw new Error('Trusted CI workflow has no jobs')
  const jobs = workflow['jobs']
  if (
    !isPlainObject(jobs['check']) ||
    (!isPlainObject(jobs['test']) && !isPlainObject(jobs['validate']))
  )
    throw new Error('Trusted CI workflow lacks correctness jobs')
  const names: string[] = []
  for (const id of ['check', 'test', 'validate']) {
    const job = jobs[id]
    if (job === undefined) continue
    if (!isPlainObject(job) || typeof job['name'] !== 'string')
      throw new Error('Trusted CI job has no name')
    const name = job['name']
    if (id === 'test') {
      const strategy = job['strategy']
      const matrix = isPlainObject(strategy) ? strategy['matrix'] : undefined
      const operatingSystems = isPlainObject(matrix) ? matrix['os'] : undefined
      if (
        !Array.isArray(operatingSystems) ||
        !operatingSystems.length ||
        operatingSystems.some(os => typeof os !== 'string') ||
        !name.includes('${{ matrix.os }}')
      )
        throw new Error('Trusted test matrix is unsupported')
      for (const os of operatingSystems)
        names.push(name.replace('${{ matrix.os }}', os))
    } else names.push(name)
  }
  return names
}

export function classifyReleaseCiJobs(
  jobs: readonly ReleaseCiJob[],
  requiredNames: readonly string[],
): 'green' | 'pending' | 'red' {
  if (!requiredNames.length) return 'red'
  for (const name of requiredNames) {
    const matching = jobs.filter(job => job.name === name)
    if (matching.length !== 1) return 'red'
    if (matching[0]!.status !== 'completed') return 'pending'
    if (matching[0]!.conclusion !== 'success') return 'red'
  }
  return 'green'
}
