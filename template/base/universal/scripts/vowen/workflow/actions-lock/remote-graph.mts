import {
  parseActionsLockManifestYaml,
  parseCompositeActionManifestUses,
} from './manifests.mts'
import { parseActionReference } from './refs.mts'
import type { ActionsLock, ActionsLockDependency } from './types.mts'
import type { WorkflowSource } from './sources.mts'
import type {
  ActionsLockBlobReader,
  ActionsLockBlobRequest,
} from './github.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'

export interface RemoteActionsLockManifestSource {
  readonly workflowPath: string
  readonly source: WorkflowSource
}

interface PendingActionManifest {
  readonly dependency: ActionsLockDependency
  readonly directory: string
  readonly depth: number
}

const maximumRemoteGraphNodes = 10_000
const maximumRemoteGraphDepth = 10

interface LoadedActionManifest {
  readonly entry: PendingActionManifest
  readonly content: string | undefined
  readonly extension: 'yml' | 'yaml'
}

export async function verifyActionsLockRemoteCompositeGraph(config: {
  readonly lock: ActionsLock
  readonly sources: readonly RemoteActionsLockManifestSource[]
  readonly reader: ActionsLockBlobReader
  readonly compareExtraEdges: boolean
}): Promise<string[]> {
  const errors = new Set<string>()
  const pending = setupActionManifests(config.lock, config.sources, errors)
  const visitedManifests = new Set<string>()
  const verifiedDependencyKeys = new Set<string>()
  const actualEdges = new Map<string, Set<string>>()
  const graphState = { visitedNodes: 0 }

  while (pending.length > 0) {
    const batch = collectActionManifestBatch(
      pending,
      visitedManifests,
      graphState,
      errors,
    )
    if (batch.length === 0) {
      continue
    }
    const manifests = await readRemoteActionManifests(batch, config.reader)
    for (const manifest of manifests) {
      verifyRemoteActionManifest({
        manifest,
        lock: config.lock,
        pending,
        actualEdges,
        verifiedDependencyKeys,
        errors,
      })
    }
  }
  if (config.compareExtraEdges) {
    compareObservedActionEdges(
      config.lock,
      verifiedDependencyKeys,
      actualEdges,
      errors,
    )
  }
  return [...errors].toSorted()
}

function setupActionManifests(
  lock: ActionsLock,
  sources: readonly RemoteActionsLockManifestSource[],
  errors: Set<string>,
): PendingActionManifest[] {
  const pending: PendingActionManifest[] = []
  for (let i = 0, { length } = sources; i < length; i += 1) {
    const item = sources[i]!
    const reference = item.source.reference
    if (reference.kind !== 'external-action') {
      continue
    }
    const dependency = findDependency(lock, reference)
    if (!dependency) {
      errors.add(
        `${item.workflowPath}: ${reference.raw}: no matching actions.lock dependency`,
      )
      continue
    }
    pending.push({ dependency, directory: reference.subpath ?? '', depth: 0 })
  }
  return pending
}

function collectActionManifestBatch(
  pending: PendingActionManifest[],
  visited: Set<string>,
  state: { visitedNodes: number },
  errors: Set<string>,
): PendingActionManifest[] {
  const batch: PendingActionManifest[] = []
  while (pending.length > 0 && batch.length < 100) {
    const next = pending.pop()!
    const key = remoteManifestKey(next)
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    if (next.depth > maximumRemoteGraphDepth) {
      errors.add(
        `${next.dependency.key}: transitive action graph exceeds the ${maximumRemoteGraphDepth}-level limit`,
      )
      continue
    }
    state.visitedNodes += 1
    if (state.visitedNodes > maximumRemoteGraphNodes) {
      throw new Error(
        `remote actions.lock graph exceeds the ${maximumRemoteGraphNodes}-manifest limit`,
      )
    }
    batch.push(next)
  }
  return batch
}

async function readRemoteActionManifests(
  entries: readonly PendingActionManifest[],
  reader: ActionsLockBlobReader,
): Promise<LoadedActionManifest[]> {
  const primaryRequests = entries.map(entry =>
    actionManifestRequest(entry, 'yml'),
  )
  const primaryBlobs = await reader.readBlobs(primaryRequests)
  assertReadCount(primaryBlobs, primaryRequests)
  const loaded = entries.map((entry, index): LoadedActionManifest => ({
    entry,
    content: primaryBlobs[index]?.text,
    extension: 'yml',
  }))
  const fallbackIndexes = loaded.flatMap((manifest, index) =>
    manifest.content === undefined ? [index] : [],
  )
  if (fallbackIndexes.length === 0) {
    return loaded
  }
  const fallbackRequests = fallbackIndexes.map(index =>
    actionManifestRequest(entries[index]!, 'yaml'),
  )
  const fallbackBlobs = await reader.readBlobs(fallbackRequests)
  assertReadCount(fallbackBlobs, fallbackRequests)
  for (let index = 0; index < fallbackIndexes.length; index += 1) {
    const targetIndex = fallbackIndexes[index]!
    const blob = fallbackBlobs[index]
    if (blob) {
      loaded[targetIndex] = {
        entry: entries[targetIndex]!,
        content: blob.text,
        extension: 'yaml',
      }
    }
  }
  return loaded
}

function verifyRemoteActionManifest(config: {
  readonly manifest: LoadedActionManifest
  readonly lock: ActionsLock
  readonly pending: PendingActionManifest[]
  readonly actualEdges: Map<string, Set<string>>
  readonly verifiedDependencyKeys: Set<string>
  readonly errors: Set<string>
}): void {
  const { entry } = config.manifest
  if (config.manifest.content === undefined) {
    config.errors.add(
      `${entry.dependency.key}:${entry.directory || '.'}: action.yml or action.yaml is missing at the locked commit`,
    )
    return
  }
  const manifestPath = actionManifestPath(
    entry.directory,
    config.manifest.extension,
  )
  let uses: ReturnType<typeof parseCompositeActionManifestUses>
  try {
    uses = parseCompositeActionManifestUses(
      parseActionsLockManifestYaml(config.manifest.content, manifestPath),
      manifestPath,
    )
  } catch (error) {
    config.errors.add(
      `${entry.dependency.key}:${manifestPath}: ${errorMessage(error)}`,
    )
    return
  }
  config.verifiedDependencyKeys.add(entry.dependency.key)
  for (const use of uses.uses) {
    verifyRemoteActionUse({ ...config, entry, manifestPath, raw: use.raw })
  }
}

function verifyRemoteActionUse(config: {
  readonly entry: PendingActionManifest
  readonly manifestPath: string
  readonly raw: string
  readonly lock: ActionsLock
  readonly pending: PendingActionManifest[]
  readonly actualEdges: Map<string, Set<string>>
  readonly errors: Set<string>
}): void {
  const { entry, manifestPath, raw, errors } = config
  const reference = parseActionReference(raw)
  if (reference.kind === 'docker') {
    return
  }
  if (reference.kind === 'invalid') {
    errors.add(
      `${entry.dependency.key}:${manifestPath}: invalid nested use ${JSON.stringify(raw)}: ${reference.reason ?? 'invalid reference'}`,
    )
    return
  }
  if (reference.kind === 'expression' || reference.kind === 'local') {
    errors.add(
      `${entry.dependency.key}:${manifestPath}: nested use ${JSON.stringify(raw)} cannot be resolved in a pinned action graph`,
    )
    return
  }
  if (reference.kind === 'same-repository') {
    config.pending.push({
      dependency: entry.dependency,
      directory: reference.subpath!,
      depth: entry.depth + 1,
    })
    return
  }
  if (reference.kind !== 'external-action') {
    errors.add(
      `${entry.dependency.key}:${manifestPath}: nested use ${JSON.stringify(raw)} is not an action reference`,
    )
    return
  }
  const child = findDependency(config.lock, reference)
  if (!child) {
    errors.add(
      `${entry.dependency.key}:${manifestPath}: nested use ${JSON.stringify(raw)} has no actions.lock dependency`,
    )
    return
  }
  let edges = config.actualEdges.get(entry.dependency.key)
  if (!edges) {
    edges = new Set()
    config.actualEdges.set(entry.dependency.key, edges)
  }
  edges.add(child.key)
  if (!entry.dependency.uses.includes(child.key)) {
    errors.add(
      `${entry.dependency.key}: actions.lock is missing transitive edge ${child.key}`,
    )
  }
  config.pending.push({
    dependency: child,
    directory: reference.subpath ?? '',
    depth: entry.depth + 1,
  })
}

function compareObservedActionEdges(
  lock: ActionsLock,
  verifiedKeys: Set<string>,
  actualEdges: Map<string, Set<string>>,
  errors: Set<string>,
): void {
  for (const key of verifiedKeys) {
    const dependency = lock.dependencies.get(key)
    if (!dependency) {
      continue
    }
    const observed = actualEdges.get(key) ?? new Set<string>()
    for (const child of dependency.uses) {
      if (!observed.has(child)) {
        errors.add(`${key}: actions.lock lists unused transitive edge ${child}`)
      }
    }
  }
}

function actionManifestRequest(
  entry: PendingActionManifest,
  extension: 'yml' | 'yaml',
): ActionsLockBlobRequest {
  return {
    owner: entry.dependency.owner,
    repository: entry.dependency.repository,
    commit: digestOf(entry.dependency.commit),
    path: actionManifestPath(entry.directory, extension),
  }
}

function actionManifestPath(
  directory: string,
  extension: 'yml' | 'yaml',
): string {
  if (directory.endsWith('.yml') || directory.endsWith('.yaml')) {
    return directory
  }
  return `${directory ? `${directory}/` : ''}action.${extension}`
}

function findDependency(
  lock: ActionsLock,
  reference: ReturnType<typeof parseActionReference>,
): ActionsLockDependency | undefined {
  if (
    reference.kind !== 'external-action' &&
    reference.kind !== 'reusable-workflow'
  ) {
    return undefined
  }
  // Accept a full SHA-1 or SHA-256 object ID, each as fixed-width hex.
  if (/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(reference.ref!)) {
    const digest = reference.ref!.toLowerCase()
    const candidates = [...lock.dependencies.values()].filter(
      dependency =>
        dependency.owner.toLowerCase() === reference.owner!.toLowerCase() &&
        dependency.repository.toLowerCase() ===
          reference.repository!.toLowerCase() &&
        digestOf(dependency.commit).toLowerCase() === digest,
    )
    return candidates.length === 1 ? candidates[0] : undefined
  }
  return lock.dependencies.get(reference.key!)
}

function digestOf(commit: string): string {
  return commit.includes('-') ? commit.slice(commit.indexOf('-') + 1) : commit
}

function remoteManifestKey(entry: PendingActionManifest): string {
  return `${entry.dependency.repositoryId}\u0000${digestOf(entry.dependency.commit)}\u0000${entry.directory}`
}

function assertReadCount(
  blobs: readonly unknown[],
  requests: readonly ActionsLockBlobRequest[],
): void {
  if (blobs.length !== requests.length) {
    throw new Error('GitHub manifest reader returned an incomplete batch')
  }
}
