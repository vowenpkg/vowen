import crypto from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

import { extractZipArchive } from '../../artifact/zip.mts'
import {
  downloadGithubDispatchApi,
  requestGithubDispatchApi,
} from '../github-dispatch.mts'
import { rootPath, runCapture } from '../shared.mts'
import {
  NPM_SCAN_RECEIPT_FILE,
  npmScanReceiptArtifactName,
  verifyNpmScanSourceBinding as verifyNpmScanLogBinding,
} from '../../npm/scan/receipt.mts'
import {
  isNpmRemoteScanArtifact,
  parseSelectedNpmScanReceipt,
} from './remote-scan-artifact.mts'

import type { StageListEntry } from './shared.mts'
import type { NpmRemoteScanReceipt } from '../../npm/scan/receipt.mts'
const MAX_ARCHIVE_BYTES = 1_048_576
const SHA_RE = /^[a-f0-9]{40}$/u

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function receiptError(saw: string): never {
  throw new Error(
    `Remote npm scan receipt is invalid. Where: ${NPM_SCAN_RECEIPT_FILE}. Saw ${saw}; wanted one successful trusted publish-npm scan bound to the current staged bytes. Fix: run npm:scan for the current stage, then run npm:approve again.`,
  )
}

export async function discoverNpmRemoteScanRun(
  selected: readonly string[],
  entries: readonly StageListEntry[],
  options?:
    | {
        candidateRunIds?: (() => Promise<readonly number[]>) | undefined
        verifyRun?: typeof verifyNpmRemoteScanRun | undefined
      }
    | undefined,
): Promise<string[] | undefined> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const candidateRunIds = opts.candidateRunIds ?? successfulPublishScanRunIds
  const verifyRun = opts.verifyRun ?? verifyNpmRemoteScanRun
  const candidates = [...new Set(await candidateRunIds())].toSorted(
    (left, right) => right - left,
  )
  for (let index = 0, { length } = candidates; index < length; index += 1) {
    const runId = candidates[index]!
    // eslint-disable-next-line no-await-in-loop
    const match = await verifyRun(runId, selected, entries)
    if (match === undefined) {
      continue
    }
    if (
      match.length !== selected.length ||
      match.some(
        (stageId, selectedIndex) => stageId !== selected[selectedIndex],
      )
    ) {
      receiptError('a receipt for different staged bytes')
    }
    return match
  }
  return undefined
}

export async function discoverNpmRemoteScanReceipt(
  selected: readonly string[],
  entries: readonly StageListEntry[],
): Promise<NpmRemoteScanReceipt | undefined> {
  const candidates = [...new Set(await successfulPublishScanRunIds())].toSorted(
    (left, right) => right - left,
  )
  for (let index = 0, { length } = candidates; index < length; index += 1) {
    const runId = candidates[index]!
    // eslint-disable-next-line no-await-in-loop
    const receipt = await verifyNpmRemoteScanReceiptRun(
      runId,
      selected,
      entries,
    )
    if (receipt) {
      return receipt
    }
  }
  return undefined
}

async function successfulPublishScanRunIds(): Promise<number[]> {
  const repository = await currentRepository()
  const metadata = recordOf(await githubJson(`repos/${repository}`))
  const defaultBranch = metadata['default_branch']
  if (typeof defaultBranch !== 'string' || defaultBranch === '') {
    receiptError('repository metadata without a default branch')
  }
  const listing = recordOf(
    await githubJson(
      `repos/${repository}/actions/workflows/publish-npm.yml/runs?branch=${encodeURIComponent(defaultBranch)}&event=workflow_dispatch&status=success&per_page=100`,
    ),
  )
  const runs = listing['workflow_runs']
  if (!Array.isArray(runs)) {
    receiptError('a malformed successful workflow run listing')
  }
  return runs.flatMap(value => {
    const id = recordOf(value)['id']
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      ? [id]
      : []
  })
}

export function verifyNpmRemoteScanBinding(
  receipt: NpmRemoteScanReceipt,
  expected: {
    repository: string
    runId: number
    runAttempt: number
    selected: readonly string[]
    entries: readonly StageListEntry[]
  },
): string[] {
  const selectedEntries = expected.selected.map(stageId =>
    expected.entries.find(entry => entry.stageId === stageId),
  )
  const entry = selectedEntries.length === 1 ? selectedEntries[0] : undefined
  if (
    receipt.repository.toLowerCase() !== expected.repository.toLowerCase() ||
    receipt.runId !== expected.runId ||
    receipt.runAttempt !== expected.runAttempt ||
    !entry ||
    entry.stageId !== receipt.stageId ||
    entry.name !== receipt.packageName ||
    entry.version !== receipt.packageVersion ||
    entry.shasum !== receipt.stageSha1
  ) {
    receiptError('a receipt that does not match the selected live stage')
  }
  return [receipt.stageId]
}

async function githubJson(endpoint: string): Promise<unknown> {
  return JSON.parse(
    (
      await requestGithubDispatchApi(endpoint, {
        deadlineMs: Date.now() + 60_000,
      })
    ).toString('utf8'),
  ) as unknown
}

async function currentRepository(): Promise<string> {
  const remote = (
    await runCapture('git', ['remote', 'get-url', 'origin'], rootPath)
  ).stdout.trim()
  const match =
    /github\.com[/:](?<repo>[^\s/]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/u.exec(remote)
  const repository = match?.groups?.['repo']
  if (!repository) {
    receiptError('an unrecognized checkout origin')
  }
  return repository
}

function validateTrustedWorkflowRun(
  value: unknown,
  expected: {
    defaultBranch: string
    repository: string
    runId: number
  },
): Record<string, unknown> {
  const run = recordOf(value)
  const runPath =
    typeof run['path'] === 'string' ? run['path'].split('@', 1)[0] : undefined
  if (
    run['id'] !== expected.runId ||
    run['event'] !== 'workflow_dispatch' ||
    run['status'] !== 'completed' ||
    run['conclusion'] !== 'success' ||
    runPath !== '.github/workflows/publish-npm.yml' ||
    run['head_branch'] !== expected.defaultBranch ||
    typeof run['head_sha'] !== 'string' ||
    !SHA_RE.test(run['head_sha']) ||
    recordOf(run['repository'])['full_name'] !== expected.repository ||
    recordOf(run['head_repository'])['full_name'] !== expected.repository
  ) {
    receiptError(`untrusted workflow run ${expected.runId}`)
  }
  return run
}

export function verifyNpmScanSourceBinding(
  sourceCommitValue: unknown,
  publishRunValue: unknown,
  config: {
    sourceSha: string
    logs?: string | undefined
    version?: string | undefined
  },
): void {
  const { sourceSha, logs } = {
    __proto__: null,
    ...config,
  } as typeof config
  const sourceCommit = recordOf(sourceCommitValue)
  const publishRun = recordOf(publishRunValue)
  const parents = sourceCommit['parents']
  if (
    sourceCommit['sha'] !== sourceSha ||
    recordOf(recordOf(sourceCommit['commit'])['verification'])['verified'] !==
      true ||
    !Array.isArray(parents) ||
    (logs === undefined &&
      sourceSha !== publishRun['head_sha'] &&
      (parents.length !== 1 ||
        recordOf(parents[0])['sha'] !== publishRun['head_sha']))
  ) {
    receiptError('an unsigned source or source not produced by the publish run')
  }
  if (logs !== undefined) {
    verifyNpmScanLogBinding({
      sourceSha,
      runHead: String(publishRun['head_sha']),
      parents: parents.map(parent => String(recordOf(parent)['sha'])),
      logs,
      version: config.version,
    })
  }
}

export async function verifyLocalNpmScanSource(config: {
  packageName: string
  packageVersion: string
  publishRunId: number
  sourceSha: string
  stageId: string
}): Promise<void> {
  if (
    !SHA_RE.test(config.sourceSha) ||
    !Number.isSafeInteger(config.publishRunId) ||
    config.publishRunId <= 0
  ) {
    receiptError('an invalid local scan source identity')
  }
  const repository = await currentRepository()
  const metadata = recordOf(await githubJson(`repos/${repository}`))
  const defaultBranch = metadata['default_branch']
  if (typeof defaultBranch !== 'string' || defaultBranch === '') {
    receiptError('repository metadata without a default branch')
  }
  const publishRun = validateTrustedWorkflowRun(
    await githubJson(`repos/${repository}/actions/runs/${config.publishRunId}`),
    { defaultBranch, repository, runId: config.publishRunId },
  )
  const sourceCommit = await githubJson(
    `repos/${repository}/commits/${config.sourceSha}`,
  )
  const logs = await publishSourceLogs(repository, config.publishRunId)
  verifyNpmScanSourceBinding(sourceCommit, publishRun, {
    sourceSha: config.sourceSha,
    version: config.packageVersion,
    logs,
  })
  verifyLocalNpmScanStageBinding(logs, config)
}

export function verifyLocalNpmScanStageBinding(
  logs: string,
  config: { packageName: string; packageVersion: string; stageId: string },
): void {
  if (
    !logs.includes(
      `+ ${config.packageName}@${config.packageVersion} (staged with id ${config.stageId})`,
    )
  ) {
    receiptError('a stage absent from the verified publish run')
  }
}

async function publishSourceLogs(
  repository: string,
  runId: number,
): Promise<string> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'npm-source-logs-'))
  try {
    const archivePath = path.join(directory, 'logs.zip')
    const archiveLimit = 33_554_432
    await downloadGithubDispatchApi(
      `repos/${repository}/actions/runs/${runId}/logs`,
      archivePath,
      archiveLimit,
    )
    const files = extractZipArchive(readFileSync(archivePath), {
      maxArchiveBytes: archiveLimit,
      maxEntries: 500,
      maxEntryBytes: archiveLimit,
      maxTotalBytes: 134_217_728,
    })
    return stripVTControlCharacters(
      files.map(file => file.data.toString('utf8')).join('\n'),
    ).replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z +/gmu, '')
  } finally {
    safeDeleteSync(directory)
  }
}

async function verifyReceiptProducerRuns(config: {
  repository: string
  receipt: NpmRemoteScanReceipt
  rawScanRun: Record<string, unknown>
}): Promise<void> {
  const repositoryMetadata = recordOf(
    await githubJson(`repos/${config.repository}`),
  )
  const defaultBranch = repositoryMetadata['default_branch']
  if (typeof defaultBranch !== 'string' || defaultBranch === '') {
    receiptError('repository metadata without a default branch')
  }
  validateTrustedWorkflowRun(config.rawScanRun, {
    defaultBranch,
    repository: config.repository,
    runId: config.receipt.runId,
  })
  const jobs = recordOf(
    await githubJson(
      `repos/${config.repository}/actions/runs/${config.receipt.runId}/attempts/${config.receipt.runAttempt}/jobs?per_page=100`,
    ),
  )['jobs']
  const scanJobs = Array.isArray(jobs)
    ? jobs.filter(job => recordOf(job)['name'] === 'Scan staged npm package')
    : []
  if (
    scanJobs.length !== 1 ||
    recordOf(scanJobs[0])['conclusion'] !== 'success'
  ) {
    receiptError('a missing or unsuccessful scan job')
  }
  const publishRun = validateTrustedWorkflowRun(
    await githubJson(
      `repos/${config.repository}/actions/runs/${config.receipt.publishRunId}`,
    ),
    {
      defaultBranch,
      repository: config.repository,
      runId: config.receipt.publishRunId,
    },
  )
  const sourceCommit = recordOf(
    await githubJson(
      `repos/${config.repository}/commits/${config.receipt.sourceSha}`,
    ),
  )
  verifyNpmScanSourceBinding(sourceCommit, publishRun, {
    sourceSha: config.receipt.sourceSha,
    version: config.receipt.packageVersion,
    logs: await publishSourceLogs(
      config.repository,
      config.receipt.publishRunId,
    ),
  })
}

export async function verifyNpmRemoteScanRun(
  runId: number,
  selected: readonly string[],
  entries: readonly StageListEntry[],
): Promise<string[] | undefined> {
  const receipt = await verifyNpmRemoteScanReceiptRun(runId, selected, entries)
  return receipt ? [receipt.stageId] : undefined
}

export async function verifyNpmRemoteScanReceiptRun(
  runId: number,
  selected: readonly string[],
  entries: readonly StageListEntry[],
): Promise<NpmRemoteScanReceipt | undefined> {
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    receiptError('an invalid workflow run ID')
  }
  const repository = await currentRepository()
  const rawRun = recordOf(
    await githubJson(`repos/${repository}/actions/runs/${runId}`),
  )
  const runAttempt = validRunAttempt(rawRun, runId)
  const listing = recordOf(
    await githubJson(
      `repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`,
    ),
  )
  const artifactName = npmScanReceiptArtifactName(runId, runAttempt)
  const artifact = uniqueArtifactOf(listing['artifacts'], artifactName)
  if (!artifact) {
    return undefined
  }
  if (!isNpmRemoteScanArtifact(artifact, runId)) {
    receiptError('invalid artifact metadata')
  }
  const { id: artifactId, digest } = artifact
  const directory = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-receipt-'))
  const archivePath = path.join(directory, 'artifact.zip')
  try {
    await downloadGithubDispatchApi(
      `repos/${repository}/actions/artifacts/${artifactId}/zip`,
      archivePath,
      MAX_ARCHIVE_BYTES,
    )
    const archive = readFileSync(archivePath)
    const actualDigest = `sha256:${crypto.hash('sha256', archive)}`
    if (digest !== actualDigest) {
      receiptError('artifact bytes that do not match GitHub metadata')
    }
    const files = extractZipArchive(archive, {
      maxArchiveBytes: MAX_ARCHIVE_BYTES,
      maxEntries: 1,
      maxEntryBytes: 262_144,
      maxTotalBytes: 262_144,
    })
    const receiptFile = files.length === 1 ? files[0] : undefined
    if (!receiptFile || receiptFile.name !== NPM_SCAN_RECEIPT_FILE) {
      receiptError('an unexpected artifact file set')
    }
    const receipt = parseSelectedNpmScanReceipt(
      JSON.parse(receiptFile.data.toString('utf8')) as unknown,
      selected,
    )
    if (!receipt) {
      return undefined
    }
    await verifyReceiptProducerRuns({
      rawScanRun: rawRun,
      receipt,
      repository,
    })
    verifyNpmRemoteScanBinding(receipt, {
      entries,
      repository,
      runAttempt,
      runId,
      selected,
    })
    return receipt
  } finally {
    safeDeleteSync(directory)
  }
}

function validRunAttempt(
  rawRun: Record<string, unknown>,
  runId: number,
): number {
  const runAttempt = rawRun['run_attempt']
  if (
    typeof runAttempt !== 'number' ||
    !Number.isSafeInteger(runAttempt) ||
    runAttempt <= 0
  ) {
    receiptError(`untrusted workflow run ${runId}`)
  }
  return runAttempt
}

function uniqueArtifactOf(
  value: unknown,
  artifactName: string,
): Record<string, unknown> | undefined {
  const matches = Array.isArray(value)
    ? value.filter(entry => recordOf(entry)['name'] === artifactName)
    : []
  if (matches.length === 0) {
    return undefined
  }
  if (matches.length !== 1) {
    receiptError(`${matches.length} matching artifacts`)
  }
  return recordOf(matches[0])
}
