import process from 'node:process'
import { readFileSync } from 'node:fs'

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
  const ref = process.env['GITHUB_REF']
  const repository = process.env['GITHUB_REPOSITORY']
  if (
    !repository ||
    event.repository?.full_name !== repository ||
    !event.repository?.default_branch ||
    ref !== `refs/heads/${event.repository.default_branch}` ||
    process.env['GITHUB_WORKFLOW_REF'] !==
      `${repository}/.github/workflows/publish-npm.yml@${ref}` ||
    !/^[a-f\d]{40}$/u.test(process.env['GITHUB_SHA'] ?? '')
  ) {
    throw new Error(
      'Reserved coverage source is invalid. Where: publish dispatch. Saw: an unverified source reference; wanted: the full dispatch SHA from the default branch. Fix: resume the reserved npm publish from its exact merged source.',
    )
  }
  return process.env['GITHUB_SHA']!
}

export function reservedCoverageHead(): string | undefined {
  const eventPath = process.env['GITHUB_EVENT_PATH']
  if (process.env['GITHUB_EVENT_NAME'] !== 'workflow_dispatch' || !eventPath) {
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
