import { readFileSync } from 'node:fs'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'

interface CoverageDispatchEvent {
  inputs?: Record<string, unknown> | undefined
  repository?:
    | {
        default_branch?: string | undefined
        full_name?: string | undefined
      }
    | undefined
}

function reservedCoverageReference(event: CoverageDispatchEvent): string {
  const ref = getEnvValue('GITHUB_REF')
  const repository = getEnvValue('GITHUB_REPOSITORY')
  if (
    !repository ||
    event.repository?.full_name !== repository ||
    !event.repository?.default_branch ||
    ref !== `refs/heads/${event.repository.default_branch}` ||
    getEnvValue('GITHUB_WORKFLOW_REF') !==
      `${repository}/.github/workflows/publish-npm.yml@${ref}` ||
    !/^[a-f\d]{40}$/u.test(getEnvValue('GITHUB_SHA') ?? '')
  ) {
    throw new Error(
      'Reserved coverage source is invalid. Where: publish dispatch. Saw: an unverified source reference; wanted: the full dispatch SHA from the default branch. Fix: resume the reserved npm publish from its exact merged source.',
    )
  }
  return getEnvValue('GITHUB_SHA')!
}

export function reservedCoverageHead(): string | undefined {
  const eventPath = getEnvValue('GITHUB_EVENT_PATH')
  if (getEnvValue('GITHUB_EVENT_NAME') !== 'workflow_dispatch' || !eventPath) {
    return undefined
  }
  const event = JSON.parse(
    readFileSync(eventPath, 'utf8'),
  ) as CoverageDispatchEvent
  const inputs = event.inputs
  if (
    inputs?.['resume-publish'] !== 'true' &&
    inputs?.['resume-publish'] !== true
  ) {
    return undefined
  }
  return reservedCoverageReference(event)
}
