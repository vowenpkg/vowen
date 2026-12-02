import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  ciFixDeliveryConfig,
  readCiFixSnapshot,
  readPendingCiFixDelivery,
} from './delivery.mts'
import type { CiFixReceipt } from './run.mts'

function hasVerifiedCiFixPhases(receipt: Partial<CiFixReceipt>): boolean {
  return Boolean(
    receipt.repair &&
    receipt.repair.exitCode === 0 &&
    !receipt.repair.missingHandlers?.length &&
    Array.isArray(receipt.phases) &&
    receipt.phases.length > 0 &&
    receipt.phases.at(-1)?.exitCode === 0,
  )
}

export function readVerifiedCiFixReceipt(
  branch: string,
  diagnosticsPath: string,
): CiFixReceipt | undefined {
  let value: unknown
  try {
    value = JSON.parse(
      readFileSync(path.join(diagnosticsPath, 'receipt.json'), 'utf8'),
    )
  } catch {
    return undefined
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const receipt = value as Partial<CiFixReceipt>
  if (
    receipt.branch !== branch ||
    receipt.diagnosticsPath !== diagnosticsPath ||
    receipt.remoteVerified !== false ||
    typeof receipt.verifiedSnapshot !== 'string' ||
    !hasVerifiedCiFixPhases(receipt) ||
    !Array.isArray(receipt.changedFiles)
  ) {
    return undefined
  }
  const verified = { ...receipt } as CiFixReceipt & {
    deliveryError?: string | undefined
  }
  delete verified.deliveryError
  return { ...verified, exitCode: 0 }
}

export async function readResumableCiFix(
  branch: string,
  diagnosticsPath: string,
): Promise<CiFixReceipt | undefined> {
  const receipt = readVerifiedCiFixReceipt(branch, diagnosticsPath)
  if (!receipt) {
    return undefined
  }
  const snapshot = await readCiFixSnapshot({
    generatedArtifacts: receipt.repair.generatedArtifacts,
  })
  if (snapshot.id !== receipt.verifiedSnapshot) {
    return undefined
  }
  const pending = readPendingCiFixDelivery(
    diagnosticsPath,
    ciFixDeliveryConfig(branch),
    snapshot,
  )
  return pending ? receipt : undefined
}
