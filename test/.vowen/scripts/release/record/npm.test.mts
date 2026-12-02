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
} from '../../../../../.vowen/scripts/release/record/model.mts'
import type {
  ReleaseIdentity,
  ReleaseRecord,
} from '../../../../../.vowen/scripts/release/record/model.mts'

interface NpmRecordMockState {
  createStoreHandler: () => Promise<ReleaseRecordStore>
  repositoryHandler: () => Promise<string>
  requestHandler: (
    endpoint: string,
    options?: { body?: unknown | undefined; method?: string | undefined },
  ) => Promise<{ status: number; data: unknown }>
  runCaptureCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.releaseRecordNpmMocks')
const PARENT_SUFFIX = '/.vowen/scripts/release/record/npm.mts'

const SOURCE_SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const INTEGRITY_A = `sha1-${'c'.repeat(40)}`
const INTEGRITY_B = `sha1-${'d'.repeat(40)}`

function makeIdentity(
  overrides: Partial<ReleaseIdentity> = {},
): ReleaseIdentity {
  return {
    registry: 'npm',
    name: '@vowen/pkg',
    version: '1.2.3',
    sourceSha: SOURCE_SHA,
    ...overrides,
  }
}

function createMemoryStore(
  initial?: ReleaseRecordSnapshot,
): ReleaseRecordStore & {
  writes: Array<{
    record: ReleaseRecord
    previous?: ReleaseRecordSnapshot | undefined
  }>
} {
  let current = initial
  let seq = 0
  const writes: Array<{
    record: ReleaseRecord
    previous?: ReleaseRecordSnapshot | undefined
  }> = []
  return {
    writes,
    async read() {
      return current
    },
    async write(record, previous) {
      writes.push({ record, previous })
      seq += 1
      current = { record, sha: `blob-${seq}` }
      return current
    },
  }
}

let activeStore: ReleaseRecordStore = createMemoryStore()

const mockState: NpmRecordMockState = {
  createStoreHandler: async () => activeStore,
  repositoryHandler: async () => 'acme/vowen',
  requestHandler: async () => ({
    status: 200,
    data: {
      sha: SOURCE_SHA,
      commit: { verification: { verified: true } },
    },
  }),
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: `${SOURCE_SHA}\n` }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-record-npm-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordNpmMocks')]
          export async function createReleaseRecordStore() {
            return await state.createStoreHandler()
          }
          export async function releaseRecordRequest(endpoint, options) {
            return await state.requestHandler(endpoint, options)
          }
          export async function resolveReleaseRecordRepository() {
            return await state.repositoryHandler()
          }
        `,
      }
    }
    if (url === 'mock:release-record-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordNpmMocks')]
          export const rootPath = '/mock-repo-root'
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return await state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.endsWith(PARENT_SUFFIX)) {
      return nextResolve(specifier, context)
    }
    if (specifier === './github.mts') {
      return { shortCircuit: true, url: 'mock:release-record-npm-github' }
    }
    if (specifier === '../../registry/shared.mts') {
      return { shortCircuit: true, url: 'mock:release-record-npm-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  abandonNpmRelease,
  assertNpmReleaseNotAbandoned,
  authorizeNpmReleaseApproval,
  beginNpmReleaseUpload,
  ensureNpmReleaseRecord,
  finishNpmReleaseUpload,
  npmReleaseRecordStore,
  npmReleaseSourceSha,
  recordNpmReleasePublished,
  reserveNpmReleaseIdentity,
} = await import('../../../../../.vowen/scripts/release/record/npm.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('npmReleaseRecordStore resets on initialization failure and caches on success', async () => {
  mockState.createStoreHandler = async () => {
    throw new Error('store init failed')
  }
  await assert.rejects(() => npmReleaseRecordStore(), {
    message: 'store init failed',
  })

  let createCount = 0
  const proxyStore: ReleaseRecordStore = {
    read: identity => activeStore.read(identity),
    write: (record, previous) => activeStore.write(record, previous),
  }
  mockState.createStoreHandler = async () => {
    createCount += 1
    return proxyStore
  }

  const first = await npmReleaseRecordStore()
  const second = await npmReleaseRecordStore()
  assert.equal(first, proxyStore)
  assert.equal(second, first)
  assert.equal(createCount, 1)
})

test('npmReleaseSourceSha handles peeled tags, lightweight tags, git errors, and invalid SHAs', async () => {
  mockState.runCaptureCalls = []
  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  await assert.rejects(() => npmReleaseSourceSha('1.2.3'), {
    message: 'Cannot read the reserved npm source tag v1.2.3.',
  })
  assert.deepEqual(mockState.runCaptureCalls[0], {
    cmd: 'git',
    args: [
      'ls-remote',
      '--tags',
      'origin',
      'refs/tags/v1.2.3',
      'refs/tags/v1.2.3^{}',
    ],
    cwd: '/mock-repo-root',
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${OTHER_SHA}\trefs/tags/v1.2.3\n${SOURCE_SHA}\trefs/tags/v1.2.3^{}\n`,
  })
  assert.equal(await npmReleaseSourceSha('1.2.3'), SOURCE_SHA)

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${OTHER_SHA}\trefs/tags/v1.2.3\n`,
  })
  assert.equal(await npmReleaseSourceSha('1.2.3'), OTHER_SHA)

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'not-a-sha\trefs/tags/v1.2.3\n',
  })
  await assert.rejects(() => npmReleaseSourceSha('1.2.3'), {
    message: 'Reserved npm source tag v1.2.3 is missing or invalid.',
  })
})

test('ensureNpmReleaseRecord reads existing or reserves from verified remote tag', async () => {
  const id = makeIdentity()
  const existingSnapshot: ReleaseRecordSnapshot = {
    record: reserveReleaseRecord(id),
    sha: 'blob-existing',
  }
  const customStore = createMemoryStore(existingSnapshot)
  assert.equal(
    await ensureNpmReleaseRecord(id, { store: customStore }),
    existingSnapshot,
  )

  const emptyStore = createMemoryStore()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${OTHER_SHA}\trefs/tags/v1.2.3\n`,
  })
  await assert.rejects(
    () => ensureNpmReleaseRecord(id, { store: emptyStore }),
    {
      message: 'Release source differs from the reserved remote tag.',
    },
  )

  activeStore = createMemoryStore()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\trefs/tags/v1.2.3^{}\n`,
  })
  const reserved = await ensureNpmReleaseRecord(id)
  assert.equal(reserved.record.state, 'reserved')
  assert.equal(reserved.record.sourceSha, SOURCE_SHA)
})

test('assertNpmReleaseNotAbandoned allows missing/active records and rejects abandoned', async () => {
  const id = makeIdentity()
  activeStore = createMemoryStore()
  await assertNpmReleaseNotAbandoned(id)

  const reserved = reserveReleaseRecord(id)
  activeStore = createMemoryStore({ record: reserved, sha: 'blob-1' })
  await assertNpmReleaseNotAbandoned(id)

  const abandoned = transitionReleaseRecord(reserved, 'abandoned', {
    reason: 'withdrawn',
  })
  activeStore = createMemoryStore({ record: abandoned, sha: 'blob-2' })
  await assert.rejects(() => assertNpmReleaseNotAbandoned(id), {
    message: `${id.name}@${id.version} is permanently abandoned. Reserve a higher version.`,
  })
})

test('reserveNpmReleaseIdentity checks existing record, local HEAD, and GitHub commit signature', async () => {
  const id = makeIdentity()
  const existingSnapshot: ReleaseRecordSnapshot = {
    record: reserveReleaseRecord(id),
    sha: 'blob-existing',
  }
  activeStore = createMemoryStore(existingSnapshot)
  assert.equal(await reserveNpmReleaseIdentity(id), existingSnapshot)

  // Local HEAD failure or mismatch
  activeStore = createMemoryStore()
  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  await assert.rejects(() => reserveNpmReleaseIdentity(id), {
    message:
      'Release reservation requires the exact checked-out source commit.',
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${OTHER_SHA}\n`,
  })
  await assert.rejects(() => reserveNpmReleaseIdentity(id), {
    message:
      'Release reservation requires the exact checked-out source commit.',
  })

  // Unverified commit signature
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\n`,
  })
  mockState.repositoryHandler = async () => 'acme/vowen'
  mockState.requestHandler = async () => ({
    status: 200,
    data: {
      sha: SOURCE_SHA,
      commit: { verification: { verified: false } },
    },
  })
  await assert.rejects(() => reserveNpmReleaseIdentity(id), {
    message:
      'GitHub has not verified the signature of the release reservation.',
  })

  // Verified commit succeeds
  mockState.requestHandler = async endpoint => {
    assert.equal(endpoint, `repos/acme/vowen/commits/${SOURCE_SHA}`)
    return {
      status: 200,
      data: {
        sha: SOURCE_SHA,
        commit: { verification: { verified: true } },
      },
    }
  }
  const reserved = await reserveNpmReleaseIdentity(id)
  assert.equal(reserved.record.state, 'reserved')
})

test('upload, stage, approval, publish, and abandon flows cover all transitions', async () => {
  const id = makeIdentity()
  const store = createMemoryStore()
  activeStore = store
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\trefs/tags/v1.2.3\n`,
  })

  const uploading = await beginNpmReleaseUpload(id, INTEGRITY_A)
  assert.equal(uploading.record.state, 'uploading')
  assert.equal(uploading.record.integrity, INTEGRITY_A)

  await finishNpmReleaseUpload(uploading)
  const afterFinish = await store.read(id)
  assert.equal(afterFinish?.record.state, 'staged')

  // Approval from uploading transitions through staged -> approving
  activeStore = createMemoryStore({
    record: uploading.record,
    sha: uploading.sha,
  })
  await authorizeNpmReleaseApproval(id, 'stage-1', INTEGRITY_A)
  const approvingSnapshot = await activeStore.read(id)
  assert.equal(approvingSnapshot?.record.state, 'approving')
  assert.equal(approvingSnapshot?.record.stageId, 'stage-1')

  // Idempotent approval retry with same stageId and integrity
  await authorizeNpmReleaseApproval(id, 'stage-1', INTEGRITY_A)

  // Mismatched approval retry throws
  await assert.rejects(
    () => authorizeNpmReleaseApproval(id, 'stage-2', INTEGRITY_A),
    { message: 'Approval retry differs from its durable stage authorization.' },
  )
  await assert.rejects(
    () => authorizeNpmReleaseApproval(id, 'stage-1', INTEGRITY_B),
    { message: 'Approval retry differs from its durable stage authorization.' },
  )

  // Approval directly from staged
  const stagedStore = createMemoryStore(afterFinish)
  activeStore = stagedStore
  await authorizeNpmReleaseApproval(id, 'stage-2', INTEGRITY_A)
  assert.equal((await stagedStore.read(id))?.record.state, 'approving')

  // recordNpmReleasePublished: missing record throws
  activeStore = createMemoryStore()
  await assert.rejects(() => recordNpmReleasePublished(id), {
    message: 'Published release lacks a durable approval authorization.',
  })

  // recordNpmReleasePublished: approving -> published, then idempotent
  activeStore = createMemoryStore(approvingSnapshot)
  await recordNpmReleasePublished(id)
  const publishedSnapshot = await activeStore.read(id)
  assert.equal(publishedSnapshot?.record.state, 'published')
  await recordNpmReleasePublished(id)

  // abandonNpmRelease: empty reason throws
  await assert.rejects(() => abandonNpmRelease(id, '   '), {
    message: 'Abandoning a release requires a reason.',
  })

  // abandonNpmRelease: missing record ensures reservation then abandons
  activeStore = createMemoryStore()
  const abandonedFromMissing = await abandonNpmRelease(
    id,
    'aborted before upload',
  )
  assert.equal(abandonedFromMissing.state, 'abandoned')
  assert.equal(abandonedFromMissing.reason, 'aborted before upload')

  // abandonNpmRelease: already abandoned returns existing record
  const alreadyAbandoned = await abandonNpmRelease(id, 'another reason')
  assert.equal(alreadyAbandoned.revision, abandonedFromMissing.revision)
})
