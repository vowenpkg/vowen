import { parseNpmRemoteScanReceipt } from '../../npm/scan/receipt.mts'
import type { NpmRemoteScanReceipt } from '../../npm/scan/receipt.mts'

const SHA_RE = /^[a-f0-9]{40}$/u
const STAGE_ID_RE = /^[0-9a-f-]{36}$/u

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function isNpmRemoteScanArtifact(
  artifact: Record<string, unknown>,
  runId: number,
): artifact is Record<string, unknown> & { id: number; digest: string } {
  const id = artifact['id']
  const digest = artifact['digest']
  return (
    typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    id > 0 &&
    artifact['expired'] === false &&
    recordOf(artifact['workflow_run'])['id'] === runId &&
    typeof digest === 'string' &&
    /^sha256:[a-f0-9]{64}$/u.test(digest)
  )
}

export function parseSelectedNpmScanReceipt(
  value: unknown,
  selected: readonly string[],
): NpmRemoteScanReceipt | undefined {
  const receipt = recordOf(value)
  const stageId = receipt['stageId']
  const stageSha1 = receipt['stageSha1']
  const completeIdentity = ['packageName', 'packageVersion'].every(key => {
    const field = receipt[key]
    return typeof field === 'string' && field !== ''
  })
  if (
    completeIdentity &&
    typeof stageId === 'string' &&
    STAGE_ID_RE.test(stageId) &&
    typeof stageSha1 === 'string' &&
    SHA_RE.test(stageSha1) &&
    !selected.includes(stageId)
  ) {
    return undefined
  }
  return parseNpmRemoteScanReceipt(value)
}
