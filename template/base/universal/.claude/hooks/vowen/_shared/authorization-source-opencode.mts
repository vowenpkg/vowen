import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import type { AuthorizationRecord } from './authorization-source.mts'
import { authorizationProvenance } from './authorization-provenance.mts'

interface OpenCodeDatabase {
  prepare: (sql: string) => { all: (...params: unknown[]) => unknown[] }
  close: () => void
}

interface OpenCodeSessionMessageRow {
  id: unknown
  type: unknown
  data: unknown
  time_created: unknown
}

function parseJson(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function readRows(databasePath: string, sessionId: string): unknown[] {
  try {
    const sqlite = process.getBuiltinModule('node:sqlite') as {
      DatabaseSync: new (
        filePath: string,
        options?:
          | {
              readonly readOnly?: boolean | undefined
            }
          | undefined,
      ) => OpenCodeDatabase
    }
    const database = new sqlite.DatabaseSync(databasePath, { readOnly: true })
    try {
      return readSessionMessageRows(database, sessionId)
    } finally {
      database.close()
    }
  } catch {
    return []
  }
}

// The v2 layout: one row per turn in `session_message`, whose `data` column
// holds the whole message JSON — a user turn carries its text at `.text`, an
// assistant turn carries `content[]` parts. A failed prepare yields no rows
// rather than an empty session.
function readSessionMessageRows(
  database: OpenCodeDatabase,
  sessionId: string,
): unknown[] {
  try {
    return database
      .prepare(
        'SELECT id, type, data, time_created FROM session_message WHERE session_id = ? ORDER BY time_created, seq',
      )
      .all(sessionId)
  } catch {
    return []
  }
}

function authorizationRecordFromSessionMessageRow(
  row: OpenCodeSessionMessageRow,
  sessionId: string,
  order: number,
): AuthorizationRecord | undefined {
  if (typeof row?.id !== 'string' || typeof row.data !== 'string') {
    return undefined
  }
  const message = parseJson(row.data)
  if (message === undefined) {
    return undefined
  }
  const role =
    row.type === 'assistant' || row.type === 'user' ? row.type : undefined
  if (role === undefined) {
    // `system` rows and future turn types carry no human-typed text.
    return undefined
  }
  let text = ''
  if (role === 'user') {
    text = typeof message['text'] === 'string' ? message['text'] : ''
  } else {
    const content = message['content']
    if (Array.isArray(content)) {
      text = content
        .filter(
          (piece): piece is Record<string, unknown> =>
            typeof piece === 'object' &&
            piece !== null &&
            piece['type'] === 'text' &&
            typeof piece['text'] === 'string',
        )
        .map(piece => piece['text'] as string)
        .join('')
    }
  }
  if (!text) {
    return undefined
  }
  const provenance =
    role === 'user' ? (authorizationProvenance(message) ?? 'human') : 'agent'
  return {
    __proto__: null,
    harness: 'opencode',
    order,
    provenance,
    role,
    sessionId,
    text,
    ...(typeof row.time_created === 'number'
      ? { timestamp: row.time_created }
      : {}),
  } as AuthorizationRecord
}

function recordsFromRows(
  rows: readonly unknown[],
  sessionId: string,
): AuthorizationRecord[] {
  const out: AuthorizationRecord[] = []
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const record = authorizationRecordFromSessionMessageRow(
      rows[i] as unknown as OpenCodeSessionMessageRow,
      sessionId,
      i,
    )
    if (record !== undefined) {
      out.push(record)
    }
  }
  return out
}

export function readOpenCodeAuthorization(
  databasePath: string | undefined,
  sessionId: string,
): AuthorizationRecord[] {
  if (!databasePath || !existsSync(databasePath)) {
    return []
  }
  return recordsFromRows(readRows(databasePath, sessionId), sessionId)
}

export function defaultOpenCodeDatabasePath(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const dataDir = environment['OPENCODE_DATA_DIR']
  if (dataDir) {
    return path.join(dataDir, 'opencode.db')
  }
  const home =
    environment['OPENCODE_HOME'] ?? environment['HOME'] ?? os.homedir()
  if (environment['XDG_DATA_HOME']) {
    return path.join(environment['XDG_DATA_HOME'], 'opencode', 'opencode.db')
  }
  return path.join(home, '.local', 'share', 'opencode', 'opencode.db')
}

// The OpenCode adapter feeds typed bypass prompts as a Claude-shaped JSONL
// transcript (one `{"content":…,"role":"user"}` line per typed prompt). It
// arrives through the `sourcePath` slot the database read also uses, so a
// `.jsonl` source means "scan these turns", never "open this database".
export function readOpenCodePromptTranscript(
  transcriptPath: string | undefined,
  sessionId: string,
): AuthorizationRecord[] {
  if (!transcriptPath || !transcriptPath.endsWith('.jsonl')) {
    return []
  }
  if (!existsSync(transcriptPath)) {
    return []
  }
  const out: AuthorizationRecord[] = []
  let raw = ''
  try {
    raw = readFileSync(transcriptPath, 'utf8')
  } catch {
    return []
  }
  const lines = raw.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (!line.trim()) {
      continue
    }
    const record = parseJson(line)
    if (record === undefined) {
      continue
    }
    const role = record['role']
    if (role !== 'assistant' && role !== 'user') {
      continue
    }
    const text = typeof record['content'] === 'string' ? record['content'] : ''
    if (!text) {
      continue
    }
    out.push({
      __proto__: null,
      harness: 'opencode',
      order: out.length,
      provenance:
        role === 'user'
          ? (authorizationProvenance(record) ?? 'human')
          : 'agent',
      role,
      sessionId,
      text,
    } as AuthorizationRecord)
  }
  return out
}
