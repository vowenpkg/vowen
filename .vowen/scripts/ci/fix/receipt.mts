import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface CiFixDeliveryReceipt {
  readonly destination: string
  readonly pushedSha: string
  readonly repo: string
  readonly sourceBranch: string
  readonly runId?: number | undefined
  readonly snapshot: string
  readonly batch?: CiFixBatchReceipt | undefined
}

export interface CiFixBatchReceipt {
  readonly batchId: string
  readonly generation: number
  readonly fencingToken: number
  readonly baseSha: string
  // Source commits are verified oldest to newest; the caller verifies ancestry.
  readonly headSha: string
  readonly sourceShas: readonly string[]
  readonly examinedThroughSha: string
  readonly findings: readonly CiFixBatchFinding[]
}

export interface CiFixBatchFinding {
  readonly id: string
  readonly sourceSha: string
  readonly disposition: 'pending' | 'fixed' | 'already-resolved' | 'superseded'
}

export function ciFixDeliveryReceiptPath(diagnosticsPath: string): string {
  return path.join(diagnosticsPath, 'delivery.json')
}

export function readCiFixGeneratedArtifacts(
  repair: unknown,
): readonly string[] | undefined {
  const receipt = repair as {
    readonly generatedArtifacts?: unknown | undefined
  }
  return Array.isArray(receipt.generatedArtifacts) &&
    receipt.generatedArtifacts.every(artifact => typeof artifact === 'string')
    ? receipt.generatedArtifacts
    : undefined
}

export function readCiFixDeliveryReceipt(
  diagnosticsPath: string,
): CiFixDeliveryReceipt | undefined {
  try {
    const source = process
      .getBuiltinModule('node:fs')
      .readFileSync(ciFixDeliveryReceiptPath(diagnosticsPath), 'utf8')
    const parsed: unknown = JSON.parse(source)
    if (!isCiFixDeliveryReceipt(parsed)) {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

function isCiFixDeliveryReceipt(value: unknown): value is CiFixDeliveryReceipt {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const receipt = value as Record<string, unknown>
  const required = [
    'destination',
    'pushedSha',
    'repo',
    'snapshot',
    'sourceBranch',
  ]
  const runId = receipt['runId']
  return (
    required.every(field => typeof receipt[field] === 'string') &&
    (!('runId' in receipt) ||
      (typeof runId === 'number' &&
        Number.isSafeInteger(runId) &&
        runId > 0)) &&
    (!('batch' in receipt) || isCiFixBatchReceipt(receipt['batch']))
  )
}

export function isCiFixBatchReceipt(
  value: unknown,
): value is CiFixBatchReceipt {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const batch = value as Record<string, unknown>
  return (
    hasCiFixBatchHeader(batch) &&
    hasCiFixBatchReferences(batch) &&
    isCiFixBatchFindings(batch['findings'], batch['sourceShas'])
  )
}

function hasCiFixBatchHeader(batch: Record<string, unknown>): boolean {
  return (
    typeof batch['batchId'] === 'string' &&
    batch['batchId'].trim().length > 0 &&
    typeof batch['generation'] === 'number' &&
    Number.isSafeInteger(batch['generation']) &&
    batch['generation'] > 0 &&
    typeof batch['fencingToken'] === 'number' &&
    Number.isSafeInteger(batch['fencingToken']) &&
    batch['fencingToken'] > 0 &&
    isCiFixSha(batch['baseSha'])
  )
}

function hasCiFixBatchReferences(batch: Record<string, unknown>): boolean {
  const sourceShas = batch['sourceShas']
  return (
    Array.isArray(sourceShas) &&
    sourceShas.length > 0 &&
    sourceShas.every(isCiFixSha) &&
    new Set(sourceShas).size === sourceShas.length &&
    isCiFixSha(batch['headSha']) &&
    sourceShas.at(-1) === batch['headSha'] &&
    isCiFixSha(batch['examinedThroughSha']) &&
    sourceShas.includes(batch['examinedThroughSha'])
  )
}

function isCiFixBatchFindings(
  value: unknown,
  sourceShasValue: unknown,
): boolean {
  if (!Array.isArray(value) || !Array.isArray(sourceShasValue)) {
    return false
  }
  const findingIdentities = new Set<string>()
  return value.every((finding: unknown) => {
    if (typeof finding !== 'object' || finding === null) {
      return false
    }
    const item = finding as Record<string, unknown>
    if (
      typeof item['id'] !== 'string' ||
      item['id'].trim().length === 0 ||
      !isCiFixSha(item['sourceSha']) ||
      !sourceShasValue.includes(item['sourceSha']) ||
      !['pending', 'fixed', 'already-resolved', 'superseded'].includes(
        item['disposition'] as string,
      )
    ) {
      return false
    }
    const identity = `${item['id']}\0${item['sourceSha']}`
    if (findingIdentities.has(identity)) {
      return false
    }
    findingIdentities.add(identity)
    return true
  })
}

function isCiFixSha(value: unknown): value is string {
  // Git object IDs must use 40 lowercase hexadecimal characters.
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
}

export function writeCiFixDeliveryReceipt(
  diagnosticsPath: string,
  receipt: CiFixDeliveryReceipt,
): void {
  mkdirSync(diagnosticsPath, { recursive: true })
  const destination = ciFixDeliveryReceiptPath(diagnosticsPath)
  const temporary = `${destination}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
  renameSync(temporary, destination)
}
