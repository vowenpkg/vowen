#!/usr/bin/env node

import { writeScriptStdout } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { spawnSync } from '../process/child-process.mts'
import { getEnvValue } from '../env/rewire.mts'

import { readStdin } from '../../../packages/ai/catalog/hooks/vowen/shared/transcript.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { isAdapterEvent } from './capabilities.mts'
import { parseBypassProtocol } from '../cli/terminal-link.mts'
import {
  extractEditedTargets,
  findVowenForkFinding,
} from './vowen-fork-detect.mts'
import {
  findAdapterRoot,
  normalizeToolInput,
  normalizeToolName,
  normalizeToolWorkingDir,
} from './util.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { AdapterDispatchResult, AdapterPayload } from './types.mts'

export { CODEX_TOOL_NAMES } from './util.mts'

export const SNAPSHOT_LAUNCHER = 'vowen-hook-snapshot'
export const DISPATCHER_REL = path.join(
  '.claude',
  'hooks',
  'vowen',
  'index.cjs',
)
export const HOOK_DISPATCH_TIMEOUT_MS = 15_000

function isVowenForkWriteTool(toolName: string | undefined): boolean {
  return (
    toolName === 'apply_patch' ||
    toolName === 'Bash' ||
    toolName === 'Edit' ||
    toolName === 'Write'
  )
}

function adapterProtocolResult(
  stdout: string,
): AdapterDispatchResult | undefined {
  const protocolReason = parseBypassProtocol(stdout)
  if (protocolReason === undefined || protocolReason.reason.trim() === '') {
    return undefined
  }
  return {
    blocked: true,
    text: protocolReason.reason,
    ...(protocolReason.presentation === undefined
      ? {}
      : { presentation: protocolReason.presentation }),
  }
}

export function blockedAction(payload: AdapterPayload): string {
  const rawName = payload.tool_name
  if (typeof rawName !== 'string') {
    return payload.hook_event_name
  }
  const toolName = normalizeToolName(rawName)
  const input = normalizeToolInput(toolName, payload.tool_input)
  if (toolName === 'Bash') {
    const command = input['command']
    if (typeof command === 'string') {
      const concise = command
        .replace(
          /(--token|--password|--secret|--api-key)\s+\S+/giu,
          '$1 [redacted]',
        )
        .replace(
          /\b(token|password|secret|api[_-]?key)=\S+/giu,
          '$1=[redacted]',
        )
        .replace(/\s+/gu, ' ')
        .trim()
      const preview =
        concise.length > 120 ? `${concise.slice(0, 117)}...` : concise
      return `Bash: ${preview}`
    }
  }
  const filePath = input['file_path']
  if (typeof filePath === 'string') {
    return `${toolName}: ${filePath}`
  }
  return toolName
}

export function renderAdapterBlock(
  event: AdapterPayload['hook_event_name'],
  reason: string,
  wireProtocol: AdapterPayload['wire_protocol'] = 'codex',
): string {
  if (wireProtocol === 'agents') {
    if (event === 'PreToolUse') {
      return JSON.stringify({ decision: 'deny', reason })
    }
    if (event === 'Stop') {
      return JSON.stringify({ decision: 'continue', reason })
    }
    return JSON.stringify({ decision: 'deny', reason })
  }
  if (event === 'PreToolUse') {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  }
  if (event === 'SessionStart') {
    return JSON.stringify({ continue: false, stopReason: reason })
  }
  return JSON.stringify({ decision: 'block', reason })
}

export function renderAdapterContext(
  event: AdapterPayload['hook_event_name'],
  text: string,
): string {
  if (event === 'Stop') {
    return JSON.stringify({ systemMessage: text })
  }
  return JSON.stringify({
    hookSpecificOutput: {
      additionalContext: text,
      hookEventName: event,
    },
  })
}

function writeAdapterContextIfPresent(
  event: AdapterPayload['hook_event_name'],
  text: string,
): void {
  if (text) {
    writeScriptStdout(`${renderAdapterContext(event, text)}\n`)
  }
}

function adapterErrorCode(error: unknown): string {
  if (error === undefined) {
    return 'none'
  }
  if (error === null || typeof error !== 'object' || !('code' in error)) {
    return 'unknown'
  }
  if (error.code === undefined) {
    return 'none'
  }
  // Bound diagnostic identifiers to short, single-line errno names.
  if (
    typeof error.code !== 'string' ||
    !/^[A-Z][A-Z0-9_]{0,31}$/.test(error.code)
  ) {
    return 'unknown'
  }
  return error.code
}

function adapterSignal(signal: unknown): string {
  if (signal === null || signal === undefined || signal === '') {
    return 'none'
  }
  // Accept only short POSIX signal names, without arbitrary log content.
  return typeof signal === 'string' && /^SIG[A-Z0-9]{1,16}$/.test(signal)
    ? signal
    : 'unknown'
}

function isAdapterTimeoutResult(result: {
  readonly error?: unknown | undefined
  readonly signal?: unknown | undefined
  readonly status: number | null
}): boolean {
  if (
    result.error === null ||
    typeof result.error !== 'object' ||
    !('code' in result.error)
  ) {
    return false
  }
  return (
    typeof result.error.code === 'string' && result.error.code === 'ETIMEDOUT'
  )
}

function writeAdapterTiming(
  event: AdapterPayload['hook_event_name'],
  startedAt: bigint,
  result?:
    | {
        readonly error?: unknown | undefined
        readonly signal?: unknown | undefined
        readonly status: number | null
      }
    | undefined,
  thrown = false,
): void {
  if (getEnvValue('VOWEN_HOOK_TIMING') !== '1') {
    return
  }
  const errorCode =
    result === undefined
      ? thrown
        ? 'unknown'
        : 'none'
      : adapterErrorCode(result.error)
  const signal = result === undefined ? 'unknown' : adapterSignal(result.signal)
  const status =
    result?.status !== null &&
    typeof result?.status === 'number' &&
    Number.isFinite(result.status)
      ? result.status
      : 'unknown'
  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6
  process.stderr.write(
    `[vowen-adapter-timing] event=${event} elapsed-ms=${elapsedMs.toFixed(1)} error=${errorCode} signal=${signal} status=${status}\n`,
  )
}

function adapterTimeoutTiming(stderr: string): string {
  if (getEnvValue('VOWEN_HOOK_TIMING') !== '1') {
    return ''
  }
  let started = 0
  let completed = 0
  for (const line of stderr.split(/\r?\n/)) {
    // Retain numeric progress only; stderr can contain private command output.
    if (
      /^\[vowen-hook-timing\] hook-start event=PreToolUse hook=[a-z][a-z0-9-]{0,79}$/.test(
        line,
      )
    ) {
      started += 1
    } else if (
      /^\[vowen-hook-timing\] hook-end event=PreToolUse hook=[a-z][a-z0-9-]{0,79} elapsed-ms=\d{1,8}\.\d$/.test(
        line,
      )
    ) {
      completed += 1
    }
  }
  return ` Timing: ${started} hooks started, ${completed} completed.`
}

function adapterDispatchResult(
  event: AdapterPayload['hook_event_name'],
  result: {
    readonly error?: unknown | undefined
    readonly signal?: unknown | undefined
    readonly status: number | null
    readonly stderr?: unknown | undefined
    readonly stdout?: unknown | undefined
  },
): AdapterDispatchResult {
  const stderr = String(result.stderr ?? '').trim()
  const stdout = String(result.stdout ?? '').trim()
  if (result.error || result.signal || result.status === null) {
    return {
      blocked: false,
      error: isAdapterTimeoutResult(result)
        ? `Vowen adapter evaluation timed out after ${HOOK_DISPATCH_TIMEOUT_MS}ms for ${event}. Run node .vowen/scripts/doctor.mts --hooks.${adapterTimeoutTiming(stderr)}`
        : `Vowen adapter evaluation failed for ${event}. Run node .vowen/scripts/doctor.mts --hooks.`,
      text: stderr || stdout,
    }
  }
  if (result.status !== 0 && result.status !== 2) {
    return {
      blocked: false,
      error: `Vowen adapter evaluation exited ${result.status} for ${event}. Run node .vowen/scripts/doctor.mts --hooks.`,
      text: stderr || stdout,
    }
  }
  if (result.status === 2) {
    const protocolResult = adapterProtocolResult(stdout)
    if (protocolResult !== undefined) {
      return protocolResult
    }
    return {
      blocked: true,
      text:
        (stderr && stderr !== 'Vowen guard blocked this action.'
          ? stderr
          : undefined) ||
        `Vowen blocked ${blockedAction(payload)}. The guard supplied no reason or bypass phrase.`,
    }
  }
  return adapterProtocolResult(stdout) ?? { blocked: false, text: stderr }
}

export function adapterAuthorizationPayload(
  payload: AdapterPayload,
): AdapterPayload {
  const harness = payload.authorization_harness ?? 'codex'
  return {
    ...payload,
    authorization_harness: harness,
    session_id:
      payload.session_id ??
      (harness === 'codex' ? getEnvValue('CODEX_THREAD_ID') : undefined),
  }
}

export function dispatchVowenGuards(config: {
  readonly payload: AdapterPayload
  readonly repoRoot: string
}): AdapterDispatchResult {
  const { repoRoot } = config
  const payload = adapterAuthorizationPayload(config.payload)
  const rawName = payload.tool_name
  const toolName =
    rawName === undefined ? undefined : normalizeToolName(rawName)
  const toolInput =
    toolName === undefined
      ? undefined
      : normalizeToolInput(toolName, payload.tool_input)
  const translated = {
    ...payload,
    origin_cwd: payload.cwd,
    cwd:
      toolName === undefined || toolInput === undefined
        ? payload.cwd
        : normalizeToolWorkingDir(payload.cwd, toolName, toolInput),
    ...(toolName === undefined
      ? {}
      : {
          tool_input: toolInput,
          tool_name: toolName,
        }),
  }
  const authorizationHarness = payload.authorization_harness
  const authorizationSessionId = payload.session_id
  const authorizationPath =
    payload.rollout_path ??
    payload.session_storage_path ??
    payload.transcript_path
  const authorizationEnvironment = {
    ...process.env,
    VOWEN_AUTHORIZATION_HARNESS: authorizationHarness,
    VOWEN_HOOK_VERBOSE_BLOCKS: '1',
    ...(authorizationSessionId === undefined
      ? { VOWEN_AUTHORIZATION_SESSION_ID: undefined }
      : { VOWEN_AUTHORIZATION_SESSION_ID: authorizationSessionId }),
    ...(authorizationPath === undefined
      ? { VOWEN_AUTHORIZATION_PATH: undefined }
      : { VOWEN_AUTHORIZATION_PATH: authorizationPath }),
  }
  const timingEnabled = getEnvValue('VOWEN_HOOK_TIMING') === '1'
  const startedAt = timingEnabled ? process.hrtime.bigint() : undefined
  try {
    const result = spawnSync(SNAPSHOT_LAUNCHER, [payload.hook_event_name], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: authorizationEnvironment,
      input: JSON.stringify(translated),
      timeout: HOOK_DISPATCH_TIMEOUT_MS,
    })
    if (startedAt !== undefined) {
      writeAdapterTiming(payload.hook_event_name, startedAt, result)
    }
    return adapterDispatchResult(payload.hook_event_name, result)
  } catch {
    if (startedAt !== undefined) {
      writeAdapterTiming(payload.hook_event_name, startedAt, undefined, true)
    }
    return {
      blocked: false,
      error: `Vowen adapter evaluation crashed for ${payload.hook_event_name}. Run node .vowen/scripts/doctor.mts --hooks.`,
      text: '',
    }
  }
}

function parsePayload(
  raw: string,
  expectedEvent?: AdapterPayload['hook_event_name'] | undefined,
): AdapterPayload | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const payload = parsed as Record<string, unknown>
  const camelEvent = payload['hookEventName']
  if (isAdapterEvent(camelEvent) && typeof payload['cwd'] === 'string') {
    if (expectedEvent !== undefined && camelEvent !== expectedEvent) {
      return undefined
    }
    const toolCall =
      typeof payload['toolCall'] === 'object' && payload['toolCall'] !== null
        ? (payload['toolCall'] as Record<string, unknown>)
        : undefined
    return {
      ...payload,
      cwd: payload['cwd'],
      hook_event_name: camelEvent,
      wire_protocol: 'agents',
      authorization_harness: 'agents',
      ...(typeof toolCall?.['name'] === 'string'
        ? { tool_name: toolCall['name'] }
        : {}),
      ...(toolCall?.['args'] !== undefined
        ? { tool_input: toolCall['args'] }
        : {}),
      ...(typeof payload['transcriptPath'] === 'string'
        ? { transcript_path: payload['transcriptPath'] }
        : {}),
      ...(typeof payload['conversationId'] === 'string'
        ? { session_id: payload['conversationId'] }
        : {}),
    } as AdapterPayload
  }
  if (
    !isAdapterEvent(payload['hook_event_name']) ||
    (expectedEvent !== undefined &&
      payload['hook_event_name'] !== expectedEvent) ||
    typeof payload['cwd'] !== 'string'
  ) {
    return undefined
  }
  return payload as AdapterPayload
}

async function localForkFinding(
  payload: AdapterPayload,
): Promise<Awaited<ReturnType<typeof findVowenForkFinding>>> {
  if (
    payload.hook_event_name !== 'PreToolUse' ||
    !isVowenForkWriteTool(payload.tool_name)
  ) {
    return undefined
  }
  const targets = extractEditedTargets({
    cwd: payload.cwd,
    toolInput: payload.tool_input,
    toolName: payload.tool_name,
  })
  if (!targets.length) {
    return undefined
  }
  return findVowenForkFinding({
    targets,
    authorization: adapterAuthorizationPayload(payload),
  })
}

export interface RunAdapterOptions {
  readonly expectedEvent?: AdapterPayload['hook_event_name'] | undefined
}

export async function runAdapter(
  options: RunAdapterOptions = {},
): Promise<void> {
  const { expectedEvent } = options
  let raw = ''
  try {
    raw = await readStdin()
  } catch {
    if (expectedEvent === 'PreToolUse') {
      writeScriptStdout(
        `${renderAdapterBlock(
          expectedEvent,
          'Vowen adapter could not read the PreToolUse payload. Retry after node .vowen/scripts/doctor.mts --hooks.',
        )}\n`,
      )
    }
    return
  }
  const payload = raw ? parsePayload(raw, expectedEvent) : undefined
  if (payload === undefined) {
    if (expectedEvent === 'PreToolUse') {
      writeScriptStdout(
        `${renderAdapterBlock(
          expectedEvent,
          'Vowen adapter received an invalid PreToolUse payload. Retry after node .vowen/scripts/doctor.mts --hooks.',
        )}\n`,
      )
    }
    return
  }
  const repoRoot = findAdapterRoot(payload.cwd)
  const dispatched = dispatchVowenGuards({ payload, repoRoot })
  if (dispatched.blocked) {
    writeScriptStdout(
      `${renderAdapterBlock(
        payload.hook_event_name,
        dispatched.text || `Vowen blocked ${blockedAction(payload)}.`,
        payload.wire_protocol,
      )}\n`,
    )
    return
  }
  const forkFinding = await localForkFinding(payload)
  if (forkFinding?.kind === 'block') {
    writeScriptStdout(
      `${renderAdapterBlock(
        payload.hook_event_name,
        forkFinding.message,
        payload.wire_protocol,
      )}\n`,
    )
    return
  }
  if (
    dispatched.error !== undefined &&
    payload.hook_event_name === 'PreToolUse'
  ) {
    writeScriptStdout(
      `${renderAdapterBlock(
        payload.hook_event_name,
        dispatched.error,
        payload.wire_protocol,
      )}\n`,
    )
    return
  }
  if (
    payload.wire_protocol === 'agents' &&
    payload.hook_event_name === 'PreToolUse'
  ) {
    writeScriptStdout(`${JSON.stringify({ decision: 'allow' })}\n`)
    return
  }
  const context = [
    dispatched.text,
    forkFinding?.kind === 'notify' ? forkFinding.message : undefined,
  ]
    .filter(Boolean)
    .join('\n')
  writeAdapterContextIfPresent(payload.hook_event_name, context)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'adapts cross-agent lifecycle hook events to the canonical vowen hook dispatcher',
  help: `Usage: node .vowen/scripts/cross-cli/run.mts

Reads one lifecycle hook payload from stdin and writes the event-specific
decision or context object to stdout.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  const event = process.argv[2]
  runMain(
    () =>
      runAdapter({
        expectedEvent: isAdapterEvent(event) ? event : undefined,
      }),
    SCRIPT_META,
  )
}
