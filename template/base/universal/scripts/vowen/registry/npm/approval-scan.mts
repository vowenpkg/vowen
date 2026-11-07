import path from 'node:path'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

import { hashTarball } from '../../lib/verify-release-hashes.mts'
import type { NpmRemoteScanReceipt } from '../../npm/scan/receipt.mts'
import { hasPassingNpmScanPolicyCounts } from '../../npm/scan/receipt.mts'
import type { LocalScanSource } from './local-scan-approve.mts'
import type {
  discoverNpmRemoteScanReceipt,
  verifyNpmRemoteScanReceiptRun,
} from './remote-scan-receipt.mts'
import type { StageListEntry } from './shared.mts'
import type { defaultDownloadStagedTarball } from './staged.mts'

interface ApprovalScanRun {
  runId: number
  runAttempt: number
}

function assertApprovalScanRun(scanRun: ApprovalScanRun | undefined): void {
  if (
    scanRun &&
    (!Number.isSafeInteger(scanRun.runId) ||
      scanRun.runId < 1 ||
      !Number.isSafeInteger(scanRun.runAttempt) ||
      scanRun.runAttempt < 1)
  ) {
    throw new Error('Invalid bound npm scan run identity.')
  }
}

export async function resolveApprovalScanReceipt(config: {
  gates: {
    discoverRemoteReceipt: typeof discoverNpmRemoteScanReceipt
    verifyScanReceipt: typeof verifyNpmRemoteScanReceiptRun
  }
  scanRun?: ApprovalScanRun | undefined
  selected: readonly string[]
  sourceBinding: LocalScanSource | undefined
  verifiedEntries: readonly StageListEntry[]
}): Promise<NpmRemoteScanReceipt> {
  const { gates, scanRun, selected, verifiedEntries } = config
  assertApprovalScanRun(scanRun)
  const receipt = scanRun
    ? await gates.verifyScanReceipt(scanRun.runId, selected, verifiedEntries)
    : await gates.discoverRemoteReceipt(selected, verifiedEntries)
  if (
    !receipt ||
    receipt.sourceSha !== config.sourceBinding?.sourceSha ||
    receipt.publishRunId !== config.sourceBinding?.publishRunId ||
    (scanRun &&
      (receipt.runId !== scanRun.runId ||
        receipt.runAttempt !== scanRun.runAttempt)) ||
    !hasPassingNpmScanPolicyCounts(receipt.policy)
  ) {
    throw new Error(
      'No exact trusted policy-passing npm scan receipt matches this approval.',
    )
  }
  return receipt
}

export async function verifyScanBoundStage(
  receipt: NpmRemoteScanReceipt,
  download: typeof defaultDownloadStagedTarball,
): Promise<void> {
  const tarball = await download(receipt.stageId)
  if (!tarball) {
    throw new Error('Cannot download the scan-bound npm stage for approval.')
  }
  try {
    if (hashTarball(tarball).shasum !== receipt.stageSha1) {
      throw new Error(
        'Downloaded npm stage does not match the trusted scan digest.',
      )
    }
  } finally {
    safeDeleteSync(path.dirname(tarball))
  }
}
