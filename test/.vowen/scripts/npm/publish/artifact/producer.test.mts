import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { PrepareNpmArtifactProducerOptions } from '../../../../../../.vowen/scripts/npm/publish/artifact/producer.mts'
import type { ReleaseArtifactProducer } from '../../../../../../.vowen/scripts/release/record/model.mts'

const MOCK_KEY = Symbol.for('vowen.test.producerMocks')

interface ProducerMockState {
  readRecord: (
    identity: unknown,
  ) => Promise<ReleaseArtifactProducer | undefined>
  writeRecord: (
    identity: unknown,
    producer: ReleaseArtifactProducer,
  ) => Promise<ReleaseArtifactProducer>
  requestGithub: (
    endpoint: string,
    options?: Record<string, unknown>,
  ) => Promise<Buffer>
  runCapture: (
    command: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  readArtifact: (expected: unknown) => Promise<{
    packageBytes: Buffer
    verifierBytes: Buffer
    receipt: {
      runId: number
      runAttempt: number
      sourceSha: string
      packageSha256: string
      verifierSha256: string
      darwinSigning: []
    }
  }>
}

function unconfiguredMock(name: string): never {
  throw new Error(`Unexpected call to unconfigured mock: ${name}`)
}

const mockState: ProducerMockState = {
  readArtifact: async () => unconfiguredMock('readArtifact'),
  readRecord: async () => unconfiguredMock('readRecord'),
  requestGithub: async () => unconfiguredMock('requestGithub'),
  runCapture: async () => unconfiguredMock('runCapture'),
  writeRecord: async () => unconfiguredMock('writeRecord'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:producer-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.producerMocks')]
          export const rootPath = '/mock/repo/root'
          export async function runCapture(command, args, cwd) {
            return state.runCapture(command, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:producer-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.producerMocks')]
          export async function requestGithubDispatchApi(endpoint, options) {
            return state.requestGithub(endpoint, options)
          }
          export async function downloadGithubDispatchApi() {
            throw new Error('Unexpected downloadGithubDispatchApi call in unit test')
          }
        `,
      }
    }
    if (url === 'mock:producer-artifact-record') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.producerMocks')]
          export async function readNpmReleaseArtifactProducer(identity) {
            return state.readRecord(identity)
          }
          export async function recordNpmReleaseArtifactProducer(identity, producer) {
            return state.writeRecord(identity, producer)
          }
        `,
      }
    }
    if (url === 'mock:producer-verify') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.producerMocks')]
          export async function readNpmReleaseArtifact(expected) {
            return state.readArtifact(expected)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      parent.endsWith('/.vowen/scripts/npm/publish/artifact/producer.mts') ||
      parent.endsWith('/.vowen/scripts/npm/publish/artifact/select.mts')
    ) {
      if (specifier === '../../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:producer-shared' }
      }
      if (specifier === '../../../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:producer-github-dispatch' }
      }
      if (specifier === '../../../release/record/artifact.mts') {
        return { shortCircuit: true, url: 'mock:producer-artifact-record' }
      }
      if (specifier === './verify.mts') {
        return { shortCircuit: true, url: 'mock:producer-verify' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { prepareNpmArtifactProducer } =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/producer.mts')

test.after(() => {
  hooks.deregister()
})

const SOURCE_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const EXPECTED = {
  appleTeamId: 'TEAM123456',
  packageName: 'vowen',
  packageVersion: '1.2.3',
  repository: 'vowen-org/vowen',
  sourceSha: SOURCE_SHA,
  workflowPath: '.github/workflows/release-npm.yml',
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function makeRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_repository: { full_name: EXPECTED.repository },
    head_sha: SOURCE_SHA.toUpperCase(),
    id: 501,
    name: 'Release npm',
    path: EXPECTED.workflowPath,
    repository: { full_name: EXPECTED.repository },
    run_attempt: 2,
    status: 'completed',
    ...overrides,
  }
}

function makeVerifiedArtifact(runId = 501, runAttempt = 2) {
  const packageBytes = Buffer.from('packed-tgz')
  const verifierBytes = Buffer.from('verifier-js')
  return {
    packageBytes,
    receipt: {
      darwinSigning: [] as [],
      packageSha256: sha256Hex(packageBytes),
      runAttempt,
      runId,
      sourceSha: SOURCE_SHA,
      verifierSha256: sha256Hex(verifierBytes),
    },
    verifierBytes,
  }
}

function configureDefaultDispatchFlow(options?: {
  runId?: number
  qualificationRunAttempt?: number
  producerAttempt?: number
  artifactId?: number
}) {
  const runId = options?.runId ?? 501
  const qualificationRunAttempt = options?.qualificationRunAttempt ?? 2
  const producerAttempt = options?.producerAttempt ?? 2
  const artifactId = options?.artifactId ?? 777
  const records: ReleaseArtifactProducer[] = []
  let current: ReleaseArtifactProducer | undefined

  mockState.readRecord = async () => current
  mockState.writeRecord = async (_identity, producer) => {
    current = { ...producer }
    records.push(current)
    return current
  }
  mockState.runCapture = async (_command, _args, cwd) => {
    assert.equal(cwd, '/mock/repo/root')
    return {
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        conclusion: 'success',
        databaseId: runId,
        event: 'workflow_dispatch',
        headSha: SOURCE_SHA,
        name: 'Release npm',
        status: 'completed',
      }),
    }
  }
  mockState.requestGithub = async (endpoint, reqOptions) => {
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/workflows/release-npm.yml/dispatches`
    ) {
      assert.equal(reqOptions?.['method'], 'POST')
      return Buffer.from(JSON.stringify({ workflow_run_id: runId }))
    }
    if (endpoint === `repos/${EXPECTED.repository}/actions/runs/${runId}`) {
      return Buffer.from(
        JSON.stringify(
          makeRunPayload({ id: runId, run_attempt: qualificationRunAttempt }),
        ),
      )
    }
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/runs/${runId}/attempts/${qualificationRunAttempt}`
    ) {
      return Buffer.from(
        JSON.stringify(
          makeRunPayload({ id: runId, run_attempt: qualificationRunAttempt }),
        ),
      )
    }
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/runs/${runId}/attempts/${qualificationRunAttempt}/jobs?per_page=100&page=1`
    ) {
      return Buffer.from(
        JSON.stringify({
          jobs: [
            {
              conclusion: 'success',
              head_sha: SOURCE_SHA,
              id: 88,
              name: 'Build signed npm artifact',
              run_attempt: producerAttempt,
              run_id: runId,
              status: 'completed',
            },
          ],
          total_count: 1,
        }),
      )
    }
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/runs/${runId}/artifacts?per_page=100&page=1`
    ) {
      return Buffer.from(
        JSON.stringify({
          artifacts: [
            {
              expired: false,
              id: artifactId,
              name: `npm-release-${SOURCE_SHA}-${runId}-${producerAttempt}`,
            },
          ],
          total_count: 1,
        }),
      )
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  mockState.readArtifact = async () =>
    makeVerifiedArtifact(runId, producerAttempt)

  return {
    artifactId,
    producerAttempt,
    qualificationRunAttempt,
    records,
    runId,
  }
}

test('prepareNpmArtifactProducer dispatches, watches, selects, and records using default dependencies', async t => {
  const flow = configureDefaultDispatchFlow()
  const prepared = await prepareNpmArtifactProducer(EXPECTED)
  t.after(async () => {
    await prepared.cleanup()
  })

  assert.equal(prepared.selected.runId, flow.runId)
  assert.equal(prepared.selected.artifactId, flow.artifactId)
  assert.equal(
    prepared.selected.qualificationRunAttempt,
    flow.qualificationRunAttempt,
  )
  assert.equal(prepared.selected.runAttempt, flow.producerAttempt)
  assert.equal(flow.records.length, 3)
  assert.equal(flow.records[0]?.runId, undefined)
  assert.equal(flow.records[1]?.runId, flow.runId)
  assert.equal(flow.records[2]?.artifactId, flow.artifactId)

  const tarballPath = await prepared.packTarball(
    EXPECTED.packageName,
    EXPECTED.packageVersion,
  )
  assert.ok(tarballPath)
})

test('prepareNpmArtifactProducer rejects invalid expectations before touching dependencies', async () => {
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer({
        ...EXPECTED,
        appleTeamId: 'bad',
      }),
    /Invalid npm artifact receipt\./,
  )
})

test('prepareNpmArtifactProducer handles dispatch response and existing producer record errors', async () => {
  for (const badBody of [
    'not-json',
    '[]',
    JSON.stringify({ workflow_run_id: 0 }),
    JSON.stringify({ workflow_run_id: '501' }),
  ]) {
    await assert.rejects(
      () =>
        prepareNpmArtifactProducer(EXPECTED, {
          dispatchId: () => 'dispatch-1',
          readRecord: async () => undefined,
          request: async () => Buffer.from(badBody),
          writeRecord: async (_id, producer) => producer,
        }),
      /GitHub did not return the dispatched npm workflow run ID\./,
    )
  }

  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        readRecord: async () => ({
          dispatchId: 'dispatch-1',
          workflowPath: EXPECTED.workflowPath,
        }),
      }),
    /The npm artifact dispatch outcome is unknown\./,
  )

  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        readRecord: async () => ({
          dispatchId: 'dispatch-1',
          runId: 501,
          workflowPath: '.github/workflows/other.yml',
        }),
      }),
    /The saved npm artifact workflow path does not match\./,
  )
})

test('prepareNpmArtifactProducer resumes recorded artifact selection and validates selection identity', async t => {
  const baseProducer: ReleaseArtifactProducer = {
    artifactId: 777,
    dispatchId: 'dispatch-1',
    qualificationRunAttempt: 2,
    runAttempt: 2,
    runId: 501,
    workflowPath: EXPECTED.workflowPath,
  }

  const prepared = await prepareNpmArtifactProducer(EXPECTED, {
    readArtifact: async () => makeVerifiedArtifact(501, 2),
    readRecord: async () => baseProducer,
  })
  t.after(async () => {
    await prepared.cleanup()
  })
  assert.equal(prepared.selected.artifactId, 777)

  // Incomplete recorded producer fields fail.
  for (const field of ['qualificationRunAttempt', 'runAttempt'] as const) {
    const incomplete = { ...baseProducer }
    delete incomplete[field]
    await assert.rejects(
      () =>
        prepareNpmArtifactProducer(EXPECTED, {
          readRecord: async () => incomplete,
        }),
      /The npm artifact producer selection is incomplete\./,
    )
  }

  // Recorded selection rejects if selectArtifact is invoked with changed runId or attempt.
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        prepare: async (selected, opts) => {
          assert.ok(opts?.selectArtifact)
          await opts.selectArtifact({ ...selected, runId: 999 })
          throw new Error('unreachable')
        },
        readRecord: async () => baseProducer,
      }),
    /The npm artifact selection identity changed\./,
  )
})

test('prepareNpmArtifactProducer validates run responses and watcher outputs', async () => {
  const existingProducer: ReleaseArtifactProducer = {
    dispatchId: 'dispatch-1',
    runId: 501,
    workflowPath: EXPECTED.workflowPath,
  }

  // Missing runId when writeRecord drops it during dispatch.
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        dispatchId: () => 'dispatch-1',
        readRecord: async () => undefined,
        request: async () =>
          Buffer.from(JSON.stringify({ workflow_run_id: 501 })),
        writeRecord: async (_id, producer) => ({
          dispatchId: producer.dispatchId,
          workflowPath: producer.workflowPath,
        }),
      }),
    /The npm artifact producer run ID is missing\./,
  )

  for (const invalidJson of ['{', '[]']) {
    await assert.rejects(
      () =>
        prepareNpmArtifactProducer(EXPECTED, {
          readRecord: async () => existingProducer,
          request: async () => Buffer.from(invalidJson),
        }),
      /The npm artifact workflow run response is invalid\./,
    )
  }

  for (const badRun of [
    makeRunPayload({ id: 999 }),
    makeRunPayload({ event: 'push' }),
    makeRunPayload({ path: '.github/workflows/other.yml' }),
    makeRunPayload({ repository: null }),
    makeRunPayload({ repository: { full_name: 'other/repo' } }),
    makeRunPayload({ head_repository: null }),
    makeRunPayload({ head_repository: { full_name: 'other/repo' } }),
    makeRunPayload({ head_sha: '0'.repeat(40) }),
    makeRunPayload({ name: '' }),
  ]) {
    await assert.rejects(
      () =>
        prepareNpmArtifactProducer(EXPECTED, {
          readRecord: async () => existingProducer,
          request: async () => Buffer.from(JSON.stringify(badRun)),
        }),
      /The npm artifact workflow run identity is invalid\./,
    )
  }

  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        cwd: '/custom/cwd',
        readRecord: async () => existingProducer,
        request: async () => Buffer.from(JSON.stringify(makeRunPayload())),
        watch: async config => {
          assert.equal(config.cwd, '/custom/cwd')
          return { headSha: SOURCE_SHA, runId: 999 }
        },
      }),
    /The npm artifact workflow watcher returned another run\./,
  )

  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(EXPECTED, {
        readRecord: async () => existingProducer,
        request: async () => Buffer.from(JSON.stringify(makeRunPayload())),
        watch: async () => ({ headSha: 'f'.repeat(40), runId: 501 }),
      }),
    /The npm artifact workflow watcher returned another source\./,
  )
})

test('prepareNpmArtifactProducer cleans up prepared artifact if post-prepare validation or writeRecord fails', async () => {
  const existingProducer: ReleaseArtifactProducer = {
    dispatchId: 'dispatch-1',
    runId: 501,
    workflowPath: EXPECTED.workflowPath,
  }

  const makeValidOptions = (
    overrides?: Partial<PrepareNpmArtifactProducerOptions>,
  ): PrepareNpmArtifactProducerOptions => ({
    readRecord: async () => existingProducer,
    request: async () => Buffer.from(JSON.stringify(makeRunPayload())),
    watch: async () => ({ headSha: SOURCE_SHA, runId: 501 }),
    ...overrides,
  })

  // Missing runId in prepareAndRecordNpmArtifactSelection.
  let runIdReads = 0
  const disappearingRunIdProducer: ReleaseArtifactProducer = {
    dispatchId: 'dispatch-1',
    get runId() {
      runIdReads += 1
      return runIdReads <= 6 ? 501 : undefined
    },
    workflowPath: EXPECTED.workflowPath,
  }
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(
        EXPECTED,
        makeValidOptions({
          readRecord: async () => disappearingRunIdProducer,
        }),
      ),
    /The npm artifact producer run ID is missing\./,
  )

  // Post-prepare selection identity mismatch triggers cleanup.
  let cleanedOnMismatch = false
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(
        EXPECTED,
        makeValidOptions({
          prepare: async selected => ({
            cleanup: async () => {
              cleanedOnMismatch = true
            },
            packTarball: async () => '/tmp/pkg.tgz',
            packageSha256: 'c'.repeat(64),
            selected: {
              ...selected,
              artifactId: 777,
              packageName: 'different-package',
              runAttempt: 2,
            },
          }),
        }),
      ),
    /The prepared npm artifact selection identity changed\./,
  )
  assert.equal(cleanedOnMismatch, true)

  // writeRecord failure triggers cleanup and rethrows original error.
  let cleanedOnWriteFail = false
  await assert.rejects(
    () =>
      prepareNpmArtifactProducer(
        EXPECTED,
        makeValidOptions({
          prepare: async selected => ({
            cleanup: async () => {
              cleanedOnWriteFail = true
            },
            packTarball: async () => '/tmp/pkg.tgz',
            packageSha256: 'c'.repeat(64),
            selected: {
              ...selected,
              artifactId: 777,
              runAttempt: 2,
            },
          }),
          writeRecord: async () => {
            throw new Error('Ledger write failed.')
          },
        }),
      ),
    /Ledger write failed\./,
  )
  assert.equal(cleanedOnWriteFail, true)
})
