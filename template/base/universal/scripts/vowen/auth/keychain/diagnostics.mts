import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export type KeychainDiagnosticStatus =
  | 'authorization-denied'
  | 'no-recent-denial'
  | 'unavailable'
  | 'unsupported'

export interface KeychainDiagnostic {
  status: KeychainDiagnosticStatus
  lookbackMinutes: 5
  evidenceScope: 'system-logs'
  attribution: 'unknown'
  credentialValuesRead: false
}

export interface KeychainDiagnosticRuntime {
  platform: string
  run: (
    command: string,
    args: string[],
    options: {
      encoding: 'utf8'
      stdio: 'pipe'
      timeout: number
      maxBuffer: number
    },
  ) => {
    status: number | null
    stdout?: string | Buffer | undefined
    error?: Error | undefined
  }
}

const OUTPUT_LIMIT = 64 * 1024

function diagnostic(status: KeychainDiagnosticStatus): KeychainDiagnostic {
  return {
    status,
    lookbackMinutes: 5,
    evidenceScope: 'system-logs',
    attribution: 'unknown',
    credentialValuesRead: false,
  }
}

export function parseKeychainDiagnosticLog(
  output: string,
): KeychainDiagnosticStatus {
  if (Buffer.byteLength(output, 'utf8') > OUTPUT_LIMIT) {
    return 'unavailable'
  }
  let entries: unknown
  try {
    entries = JSON.parse(output) as unknown
  } catch {
    return 'unavailable'
  }
  if (!Array.isArray(entries)) {
    return 'unavailable'
  }
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return 'unavailable'
    }
    const processPath = entry['processImagePath']
    const processName =
      typeof processPath === 'string'
        ? normalizePath(processPath).split('/').at(-1)
        : ''
    const eventMessage = entry['eventMessage']
    if (
      (processName === 'security' || processName === 'securityd') &&
      typeof eventMessage === 'string' &&
      (eventMessage.includes('CSSMERR_DL_OPERATION_AUTH_DENIED') ||
        (eventMessage.includes('CSSMERR_CSP_OPERATION_AUTH_DENIED') &&
          /integrity/i.test(eventMessage)))
    ) {
      return 'authorization-denied'
    }
  }
  return 'no-recent-denial'
}

export function runKeychainDiagnostic(
  runtime: KeychainDiagnosticRuntime = {
    platform: process.platform,
    run: spawnSync,
  },
): KeychainDiagnostic {
  if (runtime.platform !== 'darwin') {
    return diagnostic('unsupported')
  }
  const predicate =
    '(process == "security" OR process == "securityd") AND (eventMessage CONTAINS "CSSMERR_DL_OPERATION_AUTH_DENIED" OR (eventMessage CONTAINS "CSSMERR_CSP_OPERATION_AUTH_DENIED" AND eventMessage CONTAINS[c] "integrity"))'
  try {
    const result = runtime.run(
      '/usr/bin/log',
      ['show', '--last', '5m', '--style', 'json', '--predicate', predicate],
      {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 5000,
        maxBuffer: OUTPUT_LIMIT,
      },
    )
    if (result.error !== undefined || result.status !== 0) {
      return diagnostic('unavailable')
    }
    const output = String(result.stdout ?? '')
    if (Buffer.byteLength(output, 'utf8') > OUTPUT_LIMIT) {
      return diagnostic('unavailable')
    }
    return diagnostic(parseKeychainDiagnosticLog(output))
  } catch {
    return diagnostic('unavailable')
  }
}
