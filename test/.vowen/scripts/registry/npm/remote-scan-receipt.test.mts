import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { createZipArchive } from '../../../../../.vowen/scripts/artifact/zip.mts'
import {
  NPM_SCAN_RECEIPT_FILE,
  npmScanReceiptArtifactName,
} from '../../../../../.vowen/scripts/npm/scan/receipt.mts'
import type { NpmRemoteScanReceipt } from '../../../../../.vowen/scripts/npm/scan/receipt.mts'

const MOCK_KEY = Symbol.for('vowen.test.remoteScanReceiptMocks')

interface MockState {
  gitRemoteUrl: string
  jsonHandler: (endpoint: string) => unknown
  downloadHandler: (
    endpoint: string,
    destination: string,
    maxBytes: number,
  ) => void
}

const mockState: MockState = {
  gitRemoteUrl: 'https://github.com/vowen/vowen.git',
  jsonHandler: endpoint => {
    throw new Error(`Unexpected githubJson call: ${endpoint}`)
  },
  downloadHandler: endpoint => {
    throw new Error(`Unexpected download call: ${endpoint}`)
  },
}

;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/remote-scan-receipt.mts',
      )
    ) {
      if (specifier === '../github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:remote-scan-github-dispatch' }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:remote-scan-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:remote-scan-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.remoteScanReceiptMocks')]
          export async function requestGithubDispatchApi(endpoint) {
            return Buffer.from(JSON.stringify(state.jsonHandler(endpoint)), 'utf8')
          }
          export async function downloadGithubDispatchApi(endpoint, destination, maxBytes) {
            state.downloadHandler(endpoint, destination, maxBytes)
          }
        `,
      }
    }
    if (url === 'mock:remote-scan-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.remoteScanReceiptMocks')]
          export const rootPath = '/mock-repo'
          export async function runCapture() {
            return { code: 0, stdout: state.gitRemoteUrl + '\\n' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  discoverNpmRemoteScanReceipt,
  discoverNpmRemoteScanRun,
  verifyLocalNpmScanSource,
  verifyLocalNpmScanStageBinding,
  verifyNpmRemoteScanBinding,
  verifyNpmRemoteScanReceiptRun,
  verifyNpmRemoteScanRun,
  verifyNpmScanSourceBinding,
} =
  await import('../../../../../.vowen/scripts/registry/npm/remote-scan-receipt.mts')

test.after(() => {
  hooks.deregister()
})

const REPO = 'vowen/vowen'
const HEAD_SHA = 'a'.repeat(40)
const CHILD_SHA = 'b'.repeat(40)
const STAGE_SHA1 = 'c'.repeat(40)
const STAGE_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_STAGE_ID = '22222222-2222-4222-8222-222222222222'

function makeReceipt(
  overrides: Partial<NpmRemoteScanReceipt> = {},
): NpmRemoteScanReceipt {
  return {
    schemaVersion: 2,
    repository: REPO,
    workflow: 'publish-npm.yml',
    runId: 200,
    runAttempt: 1,
    sourceSha: HEAD_SHA,
    publishRunId: 100,
    packageName: '@vowen/pkg',
    packageVersion: '1.0.0',
    stageId: STAGE_ID,
    stageSha1: STAGE_SHA1,
    scanId: 'scan-1',
    verdict: 'passed',
    policy: {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 0,
      totalAlerts: 0,
      warnAlerts: 0,
    },
    ...overrides,
  }
}

function makeTrustedRun(runId: number, extra: Record<string, unknown> = {}) {
  return {
    id: runId,
    run_attempt: 1,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    path: '.github/workflows/publish-npm.yml@refs/heads/main',
    head_branch: 'main',
    head_sha: HEAD_SHA,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...extra,
  }
}

function makeVerifiedCommit(sha: string, parents: string[] = []) {
  return {
    sha,
    commit: { verification: { verified: true } },
    parents: parents.map(parentSha => ({ sha: parentSha })),
  }
}

function makeLogArchive(): Buffer {
  const logText = [
    `2026-11-29T00:00:00.123Z \u001b[32m[bump] release committed ${HEAD_SHA} via the release App.\u001b[0m`,
    `2026-11-29T00:00:01.456Z + @vowen/pkg@1.0.0 (staged with id ${STAGE_ID})`,
  ].join('\n')
  return createZipArchive([
    { name: '1_publish.txt', data: Buffer.from(logText, 'utf8') },
  ])
}

function setupValidRemoteState(options?: {
  receipt?: NpmRemoteScanReceipt
  defaultBranch?: unknown
  workflowRuns?: unknown
  artifacts?: unknown
  archiveBytes?: Buffer
  jobs?: unknown
  scanRunOverride?: Record<string, unknown>
  publishRunOverride?: Record<string, unknown>
  sourceCommitOverride?: unknown
  logsArchive?: Buffer
  gitRemoteUrl?: string
}) {
  const receipt = options?.receipt ?? makeReceipt()
  const archiveBytes =
    options?.archiveBytes ??
    createZipArchive([
      {
        name: NPM_SCAN_RECEIPT_FILE,
        data: Buffer.from(JSON.stringify(receipt), 'utf8'),
      },
    ])
  const digest = `sha256:${crypto.hash('sha256', archiveBytes)}`
  const logsArchive = options?.logsArchive ?? makeLogArchive()
  const cfg = {
    defaultBranch: 'main' as unknown,
    workflowRuns: [
      { id: 150 },
      { id: 200 },
      { id: 200 },
      { id: -1 },
      { id: 'bad' },
    ] as unknown,
    artifacts: [
      {
        id: 777,
        name: npmScanReceiptArtifactName(200, 1),
        expired: false,
        workflow_run: { id: 200 },
        digest,
      },
    ] as unknown,
    jobs: [
      { name: 'Scan staged npm package', conclusion: 'success' },
    ] as unknown,
    gitRemoteUrl: 'https://github.com/vowen/vowen.git',
    scanRunOverride: makeTrustedRun(200) as Record<string, unknown>,
    publishRunOverride: makeTrustedRun(100) as Record<string, unknown>,
    sourceCommitOverride: makeVerifiedCommit(HEAD_SHA) as unknown,
    ...options,
  }
  mockState.gitRemoteUrl = cfg.gitRemoteUrl

  const routes = new Map<string, unknown>([
    [`repos/${REPO}`, { default_branch: cfg.defaultBranch }],
    [`repos/${REPO}/actions/runs/200`, cfg.scanRunOverride],
    [`repos/${REPO}/actions/runs/150`, makeTrustedRun(150)],
    [`repos/${REPO}/actions/runs/100`, cfg.publishRunOverride],
    [
      `repos/${REPO}/actions/runs/200/artifacts?per_page=100`,
      { artifacts: cfg.artifacts },
    ],
    [
      `repos/${REPO}/actions/runs/150/artifacts?per_page=100`,
      { artifacts: [] },
    ],
    [
      `repos/${REPO}/actions/runs/200/attempts/1/jobs?per_page=100`,
      { jobs: cfg.jobs },
    ],
    [`repos/${REPO}/commits/${HEAD_SHA}`, cfg.sourceCommitOverride],
  ])

  mockState.jsonHandler = endpoint => {
    if (
      endpoint.startsWith(
        `repos/${REPO}/actions/workflows/publish-npm.yml/runs?`,
      )
    ) {
      return { workflow_runs: cfg.workflowRuns }
    }
    if (routes.has(endpoint)) {
      return routes.get(endpoint)
    }
    throw new Error(`Unhandled endpoint: ${endpoint}`)
  }

  mockState.downloadHandler = (endpoint, destination) => {
    if (endpoint === `repos/${REPO}/actions/artifacts/777/zip`) {
      writeFileSync(destination, archiveBytes)
      return
    }
    if (endpoint === `repos/${REPO}/actions/runs/100/logs`) {
      writeFileSync(destination, logsArchive)
      return
    }
    throw new Error(`Unhandled download: ${endpoint}`)
  }
}

test('discoverNpmRemoteScanRun sorts candidates, validates staged match, and handles mismatches', async () => {
  const visited: number[] = []
  const entries = [
    {
      name: '@vowen/pkg',
      version: '1.0.0',
      stageId: STAGE_ID,
      shasum: STAGE_SHA1,
    },
  ]

  const found = await discoverNpmRemoteScanRun([STAGE_ID], entries, {
    candidateRunIds: async () => [10, 30, 20, 30],
    verifyRun: async runId => {
      visited.push(runId)
      return runId === 20 ? [STAGE_ID] : undefined
    },
  })
  assert.deepEqual(visited, [30, 20])
  assert.deepEqual(found, [STAGE_ID])

  assert.equal(
    await discoverNpmRemoteScanRun([STAGE_ID], entries, {
      candidateRunIds: async () => [10],
      verifyRun: async () => undefined,
    }),
    undefined,
  )

  await assert.rejects(
    () =>
      discoverNpmRemoteScanRun([STAGE_ID], entries, {
        candidateRunIds: async () => [10],
        verifyRun: async () => [OTHER_STAGE_ID],
      }),
    /a receipt for different staged bytes/u,
  )
})

test('verifyNpmRemoteScanBinding validates repository, run, attempt, and stage entry', () => {
  const receipt = makeReceipt()
  const entries = [
    {
      name: '@vowen/pkg',
      version: '1.0.0',
      stageId: STAGE_ID,
      shasum: STAGE_SHA1,
    },
  ]

  assert.deepEqual(
    verifyNpmRemoteScanBinding(receipt, {
      repository: 'Vowen/Vowen',
      runId: 200,
      runAttempt: 1,
      selected: [STAGE_ID],
      entries,
    }),
    [STAGE_ID],
  )

  assert.throws(
    () =>
      verifyNpmRemoteScanBinding(receipt, {
        repository: 'other/repo',
        runId: 200,
        runAttempt: 1,
        selected: [STAGE_ID],
        entries,
      }),
    /does not match the selected live stage/u,
  )

  assert.throws(
    () =>
      verifyNpmRemoteScanBinding(receipt, {
        repository: REPO,
        runId: 200,
        runAttempt: 1,
        selected: [],
        entries,
      }),
    /does not match the selected live stage/u,
  )
})

test('verifyNpmScanSourceBinding and verifyLocalNpmScanStageBinding verify commits and logs', () => {
  const publishRun = makeTrustedRun(100)
  verifyNpmScanSourceBinding(makeVerifiedCommit(HEAD_SHA), publishRun, {
    sourceSha: HEAD_SHA,
  })
  verifyNpmScanSourceBinding(
    makeVerifiedCommit(CHILD_SHA, [HEAD_SHA]),
    publishRun,
    { sourceSha: CHILD_SHA },
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding(
        {
          sha: HEAD_SHA,
          commit: { verification: { verified: false } },
          parents: [],
        },
        publishRun,
        { sourceSha: HEAD_SHA },
      ),
    /unsigned source or source not produced by the publish run/u,
  )

  const logs = [
    `[bump] release committed ${HEAD_SHA} via the release App.`,
    `+ @vowen/pkg@1.0.0 (staged with id ${STAGE_ID})`,
  ].join('\n')
  verifyNpmScanSourceBinding(makeVerifiedCommit(HEAD_SHA), publishRun, {
    sourceSha: HEAD_SHA,
    logs,
    version: '1.0.0',
  })
  verifyLocalNpmScanStageBinding(logs, {
    packageName: '@vowen/pkg',
    packageVersion: '1.0.0',
    stageId: STAGE_ID,
  })

  assert.throws(
    () =>
      verifyLocalNpmScanStageBinding('no stage here', {
        packageName: '@vowen/pkg',
        packageVersion: '1.0.0',
        stageId: STAGE_ID,
      }),
    /stage absent from the verified publish run/u,
  )
})

test('verifyLocalNpmScanSource verifies trusted local scan sources and rejects invalid inputs', async () => {
  await assert.rejects(
    () =>
      verifyLocalNpmScanSource({
        packageName: '@vowen/pkg',
        packageVersion: '1.0.0',
        publishRunId: 0,
        sourceSha: HEAD_SHA,
        stageId: STAGE_ID,
      }),
    /invalid local scan source identity/u,
  )

  setupValidRemoteState({ gitRemoteUrl: 'git@github.com:vowen/vowen.git' })
  await verifyLocalNpmScanSource({
    packageName: '@vowen/pkg',
    packageVersion: '1.0.0',
    publishRunId: 100,
    sourceSha: HEAD_SHA,
    stageId: STAGE_ID,
  })

  setupValidRemoteState({ defaultBranch: '' })
  await assert.rejects(
    () =>
      verifyLocalNpmScanSource({
        packageName: '@vowen/pkg',
        packageVersion: '1.0.0',
        publishRunId: 100,
        sourceSha: HEAD_SHA,
        stageId: STAGE_ID,
      }),
    /repository metadata without a default branch/u,
  )

  setupValidRemoteState({ gitRemoteUrl: 'https://example.com/not-github.git' })
  await assert.rejects(
    () =>
      verifyLocalNpmScanSource({
        packageName: '@vowen/pkg',
        packageVersion: '1.0.0',
        publishRunId: 100,
        sourceSha: HEAD_SHA,
        stageId: STAGE_ID,
      }),
    /unrecognized checkout origin/u,
  )
})

test('discoverNpmRemoteScanRun, discoverNpmRemoteScanReceipt, and verifyNpmRemoteScanRun succeed end-to-end', async () => {
  const entries = [
    {
      name: '@vowen/pkg',
      version: '1.0.0',
      stageId: STAGE_ID,
      shasum: STAGE_SHA1,
    },
  ]
  setupValidRemoteState()

  assert.deepEqual(await discoverNpmRemoteScanRun([STAGE_ID], entries), [
    STAGE_ID,
  ])

  const receipt = await discoverNpmRemoteScanReceipt([STAGE_ID], entries)
  assert.equal(receipt?.stageId, STAGE_ID)

  assert.deepEqual(await verifyNpmRemoteScanRun(200, [STAGE_ID], entries), [
    STAGE_ID,
  ])
  assert.equal(
    await verifyNpmRemoteScanRun(150, [STAGE_ID], entries),
    undefined,
  )

  // Candidate list yields no matching receipt -> undefined
  setupValidRemoteState({ workflowRuns: [{ id: 150 }] })
  assert.equal(
    await discoverNpmRemoteScanReceipt([STAGE_ID], entries),
    undefined,
  )
})

test('verifyNpmRemoteScanReceiptRun and successfulPublishScanRunIds reject invalid metadata, runs, jobs, and artifacts', async () => {
  const entries = [
    {
      name: '@vowen/pkg',
      version: '1.0.0',
      stageId: STAGE_ID,
      shasum: STAGE_SHA1,
    },
  ]

  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(0, [STAGE_ID], entries),
    /invalid workflow run ID/u,
  )

  setupValidRemoteState({ defaultBranch: null })
  await assert.rejects(
    () => discoverNpmRemoteScanReceipt([STAGE_ID], entries),
    /repository metadata without a default branch/u,
  )

  setupValidRemoteState({ workflowRuns: 'not-an-array' })
  await assert.rejects(
    () => discoverNpmRemoteScanReceipt([STAGE_ID], entries),
    /malformed successful workflow run listing/u,
  )

  setupValidRemoteState({
    scanRunOverride: makeTrustedRun(200, { run_attempt: 0 }),
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /untrusted workflow run 200/u,
  )

  setupValidRemoteState({
    artifacts: [
      { id: 1, name: npmScanReceiptArtifactName(200, 1) },
      { id: 2, name: npmScanReceiptArtifactName(200, 1) },
    ],
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /2 matching artifacts/u,
  )

  setupValidRemoteState({ artifacts: 'bad' })
  assert.equal(
    await verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    undefined,
  )

  setupValidRemoteState({
    artifacts: [
      {
        id: 777,
        name: npmScanReceiptArtifactName(200, 1),
        expired: true,
        workflow_run: { id: 200 },
        digest: `sha256:${'0'.repeat(64)}`,
      },
    ],
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /invalid artifact metadata/u,
  )

  const validDigestArchive = createZipArchive([
    {
      name: NPM_SCAN_RECEIPT_FILE,
      data: Buffer.from(JSON.stringify(makeReceipt()), 'utf8'),
    },
  ])
  setupValidRemoteState({
    artifacts: [
      {
        id: 777,
        name: npmScanReceiptArtifactName(200, 1),
        expired: false,
        workflow_run: { id: 200 },
        digest: `sha256:${'0'.repeat(64)}`,
      },
    ],
    archiveBytes: validDigestArchive,
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /artifact bytes that do not match GitHub metadata/u,
  )

  const wrongFileArchive = createZipArchive([
    { name: 'wrong.json', data: Buffer.from('{}', 'utf8') },
  ])
  setupValidRemoteState({ archiveBytes: wrongFileArchive })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /unexpected artifact file set/u,
  )

  // Receipt belongs to a different stageId -> returns undefined
  setupValidRemoteState({
    receipt: makeReceipt({ stageId: OTHER_STAGE_ID }),
  })
  assert.equal(
    await verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    undefined,
  )

  // Producer repo metadata missing default branch
  setupValidRemoteState()
  const origHandler = mockState.jsonHandler
  mockState.jsonHandler = endpoint => {
    if (endpoint === `repos/${REPO}`) {
      return { default_branch: '' }
    }
    return origHandler(endpoint)
  }
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /repository metadata without a default branch/u,
  )

  // Untrusted workflow run path
  setupValidRemoteState({
    scanRunOverride: makeTrustedRun(200, { path: 123 }),
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /untrusted workflow run 200/u,
  )

  // Missing or unsuccessful scan job
  setupValidRemoteState({
    jobs: [{ name: 'Scan staged npm package', conclusion: 'failure' }],
  })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /missing or unsuccessful scan job/u,
  )

  setupValidRemoteState({ jobs: 'not-an-array' })
  await assert.rejects(
    () => verifyNpmRemoteScanReceiptRun(200, [STAGE_ID], entries),
    /missing or unsuccessful scan job/u,
  )
})
