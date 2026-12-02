/**
 * @file Safe connection evidence from native MCP client output.
 */

import type { McpCommandResult, McpFailureDiagnostic } from './process.mts'
import type { McpProviderName } from '../providers.mts'

export type McpConnectionState =
  | 'connected'
  | 'authenticated'
  | 'credential-present'
  | 'configured'
  | 'not-configured'
  | 'authentication-required'
  | 'api-key-required'
  | 'approval-required'
  | 'registration-unavailable'
  | 'client-unavailable'
  | 'timed-out'
  | 'cancelled'
  | 'failed'

export interface McpConnectionStatus {
  provider: McpProviderName
  client: string
  server: string
  state: McpConnectionState
  next: string
  diagnostic?: McpFailureDiagnostic | undefined
}

export function mcpProcessState(
  result: McpCommandResult,
): McpConnectionState | undefined {
  if (result.outcome === 'completed') {
    return undefined
  }
  if (result.outcome === 'unavailable') {
    return 'client-unavailable'
  }
  return result.outcome === 'output-limit' ? 'failed' : result.outcome
}

export function codexMcpState(text: string, name: string): McpConnectionState {
  try {
    const rows: unknown = JSON.parse(text)
    if (!Array.isArray(rows)) {
      return 'failed'
    }
    const row: unknown = rows.find(
      value =>
        typeof value === 'object' && value !== null && value.name === name,
    )
    if (typeof row !== 'object' || row === null) {
      return 'not-configured'
    }
    if ('enabled' in row && row.enabled === false) {
      return 'not-configured'
    }
    const auth = 'auth_status' in row ? row.auth_status : undefined
    if (auth === 'o_auth') {
      return 'credential-present'
    }
    return auth === 'not_logged_in' ? 'authentication-required' : 'configured'
  } catch {
    return 'failed'
  }
}

function nativeMcpStatus(text: string, name: string): string | undefined {
  const standalone = text.trim()
  if (/^Status:[^\r\n]*$/u.test(standalone)) {
    return standalone
  }
  const lines = text.split(/\r?\n/u)
  let selectedRecord = false
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (/^\S/u.test(line)) {
      selectedRecord = line.trimEnd() === `${name}:`
    }
    if (selectedRecord) {
      if (/^\s+Status:/u.test(line)) {
        return line
      }
      continue
    }
    const [server, ...detail] = line
      .trim()
      .replace(/^[!✓✔⚠✗⏸○]\s*/u, '')
      .split(/\s+/u)
    if (server === name || server === `${name}:`) {
      return detail.join(' ') || undefined
    }
  }
  return undefined
}

export function nativeMcpState(text: string, name: string): McpConnectionState {
  const status = nativeMcpStatus(text, name)
  if (!status) {
    return 'not-configured'
  }
  const detail = status
    .replace(/^\s*Status:\s*/u, '')
    .replace(/^[:!✓✔⚠✗⏸\s]+/u, '')
    .toLowerCase()
  if (/^connected\b/u.test(detail)) {
    return 'connected'
  }
  if (detail.startsWith('needs authentication')) {
    return 'authentication-required'
  }
  if (detail.startsWith('pending approval')) {
    return 'approval-required'
  }
  if (detail.startsWith('failed') || detail.startsWith('connection error')) {
    return 'failed'
  }
  if (detail.startsWith('disabled')) {
    return 'not-configured'
  }
  return 'configured'
}
