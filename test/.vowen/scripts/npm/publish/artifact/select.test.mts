import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { NpmArtifactTransport } from '../../../../../../.vowen/scripts/npm/publish/artifact/read.mts'
import type { NpmArtifactSelectionExpectation } from '../../../../../../.vowen/scripts/npm/publish/artifact/select.mts'
import type { VerifiedNpmReleaseArtifact } from '../../../../../../.vowen/scripts/npm/publish/artifact/verify.mts'

const MOCK_KEY = Symbol.for('vowen.test.selectArtifactMocks')

interface SelectMockState {
  interceptDispatch: boolean
  interceptVerify: boolean
  requestHandler: (endpoint: string, options?: unknown) => Promise<Buffer>
  downloadHandler: (...args: unknown[]) => Promise<void>
  readArtifactHandler: (
    selected: unknown,
    options?: unknown,
  ) => Promise<VerifiedNpmReleaseArtifact>
}

const VALID_SHA = 'a'.repeat(40)
const VALID_HEX64 = 'b'.repeat(64)

const mockState: SelectMockState = {
  interceptDispatch: false,
  interceptVerify: false,
  requestHandler: async () => Buffer.from('{}'),
  downloadHandler: async () => undefined,
  readArtifactHandler: async () => ({
    packageBytes: Buffer.from('pkg'),
    verifierBytes: Buffer.from('verifier'),
    receipt: {
      runId: 42,
      runAttempt: 1,
      sourceSha: VALID_SHA,
      packageSha256: VALID_HEX64,
      verifierSha256: VALID_HEX64,
      darwinSigning: [],
    },
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:select-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            downloadGithubDispatchApi as realDownload,
            requestGithubDispatchApi as realRequest,
          } from ${JSON.stringify(
            new URL(
              '../../../../../../.vowen/scripts/registry/github-dispatch.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.selectArtifactMocks')]
          export function requestGithubDispatchApi(endpoint, options) {
            if (state.interceptDispatch) {
              return state.requestHandler(endpoint, options)
            }
            return realRequest(endpoint, options)
          }
          export function downloadGithubDispatchApi(...args) {
            if (state.interceptDispatch) {
              return state.downloadHandler(...args)
            }
            return realDownload(...args)
          }
        `,
      }
    }
    if (url === 'mock:select-verify') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readNpmReleaseArtifact as realRead } from ${JSON.stringify(
            new URL(
              '../../../../../../.vowen/scripts/npm/publish/artifact/verify.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.selectArtifactMocks')]
          export function readNpmReleaseArtifact(selected, options) {
            if (state.interceptVerify) {
              return state.readArtifactHandler(selected, options)
            }
            return realRead(selected, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/artifact/select.mts',
      )
    ) {
      if (specifier === '../../../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:select-github-dispatch' }
      }
      if (specifier === './verify.mts') {
        return { shortCircuit: true, url: 'mock:select-verify' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { NPM_ARTIFACT_PRODUCER_JOB_NAME, selectNpmReleaseArtifact } =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/select.mts')

test.after(() => {
  hooks.deregister()
})

const EXPECTED: NpmArtifactSelectionExpectation = {
  appleTeamId: 'TEAM123456',
  packageName: 'vowen',
  packageVersion: '1.2.3',
  qualificationRunAttempt: 3,
  repository: 'vowen-org/vowen',
  runId: 42,
  sourceSha: VALID_SHA.toUpperCase(),
  workflowPath: '.github/workflows/release.yml',
}

function validRunResponse(attempt = EXPECTED.qualificationRunAttempt) {
  return {
    id: EXPECTED.runId,
    run_attempt: attempt,
    head_sha: VALID_SHA,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    path: EXPECTED.workflowPath,
    repository: { full_name: EXPECTED.repository },
    head_repository: { full_name: EXPECTED.repository },
  }
}

function producerJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    name: NPM_ARTIFACT_PRODUCER_JOB_NAME,
    run_id: EXPECTED.runId,
    head_sha: VALID_SHA,
    run_attempt: 3,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  }
}

function fakeVerifiedArtifact(): VerifiedNpmReleaseArtifact {
  return {
    packageBytes: Buffer.from('pkg'),
    verifierBytes: Buffer.from('verifier'),
    receipt: {
      runId: EXPECTED.runId,
      runAttempt: 1,
      sourceSha: VALID_SHA,
      packageSha256: VALID_HEX64,
      verifierSha256: VALID_HEX64,
      darwinSigning: [],
    },
  }
}

function createTransport(
  routes: Record<string, unknown>,
): NpmArtifactTransport {
  return {
    download: async () => {
      throw new Error('Unexpected download call')
    },
    async json(endpoint: string): Promise<unknown> {
      if (!(endpoint in routes)) {
        throw new Error(`Unexpected endpoint: ${endpoint}`)
      }
      return routes[endpoint]
    },
  }
}

test('selectNpmReleaseArtifact uses default transport and readNpmReleaseArtifact when options are omitted', async t => {
  t.after(() => {
    mockState.interceptDispatch = false
    mockState.interceptVerify = false
  })
  mockState.interceptDispatch = true
  mockState.interceptVerify = true

  const seenEndpoints: Array<{ endpoint: string; deadlineMs?: number }> = []
  mockState.requestHandler = async (endpoint, options) => {
    const opts = options as { deadlineMs?: number } | undefined
    seenEndpoints.push({ endpoint, deadlineMs: opts?.deadlineMs })
    const prefix = `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}`
    if (endpoint === `${prefix}/attempts/3`) {
      return Buffer.from(JSON.stringify(validRunResponse(3)))
    }
    if (endpoint === `${prefix}/attempts/3/jobs?per_page=100&page=1`) {
      return Buffer.from(
        JSON.stringify({
          total_count: 1,
          jobs: [producerJob({ run_attempt: 3 })],
        }),
      )
    }
    if (endpoint === `${prefix}/artifacts?per_page=100&page=1`) {
      return Buffer.from(
        JSON.stringify({
          total_count: 1,
          artifacts: [
            {
              id: 777,
              name: `npm-release-${VALID_SHA}-${EXPECTED.runId}-3`,
              expired: false,
            },
          ],
        }),
      )
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }

  let verifiedArg: unknown
  mockState.readArtifactHandler = async selected => {
    verifiedArg = selected
    return fakeVerifiedArtifact()
  }

  const result = await selectNpmReleaseArtifact(EXPECTED)
  assert.equal(result.selected.artifactId, 777)
  assert.equal(result.selected.runAttempt, 3)
  assert.equal(result.selected.sourceSha, VALID_SHA)
  assert.deepEqual(verifiedArg, result.selected)
  assert.equal(seenEndpoints.length, 3)
  assert.ok(seenEndpoints.every(entry => typeof entry.deadlineMs === 'number'))
})

test('selectNpmReleaseArtifact walks back skipped/absent producer attempts and ignores unrelated artifacts', async () => {
  const prefix = `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}`
  const transport = createTransport({
    [`${prefix}/attempts/3`]: validRunResponse(3),
    // Attempt 3 has no producer job.
    [`${prefix}/attempts/3/jobs?per_page=100&page=1`]: {
      total_count: 1,
      jobs: [{ id: 1, name: 'Other job' }],
    },
    // Attempt 2 has a skipped producer job.
    [`${prefix}/attempts/2/jobs?per_page=100&page=1`]: {
      total_count: 1,
      jobs: [
        producerJob({
          run_attempt: 2,
          status: 'completed',
          conclusion: 'skipped',
        }),
      ],
    },
    // Attempt 1 has a valid producer job (with run_attempt omitted).
    [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
      total_count: 1,
      jobs: [producerJob({ run_attempt: undefined })],
    },
    [`${prefix}/artifacts?per_page=100&page=1`]: {
      total_count: 2,
      artifacts: [
        { id: 10, name: 'other-artifact', expired: true },
        {
          id: 555,
          name: `npm-release-${VALID_SHA}-${EXPECTED.runId}-1`,
          expired: false,
        },
      ],
    },
  })

  const verified = fakeVerifiedArtifact()
  const result = await selectNpmReleaseArtifact(EXPECTED, {
    transport,
    readArtifact: async selected => {
      assert.equal(selected.artifactId, 555)
      assert.equal(selected.runAttempt, 1)
      return verified
    },
  })

  assert.equal(result.selected.artifactId, 555)
  assert.equal(result.selected.runAttempt, 1)
  assert.equal(result.artifact, verified)
})

test('selectNpmReleaseArtifact validates jobs and artifacts listings', async () => {
  const prefix = `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}`
  const baseExpectation: NpmArtifactSelectionExpectation = {
    ...EXPECTED,
    qualificationRunAttempt: 1,
  }

  for (const badJobs of [
    null,
    [],
    { total_count: -1, jobs: [] },
    { total_count: 101, jobs: [] },
    { total_count: 1.5, jobs: [] },
    { total_count: 1, jobs: 'not-array' },
    { total_count: 1, jobs: [] },
    { total_count: 1, jobs: [null] },
  ]) {
    await assert.rejects(
      () =>
        selectNpmReleaseArtifact(baseExpectation, {
          transport: createTransport({
            [`${prefix}/attempts/1`]: validRunResponse(1),
            [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: badJobs,
          }),
          readArtifact: async () => fakeVerifiedArtifact(),
        }),
      /Invalid jobs (response|listing) during artifact selection\./,
    )
  }

  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          [`${prefix}/attempts/1`]: validRunResponse(1),
          [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
            total_count: 1,
            jobs: [producerJob({ run_attempt: 1 })],
          },
          [`${prefix}/artifacts?per_page=100&page=1`]: 'bad',
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Invalid artifacts response during artifact selection\./,
  )
})

test('selectNpmReleaseArtifact rejects duplicate, mismatched, failed, or missing producer jobs', async () => {
  const prefix = `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}`
  const baseExpectation: NpmArtifactSelectionExpectation = {
    ...EXPECTED,
    qualificationRunAttempt: 1,
  }

  // Duplicate producer jobs.
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          [`${prefix}/attempts/1`]: validRunResponse(1),
          [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
            total_count: 2,
            jobs: [
              producerJob({ id: 1, run_attempt: 1 }),
              producerJob({ id: 2, run_attempt: 1 }),
            ],
          },
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Duplicate producer jobs at attempt 1\./,
  )

  // Mismatched producer metadata.
  for (const override of [
    { id: 0 },
    { run_id: 999 },
    { head_sha: 123 },
    { head_sha: 'b'.repeat(40) },
    { run_attempt: 99 },
  ]) {
    await assert.rejects(
      () =>
        selectNpmReleaseArtifact(baseExpectation, {
          transport: createTransport({
            [`${prefix}/attempts/1`]: validRunResponse(1),
            [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
              total_count: 1,
              jobs: [producerJob({ run_attempt: 1, ...override })],
            },
          }),
          readArtifact: async () => fakeVerifiedArtifact(),
        }),
      /Producer identity differs at attempt 1\./,
    )
  }

  // Failed or incomplete producer job.
  for (const override of [
    { status: 'in_progress', conclusion: null },
    { status: 'completed', conclusion: 'failure' },
  ]) {
    await assert.rejects(
      () =>
        selectNpmReleaseArtifact(baseExpectation, {
          transport: createTransport({
            [`${prefix}/attempts/1`]: validRunResponse(1),
            [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
              total_count: 1,
              jobs: [producerJob({ run_attempt: 1, ...override })],
            },
          }),
          readArtifact: async () => fakeVerifiedArtifact(),
        }),
      /Producer attempt 1 did not succeed\./,
    )
  }

  // No producer found within 20 attempts (tests minimumAttempt clamping > 1).
  const highAttempt = 22
  const routes: Record<string, unknown> = {
    [`${prefix}/attempts/${highAttempt}`]: validRunResponse(highAttempt),
  }
  for (let attempt = highAttempt; attempt >= 3; attempt -= 1) {
    routes[`${prefix}/attempts/${attempt}/jobs?per_page=100&page=1`] = {
      total_count: 0,
      jobs: [],
    }
  }
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(
        { ...EXPECTED, qualificationRunAttempt: highAttempt },
        {
          transport: createTransport(routes),
          readArtifact: async () => fakeVerifiedArtifact(),
        },
      ),
    /No producer found within 20 attempts\./,
  )
})

test('selectNpmReleaseArtifact rejects invalid, expired, missing, or duplicate artifacts', async () => {
  const prefix = `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}`
  const baseExpectation: NpmArtifactSelectionExpectation = {
    ...EXPECTED,
    qualificationRunAttempt: 1,
  }
  const artifactName = `npm-release-${VALID_SHA}-${EXPECTED.runId}-1`
  const baseRoutes = {
    [`${prefix}/attempts/1`]: validRunResponse(1),
    [`${prefix}/attempts/1/jobs?per_page=100&page=1`]: {
      total_count: 1,
      jobs: [producerJob({ run_attempt: 1 })],
    },
  }

  // Invalid artifact ID.
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          ...baseRoutes,
          [`${prefix}/artifacts?per_page=100&page=1`]: {
            total_count: 1,
            artifacts: [{ id: -1, name: artifactName, expired: false }],
          },
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Invalid artifact ID in the run listing\./,
  )

  // Expired artifact.
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          ...baseRoutes,
          [`${prefix}/artifacts?per_page=100&page=1`]: {
            total_count: 1,
            artifacts: [{ id: 10, name: artifactName, expired: true }],
          },
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Artifact for producer attempt 1 expired\./,
  )

  // Missing matching artifact.
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          ...baseRoutes,
          [`${prefix}/artifacts?per_page=100&page=1`]: {
            total_count: 0,
            artifacts: [],
          },
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Found 0 artifacts for producer attempt 1; expected one\./,
  )

  // Duplicate matching artifacts.
  await assert.rejects(
    () =>
      selectNpmReleaseArtifact(baseExpectation, {
        transport: createTransport({
          ...baseRoutes,
          [`${prefix}/artifacts?per_page=100&page=1`]: {
            total_count: 2,
            artifacts: [
              { id: 10, name: artifactName, expired: false },
              { id: 11, name: artifactName, expired: false },
            ],
          },
        }),
        readArtifact: async () => fakeVerifiedArtifact(),
      }),
    /Found 2 artifacts for producer attempt 1; expected one\./,
  )
})
