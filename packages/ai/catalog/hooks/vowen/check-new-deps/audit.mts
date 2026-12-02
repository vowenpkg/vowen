import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { stringify } from '../_shared/package/url.mts'
import type { PackageURL } from '../_shared/package/url.mts'
import { errorMessage, getDefaultLogger } from '../_shared/runtime-util.mts'
import { resolveProjectPath } from '../_shared/paths.mts'

import type {
  AuditRecord,
  BatchOutcome,
  CheckResult,
  Dep,
  HookInput,
  Verdict,
} from './types.mts'

const AUDIT_LOG_FILE = path.join(
  os.homedir(),
  '.claude',
  'audit',
  'check-new-deps.jsonl',
)
const logger = getDefaultLogger()

export function deriveSessionId(hook: HookInput): string | undefined {
  if (hook.session_id) return hook.session_id
  if (!hook.transcript_path) return undefined
  const base = path.basename(hook.transcript_path)
  const dotIndex = base.lastIndexOf('.')
  return dotIndex === -1 ? base : base.slice(0, dotIndex)
}

export function buildAuditRecords(
  hook: HookInput,
  deps: Dep[],
  outcome: BatchOutcome,
): AuditRecord[] {
  const session = deriveSessionId(hook)
  const repo = path.basename(resolveProjectPath())
  const ts = Date.now()
  const blockedByPurl = new Map<string, CheckResult>(
    outcome.blocked.map(result => [result.purl, result]),
  )

  return deps.map(dep => {
    const purl = stringify(dep as unknown as PackageURL)
    const blocked = blockedByPurl.get(purl)
    const verdict: Verdict = blocked
      ? 'block'
      : outcome.ok.has(purl)
        ? 'allow'
        : 'unknown'
    return {
      ts,
      repo,
      type: dep.type,
      name: dep.name,
      namespace: dep.namespace,
      version: dep.version,
      verdict,
      reason: blocked?.reason,
      session,
    }
  })
}

export async function appendAuditRecords(
  records: AuditRecord[],
  filePath = AUDIT_LOG_FILE,
): Promise<void> {
  if (records.length === 0) return
  try {
    await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const body = records.map(record => JSON.stringify(record)).join('\n') + '\n'
    await fsp.appendFile(filePath, body, { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    logger.error(
      `check-new-deps audit log write failed: ${errorMessage(error)}`,
    )
  }
}

export async function recordCheckOutcome(
  hook: HookInput,
  deps: Dep[],
  outcome: BatchOutcome,
  filePath?: string | undefined,
): Promise<void> {
  try {
    await appendAuditRecords(
      buildAuditRecords(hook, deps, outcome),
      filePath ?? AUDIT_LOG_FILE,
    )
  } catch (error) {
    logger.error(
      `check-new-deps audit record build failed: ${errorMessage(error)}`,
    )
  }
}

export { AUDIT_LOG_FILE }
