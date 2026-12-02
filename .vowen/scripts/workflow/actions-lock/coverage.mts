import { parseActionReference } from './refs.mts'
import type { ActionsLock, ActionsReference, CoverageResult } from './types.mts'

export function checkActionsLockCoverage(
  lock: ActionsLock,
  workflow: string,
  references: readonly string[],
): CoverageResult {
  const roots = lock.workflows.get(workflow)
  if (roots === undefined) {
    return {
      covered: false,
      workflow,
      missing: [],
      error: 'workflow is not onboarded in actions.lock',
    }
  }
  const rootSet = new Set(roots)
  const missing = new Set<string>()
  const reusableRoots = new Set<string>()
  for (const raw of references) {
    const coverage = checkReferenceCoverage(lock, rootSet, raw)
    if (coverage.error) {
      return {
        covered: false,
        workflow,
        missing: [...missing],
        error: coverage.error,
      }
    }
    for (const key of coverage.missing) {
      missing.add(key)
    }
    for (const key of coverage.reusableRoots) {
      reusableRoots.add(key)
    }
  }
  const visited = new Set<string>()
  const pending = [...rootSet].filter(key => !reusableRoots.has(key))
  while (pending.length > 0) {
    const key = pending.pop()!
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    const dependency = lock.dependencies.get(key)
    if (!dependency) {
      missing.add(key)
      continue
    }
    for (const child of dependency.uses) {
      pending.push(child)
    }
  }
  return {
    covered: missing.size === 0,
    workflow,
    missing: [...missing].toSorted(),
  }
}

interface ReferenceCoverage {
  readonly error?: string | undefined
  readonly missing: readonly string[]
  readonly reusableRoots: readonly string[]
}

function checkReferenceCoverage(
  lock: ActionsLock,
  roots: ReadonlySet<string>,
  raw: string,
): ReferenceCoverage {
  const reference = parseActionReference(raw)
  if (reference.kind === 'invalid') {
    return {
      error: `${raw}: ${reference.reason}`,
      missing: [],
      reusableRoots: [],
    }
  }
  if (reference.kind === 'expression') {
    return {
      error: 'dynamic references cannot be covered by actions.lock',
      missing: [],
      reusableRoots: [],
    }
  }
  if (reference.kind === 'local') {
    return {
      error:
        'local action references must use $/ paths for actions.lock coverage',
      missing: [],
      reusableRoots: [],
    }
  }
  if (
    reference.kind !== 'external-action' &&
    reference.kind !== 'reusable-workflow'
  ) {
    return { missing: [], reusableRoots: [] }
  }
  return matchReferenceRoot(lock, roots, reference)
}

function matchReferenceRoot(
  lock: ActionsLock,
  roots: ReadonlySet<string>,
  reference: ActionsReference,
): ReferenceCoverage {
  const key = reference.key!
  if (isFullCommitReference(reference.ref!)) {
    const match = findShaRoot(lock, roots, reference)
    if (match.status === 'ambiguous') {
      return {
        error: `ambiguous lock entries match ${reference.raw}`,
        missing: [],
        reusableRoots: [],
      }
    }
    return {
      missing: match.status === 'missing' ? [key] : [],
      reusableRoots: reference.kind === 'reusable-workflow' ? match.keys : [],
    }
  }
  const missing = roots.has(key) && lock.dependencies.has(key) ? [] : [key]
  return {
    missing,
    reusableRoots: reference.kind === 'reusable-workflow' ? [key] : [],
  }
}

interface ShaRootMatch {
  readonly status: 'matched' | 'missing' | 'ambiguous'
  readonly keys: readonly string[]
}

function isFullCommitReference(ref: string): boolean {
  return /^[a-fA-F0-9]{40}$/.test(ref) || /^[a-fA-F0-9]{64}$/.test(ref)
}

function findShaRoot(
  lock: ActionsLock,
  roots: ReadonlySet<string>,
  reference: ActionsReference,
): ShaRootMatch {
  const ref = reference.ref!
  const digest = `${ref.length === 40 ? 'sha1' : 'sha256'}-${ref.toLowerCase()}`
  const identities = new Set<string>()
  const matches: string[] = []
  for (const key of roots) {
    const dependency = lock.dependencies.get(key)
    if (
      dependency &&
      dependency.owner.toLowerCase() === reference.owner?.toLowerCase() &&
      dependency.repository.toLowerCase() ===
        reference.repository?.toLowerCase() &&
      dependency.commit.toLowerCase() === digest
    ) {
      matches.push(key)
      identities.add(
        `${dependency.hostname}\u0000${dependency.ownerId}\u0000${dependency.repositoryId}`,
      )
    }
  }
  if (identities.size > 1) {
    return { status: 'ambiguous', keys: matches }
  }
  return {
    status: identities.size === 1 ? 'matched' : 'missing',
    keys: matches,
  }
}
