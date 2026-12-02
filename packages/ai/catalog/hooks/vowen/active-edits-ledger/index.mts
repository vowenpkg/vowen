#!/usr/bin/env node
// Records edit observations for coordination. The supplied transcript path
// selects the actor key without reading transcript contents. Entries record
// paths and timestamps; they do not grant write ownership or permission to land.
// Recorder failures leave the tool call unblocked.

import path from 'node:path'

import {
  computeActorId,
  LEDGER_TTL_MS,
  ledgerFilePath,
  normalizeForLedger,
  readActorLedger,
  recordPath,
  resolveStoreRoot,
  sweepStaleLedgers,
  writeActorLedger,
} from '../_shared/active-edits-ledger.mts'
import { defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readFilePath } from '../_shared/payload.mts'
import { resolveProjectPath } from '../_shared/paths.mts'

const EDIT_TOOLS = new Set(['Edit', 'NotebookEdit', 'Write'])

function getProjectDir(): string {
  return resolveProjectPath()
}

export const check = (payload: ToolCallPayload): GuardResult => {
  if (!payload.tool_name || !EDIT_TOOLS.has(payload.tool_name)) {
    return undefined
  }
  const filePath = readFilePath(payload)
  if (!filePath) {
    return undefined
  }
  const transcriptPath = payload.transcript_path
  const actorId = computeActorId(transcriptPath)
  if (!actorId) {
    return undefined
  }
  const projectDir = getProjectDir()
  const storeRoot = resolveStoreRoot(projectDir)
  const fp = ledgerFilePath(storeRoot, actorId)
  const now = Date.now()
  const absPath = path.resolve(projectDir, filePath)
  const normalizedPath = normalizeForLedger(absPath)
  const existing = readActorLedger(fp)
  const updated = recordPath(existing, actorId, normalizedPath, {
    now,
    ttlMs: LEDGER_TTL_MS,
  })
  writeActorLedger(fp, {
    ...updated,
    pid: process.pid,
    label: transcriptPath ? path.basename(transcriptPath, '.jsonl') : undefined,
  })
  sweepStaleLedgers(storeRoot, { now, ttlMs: LEDGER_TTL_MS })
  return undefined
}

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Edit', 'NotebookEdit', 'Write'],
  type: 'nudge',
})
void runHook(hook, import.meta.url)
