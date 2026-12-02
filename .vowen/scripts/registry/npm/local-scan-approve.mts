import { promises as fs } from 'node:fs'
import path from 'node:path'

import { rootPath } from '../shared.mts'
import { scanStagedEntryDetailed } from './scan/run.mts'
import { defaultDownloadStagedTarball } from './staged.mts'
import { verifyLocalNpmScanSource } from './remote-scan-receipt.mts'
import type { StageListEntry } from './shared.mts'
import { hasPassingNpmScanPolicyCounts } from '../../npm/scan/receipt.mts'

export interface LocalScanSource {
  publishRunId: number
  sourceSha: string
}

function requireScannableStage(
  stageId: string,
  entries: readonly StageListEntry[],
): StageListEntry & { name: string; version: string } {
  const entry = entries.find(candidate => candidate.stageId === stageId)
  if (
    !entry?.name ||
    !entry.version ||
    !/^[a-f\d-]{36}$/iu.test(stageId) ||
    !/^[a-f\d]{40}$/iu.test(entry.shasum ?? '')
  ) {
    throw new Error(
      'Local npm scan cannot bind a complete live stage identity.',
    )
  }
  return { ...entry, name: entry.name, version: entry.version }
}

export async function scanLocalApprovedEntries(
  selected: readonly string[],
  entries: readonly StageListEntry[],
  source: LocalScanSource,
  deps: {
    download?: typeof defaultDownloadStagedTarball | undefined
    scan?: typeof scanStagedEntryDetailed | undefined
    verifySource?: typeof verifyLocalNpmScanSource | undefined
    writeReceipt?:
      | ((receipt: Record<string, unknown>) => Promise<void>)
      | undefined
  } = {},
): Promise<string[]> {
  const download = deps.download ?? defaultDownloadStagedTarball
  const scan = deps.scan ?? scanStagedEntryDetailed
  const verifySource = deps.verifySource ?? verifyLocalNpmScanSource
  const writeReceipt = deps.writeReceipt ?? writeLocalScanReceipt
  const passed: string[] = []
  for (const stageId of selected) {
    const entry = requireScannableStage(stageId, entries)
    await verifySource({
      packageName: entry.name,
      packageVersion: entry.version,
      publishRunId: source.publishRunId,
      sourceSha: source.sourceSha,
      stageId,
    })
    const tarball = await download(stageId)
    if (!tarball) {
      throw new Error(`Local npm scan could not download stage ${stageId}.`)
    }
    const verdict = await scan(
      { name: entry.name, version: entry.version },
      { expectedShasum: entry.shasum, packTarball: async () => tarball },
    )
    if (
      !verdict.ok ||
      !verdict.scanId ||
      !hasPassingNpmScanPolicyCounts({
        gate: 'malware',
        blockingAlerts: verdict.blockingAlerts,
        errorAlerts: verdict.errorAlerts.length,
        totalAlerts: verdict.totalAlerts,
        warnAlerts: verdict.warnAlerts.length,
      })
    ) {
      throw new Error(
        `Local npm scan refused ${entry.name}@${entry.version}: ${verdict.detail}`,
      )
    }
    await writeReceipt({
      schemaVersion: 2,
      packageName: entry.name,
      packageVersion: entry.version,
      publishRunId: source.publishRunId,
      scanId: verdict.scanId,
      sourceSha: source.sourceSha,
      stageId,
      stageSha1: entry.shasum,
      policy: {
        gate: 'malware',
        blockingAlerts: verdict.blockingAlerts,
        errorAlerts: verdict.errorAlerts.length,
        totalAlerts: verdict.totalAlerts,
        warnAlerts: verdict.warnAlerts.length,
      },
      verdict: 'passed',
      verifiedAt: new Date().toISOString(),
    })
    passed.push(stageId)
  }
  return passed
}

async function writeLocalScanReceipt(
  receipt: Record<string, unknown>,
): Promise<void> {
  const stageId = String(receipt['stageId'])
  const directory = path.join(rootPath, '.cache/vowen/npm-local-scan-approve')
  await fs.mkdir(directory, { recursive: true })
  const file = path.join(directory, `receipt-${stageId}.json`)
  await fs.writeFile(file, `${JSON.stringify(receipt, null, 2)}\n`, {
    mode: 0o600,
  })
  await fs.chmod(file, 0o600)
}
