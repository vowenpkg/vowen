/**
 * @file Bounded native MCP commands with safe browser authorization.
 */

import process from 'node:process'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  collectWithDescendants,
  killProcesses,
  readProcessTable,
} from '../reset-process.mts'

export interface McpInvocation {
  command: string
  args: readonly string[]
}

export interface McpCommandResult {
  outcome:
    | 'completed'
    | 'unavailable'
    | 'timed-out'
    | 'cancelled'
    | 'output-limit'
    | 'failed'
  code?: number | undefined
  stdout: string
  diagnostic?: McpFailureDiagnostic | undefined
}

export interface McpFailureDiagnostic {
  exitCode: number
  authorizationUrlObserved: boolean
  category:
    | 'oauth-registration'
    | 'oauth-authorization'
    | 'configuration'
    | 'transport'
    | 'unknown'
  nativeCode?:
    | 'invalid_client'
    | 'unauthorized_client'
    | 'invalid_scope'
    | 'access_denied'
    | 'invalid_request'
    | 'unsupported_response_type'
    | 'invalid_grant'
    | 'server_error'
    | 'temporarily_unavailable'
    | 'ENOTFOUND'
    | 'ECONNREFUSED'
    | 'ECONNRESET'
    | 'ETIMEDOUT'
    | 'CERT_HAS_EXPIRED'
    | 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    | undefined
  httpStatus?: number | undefined
  reason?: string | undefined
}

export interface McpCommandConfig {
  cwd: string
  keepStdinOpen?: boolean | undefined
  terminal?: boolean | undefined
  timeoutMs: number
  signal?: AbortSignal | undefined
  authorizationHosts?: readonly string[] | undefined
  openAuthorization?: ((url: string) => void | Promise<void>) | undefined
  captureFailureDiagnostics?: boolean | undefined
}

export const MCP_OUTPUT_LIMIT = 64 * 1024

const MCP_OAUTH_NATIVE_CODES = [
  'invalid_client',
  'unauthorized_client',
  'invalid_scope',
  'access_denied',
  'invalid_request',
  'unsupported_response_type',
  'invalid_grant',
  'server_error',
  'temporarily_unavailable',
] as const

const MCP_TRANSPORT_NATIVE_CODES = [
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
] as const

const MCP_NATIVE_CODES = [
  ...MCP_OAUTH_NATIVE_CODES,
  ...MCP_TRANSPORT_NATIVE_CODES,
] as const

export function findMcpAuthorizationUrl(
  text: string,
  hosts: readonly string[],
): string | undefined {
  const candidates = text.match(/https:\/\/[^\x00-\x20\x7f<>"']+/gu) ?? []
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate)
      if (
        !hosts.includes(url.hostname) ||
        url.hash ||
        url.port ||
        url.username ||
        url.password
      ) {
        continue
      }
      // Match an authorization path segment, including OAuth2 endpoints.
      if (!/\/(?:authorize|oauth(?:2)?)(?:\/|$)/u.test(url.pathname)) {
        continue
      }
      const sensitive = [
        'access_token',
        'client_secret',
        'id_token',
        'password',
        'code',
        'refresh_token',
      ]
      if (sensitive.some(key => url.searchParams.has(key))) {
        continue
      }
      return url.href
    } catch {
      continue
    }
  }
  return undefined
}

export async function runMcpCommand(
  invocation: McpInvocation,
  config: McpCommandConfig,
): Promise<McpCommandResult> {
  const options = { __proto__: null, ...config } as McpCommandConfig
  if (options.signal?.aborted) {
    return { outcome: 'cancelled', stdout: '' }
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1) {
    return { outcome: 'failed', stdout: '' }
  }
  try {
    return await executeMcpCommand(invocation, options)
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined
    return { outcome: code === 'ENOENT' ? 'unavailable' : 'failed', stdout: '' }
  }
}

async function executeMcpCommand(
  invocation: McpInvocation,
  config: McpCommandConfig,
): Promise<McpCommandResult> {
  const native = terminalMcpInvocation(invocation, config)
  const task = spawn(native.command, native.args, {
    cwd: config.cwd,
    stdio: config.terminal ? ['ignore', 'pipe', 'pipe'] : 'pipe',
    throws: false,
    timeout: config.timeoutMs + 2000,
  })
  let cleanup: Promise<void> | undefined
  let stopped: McpCommandResult['outcome'] | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let size = 0
  const tails = { stdout: '', stderr: '' }
  const diagnosticOutput = { stdout: '', stderr: '' }
  let opened = false
  function signalOwnedProcess(signal: NodeJS.Signals): void {
    try {
      task.process.kill(signal)
    } catch {
      stopped = 'failed'
    }
  }
  function stop(outcome: McpCommandResult['outcome']): void {
    if (stopped) {
      return
    }
    stopped = outcome
    try {
      if (config.terminal && task.process.pid) {
        const entries = readProcessTable()
        const pids = collectWithDescendants(
          entries,
          new Set([task.process.pid]),
        )
        cleanup = killProcesses(
          entries.filter(entry => pids.has(entry.pid)).toReversed(),
        ).then(
          survivors => {
            if (survivors.length > 0) {
              stopped = 'failed'
            }
          },
          () => {
            stopped = 'failed'
          },
        )
      }
    } catch {
      stopped = 'failed'
    }
    signalOwnedProcess('SIGTERM')
    killTimer = setTimeout(() => signalOwnedProcess('SIGKILL'), 1000)
  }
  function capture(chunk: Buffer, stream: 'stdout' | 'stderr'): void {
    if (stopped) {
      return
    }
    size += chunk.length
    if (size > MCP_OUTPUT_LIMIT) {
      stop('output-limit')
      return
    }
    appendFailureDiagnosticOutput(config, diagnosticOutput, stream, chunk)
    if (opened || !config.openAuthorization) {
      return
    }
    const tail = (tails[stream] + chunk.toString()).slice(-8192)
    tails[stream] = tail
    const lastNewline = tail.lastIndexOf('\n')
    if (lastNewline === -1) {
      return
    }
    const lines = tail.slice(0, lastNewline)
    tails[stream] = tail.slice(lastNewline + 1)
    const url = findMcpAuthorizationUrl(lines, config.authorizationHosts ?? [])
    if (url) {
      opened = true
      void Promise.resolve()
        .then(() => config.openAuthorization!(url))
        .catch(() => stop('failed'))
    }
  }
  function cancel(): void {
    stop('cancelled')
  }
  function captureStdout(chunk: Buffer): void {
    capture(chunk, 'stdout')
  }
  function captureStderr(chunk: Buffer): void {
    capture(chunk, 'stderr')
  }
  task.process.stdout?.on('data', captureStdout)
  task.process.stderr?.on('data', captureStderr)
  if (!config.keepStdinOpen) {
    task.process.stdin?.end()
  }
  const timer = setTimeout(() => stop('timed-out'), config.timeoutMs)
  config.signal?.addEventListener('abort', cancel, { once: true })
  cancelIfAborted(config.signal, cancel)
  try {
    const result = await task.finally(async () => {
      await cleanup
    })
    const outcome = stopped ?? 'completed'
    const diagnostic = completedFailureDiagnostic(
      config,
      outcome,
      result.code,
      diagnosticOutput,
    )
    return {
      outcome,
      code: result.code,
      stdout: stopped || config.captureFailureDiagnostics ? '' : result.stdout,
      ...(diagnostic === undefined ? {} : { diagnostic }),
    }
  } finally {
    clearTimeout(timer)
    clearTimeout(killTimer)
    config.signal?.removeEventListener('abort', cancel)
    task.process.stdout?.removeListener('data', captureStdout)
    task.process.stderr?.removeListener('data', captureStderr)
  }
}

function appendFailureDiagnosticOutput(
  config: McpCommandConfig,
  output: { stdout: string; stderr: string },
  stream: 'stdout' | 'stderr',
  chunk: Buffer,
): void {
  if (config.captureFailureDiagnostics) {
    output[stream] += chunk.toString()
  }
}

function cancelIfAborted(
  signal: AbortSignal | undefined,
  cancel: () => void,
): void {
  if (signal?.aborted) {
    cancel()
  }
}

function completedFailureDiagnostic(
  config: McpCommandConfig,
  outcome: McpCommandResult['outcome'],
  code: number | undefined,
  output: { stdout: string; stderr: string },
): McpFailureDiagnostic | undefined {
  if (!config.captureFailureDiagnostics || outcome !== 'completed') {
    return undefined
  }
  if (code === undefined || code === 0) {
    return undefined
  }
  return projectMcpFailureDiagnostic(
    code,
    `${output.stdout}\n${output.stderr}`,
    config.authorizationHosts ?? [],
  )
}

function projectMcpFailureDiagnostic(
  exitCode: number,
  output: string,
  authorizationHosts: readonly string[],
): McpFailureDiagnostic {
  const nativeCode = findMcpNativeCode(output)
  const httpStatus = findMcpHttpStatus(output)
  // Match known dynamic-registration terms before interpreting an OAuth code.
  const registrationFailure =
    /(?:\bCIMD\b|\bDCR\b|client[- ]registration|dynamic[- ]registration)/iu.test(
      output,
    )
  // Match common native configuration and unsupported-argument failures.
  const configurationFailure =
    /(?:no such (?:MCP )?server|not configured|server (?:is )?not configured|unexpected argument|unknown (?:argument|flag|option)|unknown server|unrecognized (?:argument|flag|option)|unsupported option)/iu.test(
      output,
    )
  const category: McpFailureDiagnostic['category'] = registrationFailure
    ? 'oauth-registration'
    : nativeCode !== undefined &&
        (MCP_OAUTH_NATIVE_CODES as readonly string[]).includes(nativeCode)
      ? 'oauth-authorization'
      : configurationFailure
        ? 'configuration'
        : nativeCode !== undefined || httpStatus !== undefined
          ? 'transport'
          : 'unknown'
  const reason = mcpFailureReason(output, category)
  return {
    exitCode,
    authorizationUrlObserved: mcpAuthorizationUrlObserved(
      output,
      authorizationHosts,
    ),
    category,
    ...(reason === undefined ? {} : { reason }),
    ...(nativeCode === undefined ? {} : { nativeCode }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
  }
}

function mcpFailureReason(
  output: string,
  category: McpFailureDiagnostic['category'],
): string | undefined {
  if (category !== 'oauth-registration') {
    return undefined
  }
  // Match CIMD and DCR acronyms or client/dynamic registration phrases.
  const registrationErrorPattern =
    /(?:\bCIMD\b|\bDCR\b|client[- ]registration|dynamic[- ]registration)/iu
  const line = output
    .replaceAll(/\u001b\[[0-9;]*m/gu, '')
    .split(/\r?\n/u)
    .find(value => registrationErrorPattern.test(value))
  if (!line) {
    return undefined
  }
  return line
    .replaceAll(/https?:\/\/[^\s)]+/giu, '<url>')
    .replaceAll(/\bBearer\s+\S+/giu, 'Bearer <redacted>')
    .replaceAll(/\b[A-Za-z0-9_-]{40,}\b/gu, '<redacted>')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .slice(0, 240)
}

function findMcpNativeCode(text: string): McpFailureDiagnostic['nativeCode'] {
  for (const code of MCP_NATIVE_CODES) {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    if (
      new RegExp(`(^|[^A-Za-z0-9_])${escaped}(?=$|[^A-Za-z0-9_])`, 'u').test(
        text,
      )
    ) {
      return code
    }
  }
  return undefined
}

function findMcpHttpStatus(text: string): number | undefined {
  // Accept standard HTTP status labels and plain status fields.
  const match =
    /(?:(?:HTTP\s+)?status(?:\s+code)?\s*[:=]?\s*|HTTP(?:\/[0-9.]+)?\s+)([45][0-9]{2})\b/iu.exec(
      text,
    )
  return match ? Number(match[1]) : undefined
}

function mcpAuthorizationUrlObserved(
  text: string,
  hosts: readonly string[],
): boolean {
  const candidates = text.match(/https:\/\/[^\x00-\x20\x7f<>"']+/gu) ?? []
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate)
      if (
        hosts.includes(url.hostname) &&
        !url.port &&
        !url.username &&
        !url.password &&
        !url.hash &&
        // Limit the boolean projection to recognized OAuth authorization URLs.
        /\/(?:authorize|oauth(?:2)?)(?:\/|$)/u.test(url.pathname)
      ) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

function quoteMcpArgument(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function terminalMcpInvocation(
  invocation: McpInvocation,
  config: McpCommandConfig,
): McpInvocation {
  if (!config.terminal || isWin32()) {
    return invocation
  }
  const terminalInvocation = {
    command: 'script',
    args:
      process.platform === 'linux'
        ? [
            '-q',
            '-e',
            '-c',
            [invocation.command, ...invocation.args]
              .map(quoteMcpArgument)
              .join(' '),
            '/dev/null',
          ]
        : ['-q', '/dev/null', invocation.command, ...invocation.args],
  }
  if (!config.keepStdinOpen) {
    return terminalInvocation
  }
  const command = [terminalInvocation.command, ...terminalInvocation.args]
    .map(quoteMcpArgument)
    .join(' ')
  return {
    command: 'bash',
    args: [
      '-c',
      `exec 3< <(exec sleep 86400 2>/dev/null)
keeper=$!
${command} <&3
status=$?
exec 3<&-
kill "$keeper" 2>/dev/null || :
wait "$keeper" 2>/dev/null || :
exit "$status"`,
    ],
  }
}
