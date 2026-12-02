import { isDeepStrictEqual } from 'node:util'

import type { ReleaseRecordStore } from './github.mts'
import {
  assertReleaseIdentity,
  parseReleaseRecord,
  updateReleaseArtifactProducer,
} from './model.mts'
import type { ReleaseArtifactProducer, ReleaseIdentity } from './model.mts'
import { npmReleaseRecordStore } from './npm.mts'
import { parseReleaseArtifactProducer } from './producer.mts'

export async function readNpmReleaseArtifactProducer(
  identity: ReleaseIdentity,
  options: { store?: ReleaseRecordStore | undefined } = {},
): Promise<ReleaseArtifactProducer | undefined> {
  const store = options.store ?? (await npmReleaseRecordStore())
  const snapshot = await store.read(identity)
  if (!snapshot) {
    throw new Error('Reserve the npm release before preparing its artifact.')
  }
  const record = parseReleaseRecord(snapshot.record)
  assertReleaseIdentity(record, identity)
  return record.artifactProducer === undefined
    ? undefined
    : parseReleaseArtifactProducer(record.artifactProducer)
}

export async function recordNpmReleaseArtifactProducer(
  identity: ReleaseIdentity,
  producer: ReleaseArtifactProducer,
  options: { store?: ReleaseRecordStore | undefined } = {},
): Promise<ReleaseArtifactProducer> {
  const selected = parseReleaseArtifactProducer(producer)
  const store = options.store ?? (await npmReleaseRecordStore())
  const previous = await store.read(identity)
  if (!previous) {
    throw new Error('Reserve the npm release before recording its producer.')
  }
  const record = parseReleaseRecord(previous.record)
  assertReleaseIdentity(record, identity)
  if (isDeepStrictEqual(record.artifactProducer, selected)) {
    return selected
  }
  await store.write(updateReleaseArtifactProducer(record, selected), previous)
  return selected
}
