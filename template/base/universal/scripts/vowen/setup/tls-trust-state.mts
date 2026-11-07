import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { CA_SOURCE_KEYS } from './tls-trust-bundles.mts'
import type { TlsTrustState } from './tls-trust-bundles.mts'
import {
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustLegacyEmptyDirectoryPath,
} from '../paths/tls-trust.mts'
import { hasPrivateTlsPermissions } from './tls-trust-permissions.mts'

export const TLS_TRUST_STATE_VERSION = 2

export function inheritedTlsExecArgv(env: NodeJS.ProcessEnv): string[] {
  try {
    const value = JSON.parse(env['KEEL_TLS_PARENT_EXEC_ARGV'] ?? '[]')
    return Array.isArray(value) &&
      value.every(argument => typeof argument === 'string')
      ? value
      : []
  } catch {
    return []
  }
}

export type TlsTrustFinding = {
  fix: string
  fixable: boolean
  saw: string
  what: string
  wanted: string
  where: string
}

export async function readTlsTrustState(
  statePath: string,
  trustDirectory: string,
): Promise<TlsTrustState | undefined> {
  try {
    const info = await lstat(statePath)
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      !hasPrivateTlsPermissions(info.mode)
    ) {
      return undefined
    }
    const value = JSON.parse(
      await readFile(statePath, 'utf8'),
    ) as Partial<TlsTrustState>
    if (
      value.version !== TLS_TRUST_STATE_VERSION ||
      !value.bundlePaths ||
      typeof value.bundlePaths !== 'object' ||
      (value.emptyDirectoryPath !==
        getTlsTrustDisabledCaDirectoryPath(trustDirectory) &&
        value.emptyDirectoryPath !==
          getTlsTrustLegacyEmptyDirectoryPath(trustDirectory)) ||
      !Array.isArray(value.sources) ||
      !CA_SOURCE_KEYS.every(
        name => typeof value.bundlePaths?.[name] === 'string',
      )
    ) {
      return undefined
    }
    for (const [name, bundlePath] of Object.entries(value.bundlePaths)) {
      if (
        !(CA_SOURCE_KEYS as readonly string[]).includes(name) ||
        typeof bundlePath !== 'string' ||
        path.dirname(path.resolve(bundlePath)) !== path.resolve(trustDirectory)
      ) {
        return undefined
      }
    }
    return value as TlsTrustState
  } catch {
    return undefined
  }
}

export function appendTlsNodeOption(
  value: string | undefined,
  option: string,
): string {
  const current = value?.trim() ?? ''
  const options = current.split(/\s+/).filter(Boolean)
  return options.includes(option) ? current : [...options, option].join(' ')
}

export function tlsTrustFinding(
  what: string,
  where: string,
  remedy: 'repair' | 'review',
): TlsTrustFinding {
  return {
    fix:
      remedy === 'repair'
        ? 'Run `pnpm run setup:tls`, then restart the shell and affected applications.'
        : 'Review the reported environment conflict and configure a supported shell before retrying.',
    fixable: remedy === 'repair',
    saw: what,
    what: 'TLS trust policy is incomplete.',
    wanted:
      'A current filtered CA bundle, safe Node TLS options, and a managed shell startup block.',
    where,
  }
}
