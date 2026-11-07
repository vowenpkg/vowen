import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export const STAGING_BRANCH_PREFIX = 'staging/'
export const STAGING_BRANCH_MAX_LENGTH = 200
export const STAGING_COMMIT_TYPES = [
  'build',
  'chore',
  'ci',
  'docs',
  'feat',
  'fix',
  'perf',
  'refactor',
  'revert',
  'style',
  'test',
] as const

export function stagingBranchFromSubject(subject: string): string {
  const match =
    /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9]+(?:-[a-z0-9]+)*)\))?!?: (?<description>[^\r\n]+)$/u.exec(
      subject,
    )
  const groups = match?.groups
  if (
    !groups ||
    !STAGING_COMMIT_TYPES.some(type => type === groups['type']) ||
    /[\u0000-\u001f\u007f]/u.test(subject)
  ) {
    throw new Error(
      'Staging subject is invalid. Where: commit subject. Saw: unsupported Conventional Commit grammar. Fix: use type(scope): lowercase words with single spaces or hyphens.',
    )
  }
  const descriptionText = groups['description']!
  const description = descriptionText
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
  const normalizedDescriptionText = normalizePath(descriptionText)
  if (
    !description ||
    descriptionText !== descriptionText.toLowerCase() ||
    descriptionText.trim() !== descriptionText ||
    normalizedDescriptionText !== descriptionText ||
    normalizedDescriptionText.split('/').includes('..')
  ) {
    throw new Error(
      'Staging description is invalid. Where: commit subject. Saw: an empty slug, uppercase text, or unsafe path. Fix: use a lowercase Conventional Commit description.',
    )
  }
  const branch = [
    STAGING_BRANCH_PREFIX.slice(0, -1),
    groups['type'],
    groups['scope'],
    description,
  ]
    .filter(Boolean)
    .join('/')
  if (branch.length > STAGING_BRANCH_MAX_LENGTH) {
    throw new Error(
      'Staging branch is too long. Where: commit subject. Saw: branch exceeds 200 characters. Fix: shorten the description.',
    )
  }
  return branch
}

export function assertStagingBranch(branch: string): void {
  const segments = branch.split('/')
  if (
    (segments.length !== 3 && segments.length !== 4) ||
    segments[0] !== STAGING_BRANCH_PREFIX.slice(0, -1) ||
    !STAGING_COMMIT_TYPES.some(type => type === segments[1]) ||
    !segments
      .slice(2)
      .every(segment => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(segment)) ||
    branch.length > STAGING_BRANCH_MAX_LENGTH
  ) {
    throw new Error(
      'Staging ref is invalid. Where: branch. Saw: noncanonical staging path. Fix: derive the branch with staging:create.',
    )
  }
}
