/**
 * @file Dependency-free reads of platform CAs under their original environment.
 */

import { execFile } from 'node:child_process'
import process from 'node:process'
import { getCACertificates } from 'node:tls'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SYSTEM_CA_KEYS = ['SSL_CERT_FILE', 'SSL_CERT_DIR'] as const
export type TlsPlatformEnvironment = Record<
  (typeof SYSTEM_CA_KEYS)[number],
  string | null
>

export function captureTlsPlatformEnvironment(
  env: NodeJS.ProcessEnv,
): TlsPlatformEnvironment {
  return {
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- JSON null records an absent environment variable.
    SSL_CERT_FILE: env['SSL_CERT_FILE'] ?? null,
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- JSON null records an absent environment variable.
    SSL_CERT_DIR: env['SSL_CERT_DIR'] ?? null,
  }
}

export async function readTlsPlatformRoots(
  kind: 'bundled' | 'system',
  options: { environment?: TlsPlatformEnvironment | undefined } = {},
): Promise<string> {
  const { environment } = options
  if (kind === 'bundled' || !environment) {
    return getCACertificates(kind).join('\n')
  }
  const env = { ...process.env }
  for (const key of SYSTEM_CA_KEYS) {
    const value = environment[key]
    if (value === null) {
      delete env[key]
    } else if (typeof value === 'string') {
      env[key] = value
    } else {
      throw new Error(
        'Original platform CA environment is invalid; rerun TLS trust setup.',
      )
    }
  }
  const result = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      "import { getCACertificates } from 'node:tls'; process.stdout.write(getCACertificates('system').join('\\n'));",
    ],
    { env, encoding: 'utf8', timeout: 10_000, maxBuffer: 4_194_304 },
  )
  return result.stdout
}
