import {
  createReleaseRecordStore,
  releaseRecordRequest,
  resolveReleaseRecordRepository,
} from './github.mts'
import {
  assertReleaseIdentity,
  reserveReleaseRecord,
  transitionReleaseRecord,
} from './model.mts'
import type { ReleaseIdentity, ReleaseRecord } from './model.mts'
import type { ReleaseRecordSnapshot, ReleaseRecordStore } from './github.mts'
import { rootPath, runCapture } from '../../registry/shared.mts'

let storePromise: Promise<ReleaseRecordStore> | undefined

export function npmReleaseRecordStore(): Promise<ReleaseRecordStore> {
  storePromise ??= createReleaseRecordStore().catch(error => {
    storePromise = undefined
    throw error
  })
  return storePromise
}

export async function npmReleaseSourceSha(version: string): Promise<string> {
  const result = await runCapture(
    'git',
    [
      'ls-remote',
      '--tags',
      'origin',
      `refs/tags/v${version}`,
      `refs/tags/v${version}^{}`,
    ],
    rootPath,
  )
  if (result.code !== 0) {
    throw new Error(`Cannot read the reserved npm source tag v${version}.`)
  }
  const entries = new Map(
    result.stdout
      .trim()
      .split(/\r?\n/u)
      .map(line => {
        const { 0: sha, 1: ref } = line.trim().split(/\s+/u)
        return [ref, sha]
      }),
  )
  const sha =
    entries.get(`refs/tags/v${version}^{}`) ??
    entries.get(`refs/tags/v${version}`)
  // Only a complete Git SHA can bind a reservation to a source commit.
  if (!sha || !/^[a-f\d]{40}$/u.test(sha)) {
    throw new Error(
      `Reserved npm source tag v${version} is missing or invalid.`,
    )
  }
  return sha
}

export async function ensureNpmReleaseRecord(
  identity: ReleaseIdentity,
  options: { store?: ReleaseRecordStore | undefined } = {},
): Promise<ReleaseRecordSnapshot> {
  const config = { __proto__: null, ...options }
  const { store } = config
  const records = store ?? (await npmReleaseRecordStore())
  const existing = await records.read(identity)
  if (existing) {
    assertReleaseIdentity(existing.record, identity)
    return existing
  }
  if ((await npmReleaseSourceSha(identity.version)) !== identity.sourceSha) {
    throw new Error('Release source differs from the reserved remote tag.')
  }
  return records.write(reserveReleaseRecord(identity))
}

export async function assertNpmReleaseNotAbandoned(
  identity: ReleaseIdentity,
): Promise<void> {
  const existing = await (await npmReleaseRecordStore()).read(identity)
  if (existing) {
    assertReleaseIdentity(existing.record, identity)
  }
}

export async function beginNpmReleaseUpload(
  identity: ReleaseIdentity,
  integrity: string,
): Promise<ReleaseRecordSnapshot> {
  const records = await npmReleaseRecordStore()
  const previous = await ensureNpmReleaseRecord(identity, { store: records })
  return records.write(
    transitionReleaseRecord(previous.record, 'uploading', { integrity }),
    previous,
  )
}

export async function reserveNpmReleaseIdentity(
  identity: ReleaseIdentity,
): Promise<ReleaseRecordSnapshot> {
  const records = await npmReleaseRecordStore()
  const existing = await records.read(identity)
  if (existing) {
    assertReleaseIdentity(existing.record, identity)
    return existing
  }
  const head = await runCapture('git', ['rev-parse', 'HEAD'], rootPath)
  if (head.code !== 0 || head.stdout.trim() !== identity.sourceSha) {
    throw new Error(
      'Release reservation requires the exact checked-out source commit.',
    )
  }
  const repository = await resolveReleaseRecordRepository()
  const response = await releaseRecordRequest(
    `repos/${repository}/commits/${identity.sourceSha}`,
  )
  const commit = response.data as {
    sha?: string | undefined
    commit?:
      | {
          verification?: { verified?: boolean | undefined } | undefined
        }
      | undefined
  }
  if (
    commit.sha !== identity.sourceSha ||
    commit.commit?.verification?.verified !== true
  ) {
    throw new Error(
      'GitHub has not verified the signature of the release reservation.',
    )
  }
  return records.write(reserveReleaseRecord(identity))
}

export async function finishNpmReleaseUpload(
  snapshot: ReleaseRecordSnapshot,
): Promise<void> {
  await (
    await npmReleaseRecordStore()
  ).write(
    transitionReleaseRecord(snapshot.record, 'staged', {
      operation: snapshot.record.operation,
    }),
    snapshot,
  )
}

export async function authorizeNpmReleaseApproval(
  identity: ReleaseIdentity,
  stageId: string,
  integrity: string,
): Promise<void> {
  const records = await npmReleaseRecordStore()
  const previous = await ensureNpmReleaseRecord(identity, { store: records })
  let current = previous
  if (current.record.state === 'uploading') {
    current = await records.write(
      transitionReleaseRecord(current.record, 'staged', {
        operation: current.record.operation,
        integrity,
        stageId,
      }),
      current,
    )
  }
  if (
    current.record.state === 'approving' ||
    current.record.state === 'published'
  ) {
    if (
      current.record.stageId !== stageId ||
      current.record.integrity !== integrity
    ) {
      throw new Error(
        'Approval retry differs from its durable stage authorization.',
      )
    }
    return
  }
  await records.write(
    transitionReleaseRecord(current.record, 'approving', {
      stageId,
      integrity,
    }),
    current,
  )
}

export async function recordNpmReleasePublished(
  identity: ReleaseIdentity,
): Promise<void> {
  const records = await npmReleaseRecordStore()
  const previous = await records.read(identity)
  if (!previous) {
    throw new Error('Published release lacks a durable approval authorization.')
  }
  assertReleaseIdentity(previous.record, identity)
  if (previous.record.state === 'published') {
    return
  }
  await records.write(
    transitionReleaseRecord(previous.record, 'published', {
      operation: previous.record.operation,
    }),
    previous,
  )
}

export async function abandonNpmRelease(
  identity: ReleaseIdentity,
  reason: string,
): Promise<ReleaseRecord> {
  if (!reason.trim()) {
    throw new Error('Abandoning a release requires a reason.')
  }
  const records = await npmReleaseRecordStore()
  const previous = await records.read(identity)
  if (previous?.record.state === 'abandoned') {
    return previous.record
  }
  const current =
    previous ?? (await ensureNpmReleaseRecord(identity, { store: records }))
  assertReleaseIdentity(current.record, identity)
  return (
    await records.write(
      transitionReleaseRecord(current.record, 'abandoned', { reason }),
      current,
    )
  ).record
}
