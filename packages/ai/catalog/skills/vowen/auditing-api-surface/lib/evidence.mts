import { readFileSync } from 'node:fs'

import { assertSkillRepositoryPath } from '../../_shared/scripts/repository-paths.mts'

export interface ConsumerEvidence {
  readonly repo: string
  readonly revision: string
  readonly subpaths: readonly string[]
}

function isConsumerEvidenceRecord(
  record: unknown,
  seen: ReadonlySet<string>,
): record is ConsumerEvidence {
  if (record === null || typeof record !== 'object') {
    return false
  }
  const value = record as Partial<ConsumerEvidence>
  return (
    typeof value.repo === 'string' &&
    /^[a-z0-9][a-z0-9._-]*$/iu.test(value.repo) &&
    typeof value.revision === 'string' &&
    /^[a-f0-9]{40}$/iu.test(value.revision) &&
    Array.isArray(value.subpaths) &&
    value.subpaths.every(
      (subpath: unknown) => typeof subpath === 'string' && subpath.length > 0,
    ) &&
    !seen.has(value.repo)
  )
}

export function parseConsumerEvidence(
  text: string,
  packageName: string,
): ConsumerEvidence[] {
  const value: unknown = JSON.parse(text)
  if (
    value === null ||
    typeof value !== 'object' ||
    !('package' in value) ||
    value.package !== packageName ||
    !('consumers' in value) ||
    !Array.isArray(value.consumers)
  ) {
    throw new TypeError(
      'Consumer evidence is invalid. Where: evidence document. Saw an incompatible document, wanted the audited package and a consumers array. Fix: capture evidence for this package.',
    )
  }
  const records: ConsumerEvidence[] = []
  const seen = new Set<string>()
  for (const record of value.consumers as unknown[]) {
    if (!isConsumerEvidenceRecord(record, seen)) {
      throw new TypeError(
        'Consumer evidence is invalid. Where: consumer record. Saw invalid or duplicate metadata, wanted a repository name, full commit SHA, and subpath strings. Fix: regenerate the consumer report.',
      )
    }
    seen.add(record.repo)
    records.push({
      repo: record.repo,
      revision: record.revision,
      subpaths: record.subpaths,
    })
  }
  return records
}

export function readConsumerEvidence(config: {
  readonly file: string | undefined
  readonly packageName: string
  readonly repoRoot: string
}): ConsumerEvidence[] {
  if (config.file === undefined) {
    return []
  }
  const file = assertSkillRepositoryPath(config.repoRoot, config.file)
  return parseConsumerEvidence(readFileSync(file, 'utf8'), config.packageName)
}
