import type {
  ActionsLock,
  ActionsLockDependency,
  ActionsReference,
} from './types.mts'
import type { WorkflowSource } from './sources.mts'
import { isActionsCommitDigest } from './refs.mts'
import { checkActionsLockCoverage } from './coverage.mts'

export interface ProjectedWorkflowSource {
  readonly workflowPath: string
  readonly sourcePath: string
  readonly role: WorkflowSource['role']
  readonly raw: string
  readonly reference: ActionsReference
  readonly declaredRef: string | undefined
  readonly owner: string | undefined
  readonly repository: string | undefined
  readonly subpath: string | undefined
  readonly commit: string | undefined
  readonly key: string | undefined
  readonly error: string | undefined
}

export function projectWorkflowSources(
  lock: ActionsLock,
  workflowPath: string,
  sources: readonly WorkflowSource[],
): readonly ProjectedWorkflowSource[] {
  if (!lock.workflows.has(workflowPath)) {
    throw new Error(
      `workflow is not onboarded in actions.lock: ${workflowPath}`,
    )
  }
  return sources.map(source => projectSource(lock, source))
}

function projectSource(
  lock: ActionsLock,
  source: WorkflowSource,
): ProjectedWorkflowSource {
  const reference = source.reference
  const base = {
    workflowPath: source.workflowPath,
    sourcePath: source.sourcePath,
    role: source.role,
    raw: source.raw,
    reference,
    declaredRef: reference.ref,
    owner: reference.owner,
    repository: reference.repository,
    subpath: reference.subpath,
    key: reference.key,
  }
  if (
    reference.kind === 'local-reusable-workflow' ||
    reference.kind === 'same-repository'
  ) {
    return { ...base, commit: undefined, error: undefined }
  }
  if (
    reference.kind === 'docker' ||
    reference.kind === 'expression' ||
    reference.kind === 'local'
  ) {
    return {
      ...base,
      commit: undefined,
      error: `reference cannot be projected: ${source.raw}`,
    }
  }
  if (
    reference.kind !== 'external-action' &&
    reference.kind !== 'reusable-workflow'
  ) {
    return {
      ...base,
      commit: undefined,
      error: reference.reason ?? 'invalid action reference',
    }
  }
  const workflowRoots = lock.workflows.get(source.workflowPath)
  if (!workflowRoots) {
    return projectUnonboardedSource(base, source)
  }
  const coverage = checkActionsLockCoverage(lock, source.workflowPath, [
    source.raw,
  ])
  if (coverage.error || coverage.missing.length > 0) {
    return {
      ...base,
      commit: undefined,
      error: coverage.error ?? `workflow lock does not cover ${source.raw}`,
    }
  }
  const key = resolveWorkflowKey(lock, workflowRoots, reference)
  if (!key) {
    return {
      ...base,
      commit: undefined,
      error: `workflow lock does not cover ${source.raw}`,
    }
  }
  const dependency = lock.dependencies.get(key)
  if (!dependency) {
    return {
      ...base,
      commit: undefined,
      error: `workflow lock entry is missing ${key}`,
    }
  }
  return { ...base, key, commit: dependency.commit, error: undefined }
}

function projectUnonboardedSource(
  base: Omit<ProjectedWorkflowSource, 'commit' | 'error'>,
  source: WorkflowSource,
): ProjectedWorkflowSource {
  const ref = source.reference.ref!
  if (isFullCommitReference(ref)) {
    const algorithm = ref.length === 40 ? 'sha1' : 'sha256'
    return {
      ...base,
      commit: `${algorithm}-${ref.toLowerCase()}`,
      error: undefined,
    }
  }
  return {
    ...base,
    commit: undefined,
    error: `unonboarded workflow reference must use a full commit digest: ${source.workflowPath}: ${source.raw}`,
  }
}

function resolveWorkflowKey(
  lock: ActionsLock,
  roots: readonly string[],
  reference: ActionsReference,
): string | undefined {
  const exactRoot = findExactRoot(lock, roots, reference)
  if (exactRoot.found) {
    if (exactRoot.key) {
      return exactRoot.key
    }
    if (!isFullCommitReference(reference.ref!)) {
      return undefined
    }
  }
  if (isFullCommitReference(reference.ref!)) {
    return findDigestMatch(lock, roots, reference)
  }
  if (!reference.owner || !reference.repository || !reference.ref) {
    return undefined
  }
  const owner = reference.owner.toLowerCase()
  const repository = reference.repository.toLowerCase()
  const candidateKeys = matchingDirectKeys(
    lock,
    roots,
    owner,
    repository,
    reference.ref,
  )
  if (candidateKeys.length === 1) {
    return candidateKeys[0]
  }
  if (candidateKeys.length > 1) {
    return undefined
  }
  return findReachableKey(lock, roots, owner, repository, reference.ref)
}

function matchingDirectKeys(
  lock: ActionsLock,
  roots: readonly string[],
  owner: string,
  repository: string,
  ref: string,
): string[] {
  return roots.filter(key => {
    const dependency = lock.dependencies.get(key)
    return (
      dependency?.owner.toLowerCase() === owner &&
      dependency.repository.toLowerCase() === repository &&
      dependency.ref === ref
    )
  })
}

function findReachableKey(
  lock: ActionsLock,
  roots: readonly string[],
  owner: string,
  repository: string,
  ref: string,
): string | undefined {
  const pending = roots.flatMap(key => lock.dependencies.get(key)?.uses ?? [])
  const visited = new Set<string>()
  while (pending.length > 0) {
    const key = pending.pop()!
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    const dependency: ActionsLockDependency | undefined =
      lock.dependencies.get(key)
    if (!dependency) {
      continue
    }
    if (
      dependency.owner.toLowerCase() === owner &&
      dependency.repository.toLowerCase() === repository &&
      dependency.ref === ref
    ) {
      return key
    }
    pending.push(...dependency.uses)
  }
  return undefined
}

function findDigestMatch(
  lock: ActionsLock,
  roots: readonly string[],
  reference: ActionsReference,
): string | undefined {
  if (!reference.owner || !reference.repository) {
    return undefined
  }
  const matchingRoots = roots.filter(key => {
    const dependency = lock.dependencies.get(key)
    return (
      dependency?.owner.toLowerCase() === reference.owner!.toLowerCase() &&
      dependency.repository.toLowerCase() ===
        reference.repository!.toLowerCase() &&
      refMatchesDependency(reference.ref!, dependency)
    )
  })
  return matchingRoots.toSorted()[0]
}

function isFullCommitReference(ref: string): boolean {
  return /^[a-fA-F0-9]{40}$/.test(ref) || /^[a-fA-F0-9]{64}$/.test(ref)
}

function findExactRoot(
  lock: ActionsLock,
  roots: readonly string[],
  reference: ActionsReference,
): { readonly found: boolean; readonly key: string | undefined } {
  if (!reference.key || !roots.includes(reference.key)) {
    return { found: false, key: undefined }
  }
  const dependency = lock.dependencies.get(reference.key)
  if (!dependency) {
    return { found: false, key: undefined }
  }
  if (
    /^[a-fA-F0-9]{40}$/.test(reference.ref!) ||
    /^[a-fA-F0-9]{64}$/.test(reference.ref!)
  ) {
    return {
      found: true,
      key: refMatchesDependency(reference.ref!, dependency)
        ? reference.key
        : undefined,
    }
  }
  return { found: true, key: reference.key }
}

function refMatchesDependency(
  ref: string,
  dependency: ActionsLockDependency,
): boolean {
  if (/^[a-fA-F0-9]{40}$/.test(ref) || /^[a-fA-F0-9]{64}$/.test(ref)) {
    const digest = `${ref.length === 40 ? 'sha1' : 'sha256'}-${ref.toLowerCase()}`
    return (
      isActionsCommitDigest(dependency.commit) &&
      dependency.commit.toLowerCase() === digest
    )
  }
  return true
}
