import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'

import type { Dirent } from 'node:fs'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { authorizationProvenance } from './authorization-provenance.mts'
import { resolveTranscriptPath } from './authorization-path.mts'
import type { AuthorizationProvenance } from './authorization-provenance.mts'
import { sortedStrings } from './sorted-by.mts'
import {
  defaultOpenCodeDatabasePath,
  readOpenCodeAuthorization,
  readOpenCodePromptTranscript,
} from './authorization-source-opencode.mts'

export type AuthorizationHarness = 'claude' | 'codex' | 'opencode'
export type { AuthorizationProvenance } from './authorization-provenance.mts'

export interface AuthorizationRecord {
  readonly harness: AuthorizationHarness
  readonly order: number
  readonly provenance: AuthorizationProvenance
  readonly role: 'assistant' | 'user'
  readonly sessionId: string
  readonly text: string
  readonly timestamp?: string | number | undefined
}

export interface AuthorizationIdentity {
  readonly harness?: AuthorizationHarness | undefined
  readonly transcriptPath?: string | undefined
  readonly rolloutPath?: string | undefined
  readonly sessionStoragePath?: string | undefined
  readonly sessionId?: string | undefined
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined
}

export interface AuthorizationPayloadIdentity {
  readonly authorization_harness?: AuthorizationHarness | undefined
  readonly rollout_path?: string | undefined
  readonly session_id?: string | undefined
  readonly session_storage_path?: string | undefined
  readonly transcript_path?: string | undefined
}

export type AuthorizationInput =
  | AuthorizationIdentity
  | AuthorizationPayloadIdentity
  | string
  | undefined

export function authorizationIdentity(
  input: AuthorizationInput,
): AuthorizationIdentity {
  if (typeof input === 'string' || input === undefined) {
    return { transcriptPath: input }
  }
  const payload = input as AuthorizationPayloadIdentity
  const identity = input as AuthorizationIdentity
  return {
    ...(identity.environment === undefined
      ? {}
      : { environment: identity.environment }),
    ...(payload.authorization_harness === undefined
      ? identity.harness === undefined
        ? {}
        : { harness: identity.harness }
      : { harness: payload.authorization_harness }),
    ...(payload.transcript_path === undefined
      ? identity.transcriptPath === undefined
        ? {}
        : { transcriptPath: identity.transcriptPath }
      : { transcriptPath: payload.transcript_path }),
    ...(payload.rollout_path === undefined
      ? identity.rolloutPath === undefined
        ? {}
        : { rolloutPath: identity.rolloutPath }
      : { rolloutPath: payload.rollout_path }),
    ...(payload.session_storage_path === undefined
      ? identity.sessionStoragePath === undefined
        ? {}
        : { sessionStoragePath: identity.sessionStoragePath }
      : { sessionStoragePath: payload.session_storage_path }),
    ...(payload.session_id === undefined
      ? identity.sessionId === undefined
        ? {}
        : { sessionId: identity.sessionId }
      : { sessionId: payload.session_id }),
  }
}

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,256}$/u
const JSONL_CHUNK_BYTES = 64 * 1024
const JSONL_LINE_BYTES = 4 * 1024 * 1024
const AUTHORIZATION_CACHE_LIMIT = 32
const authorizationRecordCache = new Map<
  string,
  readonly AuthorizationRecord[]
>()

interface JsonLineBuffer {
  discarding: boolean
  fragments: string[]
  lineBytes: number
}

function appendLineFragment(config: {
  readonly fragment: string
  readonly hasNewline: boolean
  readonly state: JsonLineBuffer
}): void {
  const { fragment, hasNewline, state } = Object.assign(
    Object.create(null),
    config,
  ) as typeof config
  if (state.discarding) {
    return
  }
  if (fragment) {
    state.fragments.push(fragment)
    state.lineBytes += Buffer.byteLength(fragment, 'utf8')
  }
  const trailingCarriageReturn = state.fragments.at(-1)?.endsWith('\r') === true
  const lineBytesWithoutTerminator =
    state.lineBytes - (hasNewline && trailingCarriageReturn ? 1 : 0)
  const pendingCarriageReturn =
    !hasNewline &&
    trailingCarriageReturn &&
    state.lineBytes <= JSONL_LINE_BYTES + 1
  if (lineBytesWithoutTerminator > JSONL_LINE_BYTES && !pendingCarriageReturn) {
    state.fragments = []
    state.lineBytes = 0
    state.discarding = true
  }
}

function trimLineTerminator(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function environmentOf(
  identity: AuthorizationIdentity,
): Readonly<Record<string, string | undefined>> {
  return identity.environment ?? process.env
}

function textPieces(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (!Array.isArray(value)) {
    return []
  }
  const out: string[] = []
  for (let i = 0, { length } = value; i < length; i += 1) {
    const block = value[i]
    if (typeof block === 'string') {
      out.push(block)
    } else if (block !== null && typeof block === 'object') {
      const item = block as Record<string, unknown>
      if (item['type'] === 'tool_result' || item['type'] === 'tool_use') {
        continue
      }
      if (typeof item['text'] === 'string') {
        out.push(item['text'])
      }
      if (typeof item['content'] === 'string') {
        out.push(item['content'])
      }
    }
  }
  return out
}

function readJsonLines(
  filePath: string,
  visit: (line: string, order: number) => void,
): void {
  let fd: number | undefined
  try {
    const stats = statSync(filePath)
    if (!stats.isFile()) {
      return
    }
    fd = openSync(filePath, 'r')
    const buffer = Buffer.alloc(JSONL_CHUNK_BYTES)
    const decoder = new StringDecoder('utf8')
    const lineState: JsonLineBuffer = {
      discarding: false,
      fragments: [],
      lineBytes: 0,
    }
    let order = 0
    let bytesRead = 0
    const consume = (line: string): void => {
      if (line && Buffer.byteLength(line, 'utf8') <= JSONL_LINE_BYTES) {
        visit(line, order)
      }
      order += 1
    }
    const processText = (text: string): void => {
      let offset = 0
      while (offset < text.length) {
        const newline = text.indexOf('\n', offset)
        const end = newline < 0 ? text.length : newline
        const fragment = text.slice(offset, end)
        appendLineFragment({
          fragment,
          hasNewline: newline >= 0,
          state: lineState,
        })
        if (newline < 0) {
          return
        }
        if (lineState.discarding) {
          order += 1
        } else {
          consume(trimLineTerminator(lineState.fragments.join('')))
        }
        lineState.discarding = false
        lineState.fragments = []
        lineState.lineBytes = 0
        offset = newline + 1
      }
    }
    while (bytesRead < stats.size) {
      const count = readSync(fd, buffer, 0, buffer.length, bytesRead)
      if (count === 0) {
        break
      }
      bytesRead += count
      processText(decoder.write(buffer.subarray(0, count)))
    }
    processText(decoder.end())
    if (lineState.fragments.length > 0 && !lineState.discarding) {
      consume(lineState.fragments.join(''))
    }
  } catch {
    return
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}

function codexText(payload: Record<string, unknown>): string[] {
  const eventType = payload['type']
  if (eventType === 'user_message') {
    return textPieces(payload['message'] ?? payload['text'])
  }
  if (eventType === 'message' || eventType === 'response_item') {
    const role = payload['role']
    if (role !== 'assistant' && role !== 'user') {
      return []
    }
    return textPieces(
      payload['content'] ?? payload['message'] ?? payload['text'],
    )
  }
  return []
}

function parseCodexLine(
  line: string,
):
  | { event: Record<string, unknown>; payload: Record<string, unknown> }
  | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') {
    return undefined
  }
  const event = parsed as Record<string, unknown>
  const payload =
    event['payload'] !== null && typeof event['payload'] === 'object'
      ? {
          type: event['type'],
          ...(event['payload'] as Record<string, unknown>),
        }
      : event
  return { event, payload }
}

function codexSessionMetadataId(
  event: Record<string, unknown>,
): string | undefined {
  if (event['type'] !== 'session_meta') {
    return undefined
  }
  const metadata =
    event['payload'] !== null && typeof event['payload'] === 'object'
      ? (event['payload'] as Record<string, unknown>)
      : event
  const value = metadata['id'] ?? metadata['session_id']
  return typeof value === 'string' ? value : undefined
}

function codexAuthorizationRecord(
  event: Record<string, unknown>,
  payload: Record<string, unknown>,
  order: number,
  sessionId: string,
): AuthorizationRecord | undefined {
  const pieces = codexText(payload)
  if (!pieces.length) {
    return undefined
  }
  const role = payload['role'] === 'assistant' ? 'assistant' : 'user'
  return {
    harness: 'codex',
    order,
    provenance:
      role === 'user' ? authorizationProvenance(event, payload) : 'agent',
    role,
    sessionId,
    text: pieces.join('\n'),
    ...(typeof event['timestamp'] === 'string' ||
    typeof event['timestamp'] === 'number'
      ? { timestamp: event['timestamp'] }
      : {}),
  }
}

function readCodex(
  rolloutPath: string | undefined,
  sessionId: string,
): AuthorizationRecord[] {
  if (!rolloutPath || !existsSync(rolloutPath)) {
    return []
  }
  const out: AuthorizationRecord[] = []
  let declaredSessionId: string | undefined
  let sawSessionMetadata = false
  let sessionMismatch = false
  readJsonLines(rolloutPath, (line, order) => {
    const parsed = parseCodexLine(line)
    if (parsed === undefined) {
      return
    }
    const metadataSessionId = codexSessionMetadataId(parsed.event)
    if (metadataSessionId !== undefined) {
      sawSessionMetadata = true
      declaredSessionId ??= metadataSessionId
      if (declaredSessionId !== sessionId || metadataSessionId !== sessionId) {
        sessionMismatch = true
      }
    }
    const record = codexAuthorizationRecord(
      parsed.event,
      parsed.payload,
      order,
      sessionId,
    )
    if (record !== undefined) {
      out.push(record)
    }
  })
  return sessionMismatch || !sawSessionMetadata ? [] : out
}

function matchingDirectories(root: string, pattern: RegExp): string[] {
  try {
    const entries = readdirSync(root, { withFileTypes: true })
    const out: string[] = []
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      if (entry.isDirectory() && pattern.test(entry.name)) {
        out.push(path.join(root, entry.name))
      }
    }
    return out
  } catch {
    return []
  }
}

function resolveCodexHome(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const configured = environment['CODEX_HOME']
  if (configured) {
    return configured
  }
  const home = environment['HOME'] ?? os.homedir()
  return path.join(home, '.codex')
}

function resolveCodexRollout(
  home: string | undefined,
  sessionId: string,
): string | undefined {
  if (!home || !SESSION_ID_RE.test(sessionId)) {
    return undefined
  }
  const sessions = path.join(home, 'sessions')
  if (!existsSync(sessions)) {
    return undefined
  }
  const years = matchingDirectories(sessions, /^\d{4}$/u)
  const months = years.flatMap(year => matchingDirectories(year, /^\d{2}$/u))
  const dates = months.flatMap(month => matchingDirectories(month, /^\d{2}$/u))
  const orderedDates = sortedStrings(dates)
  for (let i = orderedDates.length - 1; i >= 0; i -= 1) {
    let entries: Dirent[]
    try {
      entries = readdirSync(orderedDates[i]!, { withFileTypes: true })
    } catch {
      continue
    }
    for (let j = 0, { length: entryCount } = entries; j < entryCount; j += 1) {
      const entry = entries[j]!
      if (entry.isFile() && entry.name.endsWith(`-${sessionId}.jsonl`)) {
        return path.join(orderedDates[i]!, entry.name)
      }
    }
  }
  return undefined
}

export function resolveCodexAuthorizationRolloutPath(config: {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly sessionId: string
}): string | undefined {
  const { environment, sessionId } = config
  return resolveCodexRollout(resolveCodexHome(environment), sessionId)
}

export function readAuthorizationRecords(
  input: AuthorizationInput = {},
): AuthorizationRecord[] {
  const identity = authorizationIdentity(input)
  const environment = environmentOf(identity)
  const sourcePath =
    resolveTranscriptPath({
      transcriptPath: identity.transcriptPath,
      environment,
    }) ?? environment['KEEL_AUTHORIZATION_PATH']
  const harness = resolveAuthorizationHarness(
    identity,
    environment,
    identity.transcriptPath,
  )
  const resolvedHarness = harness ?? (sourcePath ? 'claude' : undefined)
  const sessionId = resolveAuthorizationSessionId(
    identity,
    environment,
    resolvedHarness,
    sourcePath,
  )
  if (
    !sessionId ||
    (resolvedHarness !== 'claude' && !SESSION_ID_RE.test(sessionId))
  ) {
    return []
  }
  if (resolvedHarness === undefined) {
    return []
  }
  const sourcePathForCache = sourcePathForHarness(
    resolvedHarness,
    identity,
    environment,
    sessionId,
  )
  // SQLite changes may live in OpenCode's WAL while the database stat stays
  // unchanged, so cache only the append-only Codex rollout source.
  const cacheKey =
    resolvedHarness === 'codex'
      ? authorizationCacheKey(resolvedHarness, sourcePathForCache, sessionId)
      : undefined
  if (cacheKey !== undefined) {
    const cached = authorizationRecordCache.get(cacheKey)
    if (cached !== undefined) {
      return cached.map(record => ({ ...record }))
    }
  }
  const records = readSourceForHarness(
    resolvedHarness,
    identity,
    environment,
    sessionId,
    sourcePathForCache,
  )
  if (cacheKey !== undefined) {
    cacheAuthorizationRecords(cacheKey, records)
  }
  return records
}

function resolveAuthorizationHarness(
  identity: AuthorizationIdentity,
  environment: Readonly<Record<string, string | undefined>>,
  explicitTranscriptPath: string | undefined,
): AuthorizationHarness | undefined {
  if (identity.harness !== undefined) {
    return identity.harness
  }
  const configured = environment['KEEL_AUTHORIZATION_HARNESS']
  if (
    configured === 'claude' ||
    configured === 'codex' ||
    configured === 'opencode'
  ) {
    return configured
  }
  // Claude's native transcript lives under its projects directory. This path
  // shape takes precedence over inherited Codex/OpenCode variables in child
  // processes, while an adapter-provided rollout path remains cross-harness.
  if (isClaudeTranscriptPath(explicitTranscriptPath)) {
    return 'claude'
  }
  if (environment['CODEX_THREAD_ID'] !== undefined) {
    return 'codex'
  }
  if (environment['OPENCODE_SESSION_ID'] !== undefined) {
    return 'opencode'
  }
  if (explicitTranscriptPath !== undefined) {
    return 'claude'
  }
  return undefined
}

function isClaudeTranscriptPath(filePath: string | undefined): boolean {
  if (filePath === undefined) {
    return false
  }
  const normalized = normalizePath(filePath)
  return (
    normalized.includes('/.claude/projects/') && normalized.endsWith('.jsonl')
  )
}

function resolveAuthorizationSessionId(
  identity: AuthorizationIdentity,
  environment: Readonly<Record<string, string | undefined>>,
  harness: AuthorizationHarness | undefined,
  sourcePath: string | undefined,
): string | undefined {
  if (identity.sessionId !== undefined) {
    return identity.sessionId
  }
  if (environment['KEEL_AUTHORIZATION_SESSION_ID'] !== undefined) {
    return environment['KEEL_AUTHORIZATION_SESSION_ID']
  }
  if (harness === 'codex' && environment['CODEX_THREAD_ID'] !== undefined) {
    return environment['CODEX_THREAD_ID']
  }
  if (
    harness === 'opencode' &&
    environment['OPENCODE_SESSION_ID'] !== undefined
  ) {
    return environment['OPENCODE_SESSION_ID']
  }
  if (harness === 'claude' && sourcePath !== undefined) {
    return path.basename(sourcePath)
  }
  return undefined
}

function readSourceForHarness(
  harness: AuthorizationHarness,
  identity: AuthorizationIdentity,
  environment: Readonly<Record<string, string | undefined>>,
  sessionId: string,
  sourcePath?: string | undefined,
): AuthorizationRecord[] {
  if (harness === 'claude') {
    return []
  }
  if (harness === 'codex') {
    const rollout =
      identity.rolloutPath ??
      identity.transcriptPath ??
      sourcePath ??
      environment['CODEX_ROLLOUT_PATH']
    return readCodex(
      rollout ?? resolveCodexRollout(resolveCodexHome(environment), sessionId),
      sessionId,
    )
  }
  // The adapter hands typed bypass prompts over as a synthetic JSONL
  // transcript (payload `transcript_path`). Scan those turns directly; only
  // a non-JSONL source names the SQLite session store. A malformed payload
  // may carry a non-string path — treat it as absent rather than crash.
  const promptSource: string | undefined =
    typeof (identity.transcriptPath ?? sourcePath) === 'string'
      ? (identity.transcriptPath ?? sourcePath)
      : undefined
  if (promptSource !== undefined && promptSource.endsWith('.jsonl')) {
    return readOpenCodePromptTranscript(promptSource, sessionId)
  }
  const database =
    identity.sessionStoragePath ??
    environment['OPENCODE_SESSION_DB'] ??
    environment['OPENCODE_DB_PATH'] ??
    defaultOpenCodeDatabasePath(environment)
  return readOpenCodeAuthorization(database, sessionId)
}

function sourcePathForHarness(
  harness: AuthorizationHarness,
  identity: AuthorizationIdentity,
  environment: Readonly<Record<string, string | undefined>>,
  sessionId: string,
): string | undefined {
  if (harness === 'claude') {
    return undefined
  }
  if (harness === 'codex') {
    return (
      identity.rolloutPath ??
      identity.transcriptPath ??
      environment['KEEL_AUTHORIZATION_PATH'] ??
      environment['CODEX_ROLLOUT_PATH'] ??
      resolveCodexRollout(resolveCodexHome(environment), sessionId)
    )
  }
  return (
    identity.sessionStoragePath ??
    environment['KEEL_AUTHORIZATION_PATH'] ??
    environment['OPENCODE_SESSION_DB'] ??
    environment['OPENCODE_DB_PATH'] ??
    defaultOpenCodeDatabasePath(environment)
  )
}

function authorizationCacheKey(
  harness: AuthorizationHarness,
  sourcePath: string | undefined,
  sessionId: string,
): string | undefined {
  if (sourcePath === undefined) {
    return undefined
  }
  try {
    const canonicalPath = realpathSync(sourcePath)
    const stats = statSync(canonicalPath)
    return JSON.stringify([
      harness,
      sessionId,
      canonicalPath,
      stats.dev,
      stats.ino,
      stats.size,
      stats.mtimeMs,
    ])
  } catch {
    return undefined
  }
}

function cacheAuthorizationRecords(
  key: string,
  records: readonly AuthorizationRecord[],
): void {
  if (authorizationRecordCache.size >= AUTHORIZATION_CACHE_LIMIT) {
    const oldest = authorizationRecordCache.keys().next().value
    if (typeof oldest === 'string') {
      authorizationRecordCache.delete(oldest)
    }
  }
  authorizationRecordCache.set(
    key,
    Object.freeze(records.map(record => Object.freeze({ ...record }))),
  )
}

export function readHumanAuthorizationText(
  input: AuthorizationInput,
  lookback?: number | undefined,
): string {
  const records = readAuthorizationRecords(input)
  const human = records.filter(record => record.provenance === 'human')
  const selected =
    lookback === undefined ? human : human.slice(-Math.max(0, lookback))
  return selected.map(record => record.text).join('\n')
}

export function readAgentAuthorizationText(
  input: AuthorizationInput,
  lookback?: number | undefined,
): string {
  const records = readAuthorizationRecords(input)
  const agent = records.filter(
    record => record.role === 'user' && record.provenance !== 'human',
  )
  const selected =
    lookback === undefined ? agent : agent.slice(-Math.max(0, lookback))
  return selected.map(record => record.text).join('\n')
}
