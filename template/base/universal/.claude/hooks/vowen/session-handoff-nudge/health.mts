import { existsSync } from 'node:fs'

import {
  extractTurnPieces,
  readLines,
  resolveRoleAndContent,
} from '../_shared/transcript.mts'

export interface ThreadHealthSources {
  readonly authorizationHarness?: 'claude' | 'codex' | 'opencode' | undefined
  readonly rolloutPath?: string | undefined
  readonly sessionStoragePath?: string | undefined
  readonly transcriptPath?: string | undefined
}

export function countHumanTurns(
  transcriptPath: string | undefined,
): number | undefined {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return undefined
  }
  const lines = readLines(transcriptPath)
  let count = 0
  for (let i = 0, { length } = lines; i < length; i += 1) {
    let event: unknown
    try {
      event = JSON.parse(lines[i]!)
    } catch {
      continue
    }
    const resolved = resolveRoleAndContent(event)
    const pieces =
      resolved === undefined ? [] : extractTurnPieces(resolved.content)
    if (
      resolved?.role === 'user' &&
      !resolved.isSidechain &&
      resolved.isHumanAuthored &&
      pieces.some(piece => piece.trim().length > 0)
    ) {
      count += 1
    }
  }
  return count
}

function countStructuredEvents(
  sourcePath: string | undefined,
  matches: (event: Record<string, unknown>) => boolean,
): number | undefined {
  if (!sourcePath || !existsSync(sourcePath)) {
    return undefined
  }
  let count = 0
  const identities = new Set<string>()
  const lines = readLines(sourcePath)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    let event: unknown
    try {
      event = JSON.parse(lines[i]!)
    } catch {
      continue
    }
    if (event === null || typeof event !== 'object') {
      continue
    }
    const record = event as Record<string, unknown>
    if (!matches(record)) {
      continue
    }
    const identity = structuredEventIdentity(record)
    if (identity !== undefined) {
      if (identities.has(identity)) {
        continue
      }
      identities.add(identity)
    }
    count += 1
  }
  return count
}

function structuredEventIdentity(
  event: Record<string, unknown>,
): string | undefined {
  const fields = ['uuid', 'id', 'event_id', 'eventId', 'ordinal']
  const values: Array<[string, unknown]> = fields.map(field => [
    field,
    event[field],
  ])
  const payload = event['payload']
  if (payload !== null && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    for (let i = 0, { length } = fields; i < length; i += 1) {
      const field = fields[i]!
      values.push([`payload.${field}`, record[field]])
    }
  }
  for (let i = 0, { length } = values; i < length; i += 1) {
    const pair = values[i]!
    const field = pair[0]
    const value = pair[1]
    if (typeof value === 'string' || typeof value === 'number') {
      return `${field}:${String(value)}`
    }
  }
  return undefined
}

function isClaudeCompaction(event: Record<string, unknown>): boolean {
  return event['type'] === 'system' && event['subtype'] === 'compact_boundary'
}

function isCodexCompaction(event: Record<string, unknown>): boolean {
  if (event['type'] !== 'event_msg') {
    return false
  }
  const payload = event['payload']
  return (
    payload !== null &&
    typeof payload === 'object' &&
    (payload as Record<string, unknown>)['type'] === 'context_compacted'
  )
}

export function countCompactions(
  sources: ThreadHealthSources,
): number | undefined {
  if (sources.authorizationHarness === 'codex') {
    return countStructuredEvents(
      sources.rolloutPath ??
        sources.sessionStoragePath ??
        sources.transcriptPath,
      isCodexCompaction,
    )
  }
  if (sources.authorizationHarness === 'opencode') {
    return undefined
  }
  return countStructuredEvents(sources.transcriptPath, isClaudeCompaction)
}
