import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { hashTarball } from '../../../../../.vowen/scripts/lib/verify-release-hashes.mts'
import type { NpmRemoteScanReceipt } from '../../../../../.vowen/scripts/npm/scan/receipt.mts'
import {
  resolveApprovalScanReceipt,
  verifyScanBoundStage,
} from '../../../../../.vowen/scripts/registry/npm/approval-scan.mts'
import type { StageListEntry } from '../../../../../.vowen/scripts/registry/npm/shared.mts'

const SOURCE_SHA = 'a'.repeat(40)
const STAGE_SHA1 = 'b'.repeat(40)
const STAGE_ID = '11111111-2222-4333-8444-555555555555'

function makeReceipt(
  overrides: Partial<NpmRemoteScanReceipt> = {},
): NpmRemoteScanReceipt {
  return {
    packageName: 'example-pkg',
    packageVersion: '1.0.0',
    policy: {
      blockingAlerts: 0,
      errorAlerts: 0,
      gate: 'malware',
      totalAlerts: 0,
      warnAlerts: 0,
    },
    publishRunId: 100,
    repository: 'vowen/example',
    runAttempt: 2,
    runId: 500,
    scanId: 'scan-123',
    schemaVersion: 2,
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID,
    stageSha1: STAGE_SHA1,
    verdict: 'passed',
    workflow: 'publish-npm.yml',
    ...overrides,
  }
}

const VERIFIED_ENTRIES: StageListEntry[] = [
  {
    name: 'example-pkg',
    shasum: STAGE_SHA1,
    stageId: STAGE_ID,
    version: '1.0.0',
  },
]

describe('registry/npm/approval-scan', () => {
  describe('resolveApprovalScanReceipt', () => {
    it('discovers a remote receipt when scanRun is omitted', async () => {
      const receipt = makeReceipt()
      const calls: Array<{ kind: string; args: unknown[] }> = []

      const resolved = await resolveApprovalScanReceipt({
        gates: {
          discoverRemoteReceipt: async (selected, entries) => {
            calls.push({ kind: 'discover', args: [selected, entries] })
            return receipt
          },
          verifyScanReceipt: async () => {
            throw new Error('should not call verifyScanReceipt')
          },
        },
        selected: [STAGE_ID],
        sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        verifiedEntries: VERIFIED_ENTRIES,
      })

      assert.equal(resolved, receipt)
      assert.deepEqual(calls, [
        { kind: 'discover', args: [[STAGE_ID], VERIFIED_ENTRIES] },
      ])
    })

    it('verifies a specific scanRun receipt when scanRun is provided', async () => {
      const receipt = makeReceipt({ runAttempt: 3, runId: 777 })
      const calls: Array<{ kind: string; args: unknown[] }> = []

      const resolved = await resolveApprovalScanReceipt({
        gates: {
          discoverRemoteReceipt: async () => {
            throw new Error('should not call discoverRemoteReceipt')
          },
          verifyScanReceipt: async (runId, selected, entries) => {
            calls.push({ kind: 'verify', args: [runId, selected, entries] })
            return receipt
          },
        },
        scanRun: { runAttempt: 3, runId: 777 },
        selected: [STAGE_ID],
        sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        verifiedEntries: VERIFIED_ENTRIES,
      })

      assert.equal(resolved, receipt)
      assert.deepEqual(calls, [
        { kind: 'verify', args: [777, [STAGE_ID], VERIFIED_ENTRIES] },
      ])
    })

    it('rejects invalid scanRun identities before calling gates', async () => {
      const invalidRuns = [
        { runAttempt: 1, runId: 0 },
        { runAttempt: 1, runId: -5 },
        { runAttempt: 1, runId: 1.5 },
        { runAttempt: 0, runId: 10 },
        { runAttempt: -1, runId: 10 },
        { runAttempt: 2.5, runId: 10 },
      ]

      for (const scanRun of invalidRuns) {
        await assert.rejects(
          () =>
            resolveApprovalScanReceipt({
              gates: {
                discoverRemoteReceipt: async () => {
                  throw new Error('unexpected gate call')
                },
                verifyScanReceipt: async () => {
                  throw new Error('unexpected gate call')
                },
              },
              scanRun,
              selected: [STAGE_ID],
              sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
              verifiedEntries: VERIFIED_ENTRIES,
            }),
          { message: 'Invalid bound npm scan run identity.' },
        )
      }
    })

    it('rejects missing, mismatched, or policy-failing receipts', async () => {
      const cases = [
        {
          receipt: undefined,
          scanRun: undefined,
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
        {
          receipt: makeReceipt(),
          scanRun: undefined,
          sourceBinding: undefined,
        },
        {
          receipt: makeReceipt({ sourceSha: 'c'.repeat(40) }),
          scanRun: undefined,
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
        {
          receipt: makeReceipt({ publishRunId: 999 }),
          scanRun: undefined,
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
        {
          receipt: makeReceipt({ runId: 501 }),
          scanRun: { runAttempt: 2, runId: 500 },
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
        {
          receipt: makeReceipt({ runAttempt: 1 }),
          scanRun: { runAttempt: 2, runId: 500 },
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
        {
          receipt: makeReceipt({
            policy: {
              blockingAlerts: 1,
              errorAlerts: 1,
              gate: 'malware',
              totalAlerts: 1,
              warnAlerts: 0,
            },
          }),
          scanRun: undefined,
          sourceBinding: { publishRunId: 100, sourceSha: SOURCE_SHA },
        },
      ]

      for (const testCase of cases) {
        await assert.rejects(
          () =>
            resolveApprovalScanReceipt({
              gates: {
                discoverRemoteReceipt: async () => testCase.receipt,
                verifyScanReceipt: async () => testCase.receipt,
              },
              scanRun: testCase.scanRun,
              selected: [STAGE_ID],
              sourceBinding: testCase.sourceBinding,
              verifiedEntries: VERIFIED_ENTRIES,
            }),
          {
            message:
              'No exact trusted policy-passing npm scan receipt matches this approval.',
          },
        )
      }
    })
  })

  describe('verifyScanBoundStage', () => {
    it('throws when the staged tarball cannot be downloaded', async () => {
      const receipt = makeReceipt()
      let downloadedId = ''

      await assert.rejects(
        () =>
          verifyScanBoundStage(receipt, async stageId => {
            downloadedId = stageId
            return undefined
          }),
        { message: 'Cannot download the scan-bound npm stage for approval.' },
      )
      assert.equal(downloadedId, STAGE_ID)
    })

    it('verifies matching tarball shasum and cleans up the stage directory', async t => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'approval-scan-'))
      t.after(() => rmSync(root, { force: true, recursive: true }))

      const stageDir = path.join(root, 'stage')
      mkdirSync(stageDir)
      const tarballPath = path.join(stageDir, 'pkg.tgz')
      writeFileSync(tarballPath, 'synthetic-tarball-content')
      const { shasum } = hashTarball(tarballPath)

      await verifyScanBoundStage(
        makeReceipt({ stageSha1: shasum }),
        async () => tarballPath,
      )

      assert.equal(existsSync(stageDir), false)
    })

    it('throws on digest mismatch and still cleans up the stage directory', async t => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'approval-scan-'))
      t.after(() => rmSync(root, { force: true, recursive: true }))

      const stageDir = path.join(root, 'stage')
      mkdirSync(stageDir)
      const tarballPath = path.join(stageDir, 'pkg.tgz')
      writeFileSync(tarballPath, 'tampered-tarball-content')

      await assert.rejects(
        () =>
          verifyScanBoundStage(
            makeReceipt({ stageSha1: '0'.repeat(40) }),
            async () => tarballPath,
          ),
        {
          message:
            'Downloaded npm stage does not match the trusted scan digest.',
        },
      )

      assert.equal(existsSync(stageDir), false)
    })
  })
})
