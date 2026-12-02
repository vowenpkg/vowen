import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  ReleaseRecordSnapshot,
  ReleaseRecordStore,
} from '../../../../../.vowen/scripts/release/record/github.mts'
import {
  reserveReleaseRecord,
  transitionReleaseRecord,
  updateReleaseArtifactProducer,
} from '../../../../../.vowen/scripts/release/record/model.mts'
import type {
  ReleaseArtifactProducer,
  ReleaseIdentity,
  ReleaseRecord,
} from '../../../../../.vowen/scripts/release/record/model.mts'

const MOCK_STORE_KEY = Symbol.for('vowen.test.artifactDefaultStore')

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:artifact-npm-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function npmReleaseRecordStore() {
            return globalThis[Symbol.for('vowen.test.artifactDefaultStore')]
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './npm.mts' &&
      context.parentURL?.endsWith('/.vowen/scripts/release/record/artifact.mts')
    ) {
      return { shortCircuit: true, url: 'mock:artifact-npm-store' }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_STORE_KEY]
})

const { readNpmReleaseArtifactProducer, recordNpmReleaseArtifactProducer } =
  await import('../../../../../.vowen/scripts/release/record/artifact.mts')

const IDENTITY: ReleaseIdentity = {
  name: 'vowen',
  registry: 'npm',
  sourceSha: 'a'.repeat(40),
  version: '1.2.3',
}

const DISPATCH_PRODUCER: ReleaseArtifactProducer = {
  dispatchId: '11111111-1111-4111-8111-111111111111',
  workflowPath: '.github/workflows/npm-artifact.yml',
}

const WITH_RUN_PRODUCER: ReleaseArtifactProducer = {
  ...DISPATCH_PRODUCER,
  runId: 5001,
}

const SELECTED_PRODUCER: ReleaseArtifactProducer = {
  ...WITH_RUN_PRODUCER,
  artifactId: 9001,
  qualificationRunAttempt: 2,
  runAttempt: 1,
}

function makeMemoryStore(initial?: ReleaseRecordSnapshot): {
  store: ReleaseRecordStore
  writes: Array<{
    previous: ReleaseRecordSnapshot | undefined
    record: ReleaseRecord
  }>
} {
  let current = initial
  const writes: Array<{
    previous: ReleaseRecordSnapshot | undefined
    record: ReleaseRecord
  }> = []
  const store: ReleaseRecordStore = {
    async read() {
      return current
    },
    async write(record, previous) {
      writes.push({ previous, record })
      current = { record, sha: `sha-${writes.length}` }
      return current
    },
  }
  return { store, writes }
}

test('readNpmReleaseArtifactProducer requires an existing valid non-abandoned reservation', async () => {
  const { store: emptyStore } = makeMemoryStore(undefined)
  await assert.rejects(
    () => readNpmReleaseArtifactProducer(IDENTITY, { store: emptyStore }),
    /Reserve the npm release before preparing its artifact\./,
  )

  const mismatchRecord = reserveReleaseRecord({
    ...IDENTITY,
    version: '9.9.9',
  })
  const { store: mismatchStore } = makeMemoryStore({
    record: mismatchRecord,
    sha: 'sha-1',
  })
  await assert.rejects(
    () => readNpmReleaseArtifactProducer(IDENTITY, { store: mismatchStore }),
    /differs from the reserved identity/,
  )

  const abandonedRecord = transitionReleaseRecord(
    reserveReleaseRecord(IDENTITY),
    'abandoned',
    { reason: 'superseded' },
  )
  const { store: abandonedStore } = makeMemoryStore({
    record: abandonedRecord,
    sha: 'sha-1',
  })
  await assert.rejects(
    () => readNpmReleaseArtifactProducer(IDENTITY, { store: abandonedStore }),
    /permanently abandoned/,
  )
})

test('readNpmReleaseArtifactProducer returns undefined or parsed producer', async () => {
  const reserved = reserveReleaseRecord(IDENTITY)
  const { store: noProducerStore } = makeMemoryStore({
    record: reserved,
    sha: 'sha-1',
  })
  assert.equal(
    await readNpmReleaseArtifactProducer(IDENTITY, { store: noProducerStore }),
    undefined,
  )

  const withProducer = updateReleaseArtifactProducer(
    reserved,
    DISPATCH_PRODUCER,
  )
  const { store: withProducerStore } = makeMemoryStore({
    record: withProducer,
    sha: 'sha-2',
  })
  assert.deepEqual(
    await readNpmReleaseArtifactProducer(IDENTITY, {
      store: withProducerStore,
    }),
    DISPATCH_PRODUCER,
  )
})

test('recordNpmReleaseArtifactProducer validates input, checks reservation, and skips no-op writes', async () => {
  const { store: emptyStore } = makeMemoryStore(undefined)
  await assert.rejects(
    () =>
      recordNpmReleaseArtifactProducer(
        IDENTITY,
        { dispatchId: 'not-a-uuid', workflowPath: 'bad.yml' },
        { store: emptyStore },
      ),
    TypeError,
  )

  await assert.rejects(
    () =>
      recordNpmReleaseArtifactProducer(IDENTITY, DISPATCH_PRODUCER, {
        store: emptyStore,
      }),
    /Reserve the npm release before recording its producer\./,
  )

  const mismatchRecord = reserveReleaseRecord({
    ...IDENTITY,
    sourceSha: 'b'.repeat(40),
  })
  const { store: mismatchStore } = makeMemoryStore({
    record: mismatchRecord,
    sha: 'sha-1',
  })
  await assert.rejects(
    () =>
      recordNpmReleaseArtifactProducer(IDENTITY, DISPATCH_PRODUCER, {
        store: mismatchStore,
      }),
    /differs from the reserved identity/,
  )

  const reserved = reserveReleaseRecord(IDENTITY)
  const { store, writes } = makeMemoryStore({
    record: reserved,
    sha: 'sha-0',
  })

  const first = await recordNpmReleaseArtifactProducer(
    IDENTITY,
    DISPATCH_PRODUCER,
    { store },
  )
  assert.deepEqual(first, DISPATCH_PRODUCER)
  assert.equal(writes.length, 1)

  // Re-recording the exact same producer does not write again.
  const repeated = await recordNpmReleaseArtifactProducer(
    IDENTITY,
    { ...DISPATCH_PRODUCER },
    { store },
  )
  assert.deepEqual(repeated, DISPATCH_PRODUCER)
  assert.equal(writes.length, 1)

  // Advancing monotonically: dispatch -> runId -> selected artifact coordinates.
  const withRun = await recordNpmReleaseArtifactProducer(
    IDENTITY,
    WITH_RUN_PRODUCER,
    { store },
  )
  assert.deepEqual(withRun, WITH_RUN_PRODUCER)
  assert.equal(writes.length, 2)

  const advanced = await recordNpmReleaseArtifactProducer(
    IDENTITY,
    SELECTED_PRODUCER,
    { store },
  )
  assert.deepEqual(advanced, SELECTED_PRODUCER)
  assert.equal(writes.length, 3)
  assert.deepEqual(
    await readNpmReleaseArtifactProducer(IDENTITY, { store }),
    SELECTED_PRODUCER,
  )
})

test('read and record fall back to npmReleaseRecordStore when options.store is omitted', async () => {
  const reserved = reserveReleaseRecord(IDENTITY)
  const { store } = makeMemoryStore({ record: reserved, sha: 'sha-default' })
  ;(globalThis as Record<PropertyKey, unknown>)[MOCK_STORE_KEY] = store

  assert.equal(await readNpmReleaseArtifactProducer(IDENTITY), undefined)
  const recorded = await recordNpmReleaseArtifactProducer(
    IDENTITY,
    DISPATCH_PRODUCER,
  )
  assert.deepEqual(recorded, DISPATCH_PRODUCER)
  assert.deepEqual(
    await readNpmReleaseArtifactProducer(IDENTITY),
    DISPATCH_PRODUCER,
  )
})
