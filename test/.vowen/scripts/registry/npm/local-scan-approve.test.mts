import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as LocalScanApproveModule from '../../../../../.vowen/scripts/registry/npm/local-scan-approve.mts'
import type { StageListEntry } from '../../../../../.vowen/scripts/registry/npm/shared.mts'

interface MockState {
  downloadCalls: string[]
  downloadImpl: (stageId: string) => Promise<string | undefined>
  rootPath: string
  scanCalls: Array<{
    options: {
      expectedShasum?: string | undefined
      packTarball: () => Promise<string | undefined>
    }
    pkg: { name: string; version: string }
  }>
  scanImpl: (
    pkg: { name: string; version: string },
    options: {
      expectedShasum?: string | undefined
      packTarball: () => Promise<string | undefined>
    },
  ) => Promise<{
    blockingAlerts: number
    detail: string
    errorAlerts: unknown[]
    ok: boolean
    scanId?: string | undefined
    totalAlerts: number
    warnAlerts: unknown[]
  }>
  verifyCalls: Array<Record<string, unknown>>
  verifyImpl: (config: Record<string, unknown>) => Promise<void>
}

const STAGE_ID_1 = '11111111-1111-4111-8111-111111111111'
const STAGE_ID_2 = '22222222-2222-4222-8222-222222222222'
const SHA1_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA1_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const SOURCE_SHA = 'cccccccccccccccccccccccccccccccccccccccc'

const MOCK_KEY = Symbol.for('vowen.test.localScanApproveMocks')
const mockState: MockState = {
  downloadCalls: [],
  downloadImpl: async () => '/tmp/mock.tgz',
  rootPath: os.tmpdir(),
  scanCalls: [],
  scanImpl: async (_pkg, options) => {
    await options.packTarball()
    return {
      blockingAlerts: 0,
      detail: 'clean',
      errorAlerts: [],
      ok: true,
      scanId: 'scan-default-1',
      totalAlerts: 0,
      warnAlerts: [],
    }
  },
  verifyCalls: [],
  verifyImpl: async () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/npm/local-scan-approve.mts',
  ),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:lsa-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.localScanApproveMocks')]
      export const rootPath = new Proxy(new String(''), {
        get(_target, prop) {
          return Reflect.get(state.rootPath, prop)
        },
      })
    `,
  ],
  [
    'mock:lsa-scan-run',
    `
      const state = globalThis[Symbol.for('vowen.test.localScanApproveMocks')]
      export async function scanStagedEntryDetailed(pkg, options) {
        state.scanCalls.push({ options, pkg })
        return await state.scanImpl(pkg, options)
      }
    `,
  ],
  [
    'mock:lsa-staged',
    `
      const state = globalThis[Symbol.for('vowen.test.localScanApproveMocks')]
      export async function defaultDownloadStagedTarball(stageId) {
        state.downloadCalls.push(stageId)
        return await state.downloadImpl(stageId)
      }
    `,
  ],
  [
    'mock:lsa-remote-receipt',
    `
      const state = globalThis[Symbol.for('vowen.test.localScanApproveMocks')]
      export async function verifyLocalNpmScanSource(config) {
        state.verifyCalls.push(config)
        return await state.verifyImpl(config)
      }
    `,
  ],
])

// Note: path.join(rootPath, ...) checks typeof rootPath === 'string', so export a getter module or re-import with rootPath string.
// Let's provide a getter-free string by setting rootPath before import? No, each test can use a temp dir inside a shared rootPath created before import!
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-lsa-root-'))
mockState.rootPath = tempRoot
WRAPPER_SOURCES.set(
  'mock:lsa-shared',
  `
    const state = globalThis[Symbol.for('vowen.test.localScanApproveMocks')]
    export const rootPath = state.rootPath
  `,
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:lsa-shared' }
      }
      if (specifier === './scan/run.mts') {
        return { shortCircuit: true, url: 'mock:lsa-scan-run' }
      }
      if (specifier === './staged.mts') {
        return { shortCircuit: true, url: 'mock:lsa-staged' }
      }
      if (specifier === './remote-scan-receipt.mts') {
        return { shortCircuit: true, url: 'mock:lsa-remote-receipt' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { scanLocalApprovedEntries } =
  (await import('../../../../../.vowen/scripts/registry/npm/local-scan-approve.mts')) as typeof LocalScanApproveModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.downloadCalls.length = 0
  mockState.scanCalls.length = 0
  mockState.verifyCalls.length = 0
  mockState.downloadImpl = async () => '/tmp/mock.tgz'
  mockState.scanImpl = async (_pkg, options) => {
    await options.packTarball()
    return {
      blockingAlerts: 0,
      detail: 'clean',
      errorAlerts: [],
      ok: true,
      scanId: 'scan-default-1',
      totalAlerts: 0,
      warnAlerts: [],
    }
  }
  mockState.verifyImpl = async () => {}
}

test('scanLocalApprovedEntries rejects incomplete or malformed stage identities', async () => {
  const source = { publishRunId: 12, sourceSha: SOURCE_SHA }
  const badCases: Array<{ selected: string[]; entries: StageListEntry[] }> = [
    { selected: [STAGE_ID_1], entries: [] },
    {
      selected: [STAGE_ID_1],
      entries: [{ stageId: STAGE_ID_1, version: '1.0.0', shasum: SHA1_1 }],
    },
    {
      selected: [STAGE_ID_1],
      entries: [{ stageId: STAGE_ID_1, name: 'pkg', shasum: SHA1_1 }],
    },
    {
      selected: ['not-a-uuid'],
      entries: [
        {
          stageId: 'not-a-uuid',
          name: 'pkg',
          version: '1.0.0',
          shasum: SHA1_1,
        },
      ],
    },
    {
      selected: [STAGE_ID_1],
      entries: [
        { stageId: STAGE_ID_1, name: 'pkg', version: '1.0.0', shasum: 'short' },
      ],
    },
    {
      selected: [STAGE_ID_1],
      entries: [{ stageId: STAGE_ID_1, name: 'pkg', version: '1.0.0' }],
    },
  ]

  for (const { entries, selected } of badCases) {
    await assert.rejects(
      () => scanLocalApprovedEntries(selected, entries, source),
      /Local npm scan cannot bind a complete live stage identity\./u,
    )
  }
})

test('scanLocalApprovedEntries fails when tarball download returns undefined', async () => {
  const entry: StageListEntry = {
    name: '@vowen/a',
    shasum: SHA1_1,
    stageId: STAGE_ID_1,
    version: '1.0.0',
  }
  await assert.rejects(
    () =>
      scanLocalApprovedEntries(
        [STAGE_ID_1],
        [entry],
        { publishRunId: 55, sourceSha: SOURCE_SHA },
        {
          download: async () => undefined,
          verifySource: async () => {},
        },
      ),
    new RegExp(`Local npm scan could not download stage ${STAGE_ID_1}\\.`, 'u'),
  )
})

test('scanLocalApprovedEntries rejects failing scan verdicts and policy violations', async () => {
  const entry: StageListEntry = {
    name: '@vowen/a',
    shasum: SHA1_1,
    stageId: STAGE_ID_1,
    version: '1.0.0',
  }
  const source = { publishRunId: 55, sourceSha: SOURCE_SHA }

  const failingVerdicts = [
    {
      blockingAlerts: 0,
      detail: 'scan failed',
      errorAlerts: [],
      ok: false,
      scanId: 'scan-1',
      totalAlerts: 0,
      warnAlerts: [],
    },
    {
      blockingAlerts: 0,
      detail: 'missing scan id',
      errorAlerts: [],
      ok: true,
      scanId: '',
      totalAlerts: 0,
      warnAlerts: [],
    },
    {
      blockingAlerts: 1,
      detail: 'policy blocked',
      errorAlerts: [],
      ok: true,
      scanId: 'scan-2',
      totalAlerts: 1,
      warnAlerts: [],
    },
  ]

  for (const verdict of failingVerdicts) {
    await assert.rejects(
      () =>
        scanLocalApprovedEntries([STAGE_ID_1], [entry], source, {
          download: async () => '/tmp/tarball.tgz',
          scan: (async () => verdict) as unknown as NonNullable<
            Parameters<typeof scanLocalApprovedEntries>[3]
          >['scan'],
          verifySource: async () => {},
        }),
      new RegExp(
        `Local npm scan refused @vowen/a@1\\.0\\.0: ${verdict.detail}`,
        'u',
      ),
    )
  }
})

test('scanLocalApprovedEntries scans multiple entries with injected dependencies and records receipts', async () => {
  const entries: StageListEntry[] = [
    {
      name: '@vowen/a',
      shasum: SHA1_1,
      stageId: STAGE_ID_1,
      version: '1.2.3',
    },
    {
      name: '@vowen/b',
      shasum: SHA1_2,
      stageId: STAGE_ID_2,
      version: '1.2.3',
    },
  ]
  const receipts: Array<Record<string, unknown>> = []
  const verified: Array<Record<string, unknown>> = []

  const passed = await scanLocalApprovedEntries(
    [STAGE_ID_1, STAGE_ID_2],
    entries,
    { publishRunId: 99, sourceSha: SOURCE_SHA },
    {
      download: async stageId => `/tmp/${stageId}.tgz`,
      scan: (async (_pkg, options) => {
        const tarball = await options.packTarball()
        assert.ok(tarball?.endsWith('.tgz'))
        return {
          blockingAlerts: 0,
          detail: 'passed',
          errorAlerts: [],
          ok: true,
          scanId: `scan-for-${options.expectedShasum}`,
          totalAlerts: 1,
          warnAlerts: [{ id: 'w1' }],
        }
      }) as NonNullable<Parameters<typeof scanLocalApprovedEntries>[3]>['scan'],
      verifySource: async config => {
        verified.push(config)
      },
      writeReceipt: async receipt => {
        receipts.push(receipt)
      },
    },
  )

  assert.deepEqual(passed, [STAGE_ID_1, STAGE_ID_2])
  assert.equal(verified.length, 2)
  assert.equal(receipts.length, 2)
  assert.equal(receipts[0]?.['schemaVersion'], 2)
  assert.equal(receipts[0]?.['packageName'], '@vowen/a')
  assert.equal(receipts[0]?.['verdict'], 'passed')
  assert.deepEqual(receipts[0]?.['policy'], {
    blockingAlerts: 0,
    errorAlerts: 0,
    gate: 'malware',
    totalAlerts: 1,
    warnAlerts: 1,
  })
  assert.equal(typeof receipts[0]?.['verifiedAt'], 'string')
})

test('scanLocalApprovedEntries uses default dependencies and writes receipt file with 0600 permissions', async () => {
  resetMocks()
  const entries: StageListEntry[] = [
    {
      name: '@vowen/default',
      shasum: SHA1_1,
      stageId: STAGE_ID_1,
      version: '2.0.0',
    },
  ]

  const passed = await scanLocalApprovedEntries([STAGE_ID_1], entries, {
    publishRunId: 404,
    sourceSha: SOURCE_SHA,
  })

  assert.deepEqual(passed, [STAGE_ID_1])
  assert.deepEqual(mockState.downloadCalls, [STAGE_ID_1])
  assert.equal(mockState.verifyCalls.length, 1)
  assert.equal(mockState.scanCalls.length, 1)

  const receiptPath = path.join(
    tempRoot,
    '.cache/vowen/npm-local-scan-approve',
    `receipt-${STAGE_ID_1}.json`,
  )
  const written = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(written['packageName'], '@vowen/default')
  assert.equal(written['packageVersion'], '2.0.0')
  assert.equal(written['publishRunId'], 404)
  assert.equal(written['scanId'], 'scan-default-1')
  assert.equal(written['stageId'], STAGE_ID_1)
  assert.equal(written['stageSha1'], SHA1_1)
  assert.equal(statSync(receiptPath).mode & 0o777, 0o600)
})
