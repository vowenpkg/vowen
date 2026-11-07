/**
 * @file Build independently filtered bundles for each configured CA source.
 */

import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import {
  captureTlsPlatformEnvironment,
  readTlsPlatformRoots,
} from '../process/tls-platform-roots.mts'
import type { TlsPlatformEnvironment } from '../process/tls-platform-roots.mts'
import { filterTlsCertificates } from '../process/tls-policy.mts'
import {
  getDefaultSfwCaCertificatePath,
  getTlsTrustBundlePath,
  TLS_CA_SOURCE_KEYS,
  TLS_MAX_CA_BYTES,
} from '../paths/tls-trust.mts'

export const CA_SOURCE_KEYS = TLS_CA_SOURCE_KEYS

export type TlsTrustSource = {
  kind: 'file' | 'node-ca'
  name: string
  path?: string | undefined
  environment?: TlsPlatformEnvironment | undefined
  sha256: string
}

export type TlsTrustState = {
  version: number
  bundlePaths: Record<string, string>
  emptyDirectoryPath: string
  sources: TlsTrustSource[]
}

export function readTlsTrustFile(file: string): Promise<string>
export function readTlsTrustFile(
  file: string,
  options: { optional?: boolean | undefined },
): Promise<string | undefined>
export async function readTlsTrustFile(
  file: string,
  options: { optional?: boolean | undefined } = {},
): Promise<string | undefined> {
  const config = { __proto__: null, optional: false, ...options }
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    if (
      config.optional &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined
    }
    throw new Error(`TLS trust source is unreadable: ${file}`)
  }
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error(`TLS trust source is not a regular file: ${file}`)
    }
    const buffer = Buffer.alloc(TLS_MAX_CA_BYTES + 1)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const result = await handle.read(
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        bytesRead,
      )
      if (!result.bytesRead) {
        break
      }
      bytesRead += result.bytesRead
    }
    if (bytesRead > TLS_MAX_CA_BYTES) {
      throw new Error(`TLS trust source exceeds 4 MiB: ${file}`)
    }
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function digest(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function savedInput(
  name: string,
  state: TlsTrustState | undefined,
): string | undefined {
  return state?.sources.find(
    source => source.kind === 'file' && source.name === name,
  )?.path
}

function inputPath(
  name: string,
  env: NodeJS.ProcessEnv,
  state: TlsTrustState | undefined,
  trustDirectory: string,
): string | undefined {
  const current = env[name]
  if (current === state?.bundlePaths[name]) {
    return savedInput(name, state)
  }
  if (current) {
    if (
      path
        .resolve(current)
        .startsWith(`${path.resolve(trustDirectory)}${path.sep}`)
    ) {
      throw new Error(
        `Managed TLS output has no valid source metadata: ${current}`,
      )
    }
    return current
  }
  return undefined
}

async function loadSource(
  name: string,
  file: string,
  options: { optional?: boolean | undefined } = {},
): Promise<{
  pem: string
  source?: TlsTrustSource | undefined
  rejected: string[]
}> {
  const config = { __proto__: null, optional: false, ...options }
  let body: string | undefined
  try {
    body = await readTlsTrustFile(file, config)
    if (body === undefined) {
      return {
        pem: '',
        source: { kind: 'file', name, path: file, sha256: 'missing' },
        rejected: [],
      }
    }
  } catch (error) {
    if (
      config.optional &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return {
        pem: '',
        source: { kind: 'file', name, path: file, sha256: 'missing' },
        rejected: [],
      }
    }
    throw error
  }
  const filtered = filterTlsCertificates(body)
  return {
    pem: filtered.pem,
    source: { kind: 'file', name, path: file, sha256: digest(body) },
    rejected: filtered.rejectedFingerprints,
  }
}

async function loadPlatformRoots(environment: TlsPlatformEnvironment): Promise<{
  pem: string
  sources: TlsTrustSource[]
  rejected: string[]
}> {
  const pem: string[] = []
  const sources: TlsTrustSource[] = []
  const rejected: string[] = []
  const rootKinds = ['bundled', 'system'] as const
  for (let index = 0; index < rootKinds.length; index += 1) {
    const name = rootKinds[index]!
    const body = await readTlsPlatformRoots(name, {
      environment: name === 'system' ? environment : undefined,
    })
    const filtered = filterTlsCertificates(body, {
      requireNonEmpty: false,
      skipNonCa: true,
    })
    if (filtered.pem) {
      pem.push(filtered.pem)
      rejected.push(...filtered.rejectedFingerprints)
    }
    sources.push({
      kind: 'node-ca',
      name,
      ...(name === 'system' ? { environment } : {}),
      sha256: digest(filtered.pem),
    })
  }
  return { pem: pem.join('\n'), sources, rejected }
}

export async function buildTlsBundles(config: {
  env: NodeJS.ProcessEnv
  homeDir: string
  state: TlsTrustState | undefined
  trustDirectory: string
}): Promise<{
  bundlePaths: Record<string, string>
  bundles: Record<string, string>
  sources: TlsTrustSource[]
  rejected: string[]
}> {
  const { env, homeDir, state, trustDirectory } = config
  const platformEnvironment =
    state?.sources.find(
      source => source.kind === 'node-ca' && source.name === 'system',
    )?.environment ?? captureTlsPlatformEnvironment(env)
  const sfwFile =
    env['SFW_CA_CERT_PATH'] ?? getDefaultSfwCaCertificatePath(homeDir)
  const sfw = await loadSource('SFW_CA_CERT_PATH', sfwFile, {
    optional: !env['SFW_CA_CERT_PATH'],
  })
  const sources = sfw.source ? [sfw.source] : []
  const rejected = [...sfw.rejected]
  const bundlePaths: Record<string, string> = {
    SSL_CERT_FILE: getTlsTrustBundlePath(trustDirectory, 'SSL_CERT_FILE'),
  }
  const bundles: Record<string, string> = Object.create(null)
  const append = (name: string, pem: string): void => {
    const filtered = filterTlsCertificates(
      [pem, sfw.pem].filter(Boolean).join('\n'),
    )
    bundles[name] = filtered.pem
    rejected.push(...filtered.rejectedFingerprints)
  }

  const sslFile = inputPath('SSL_CERT_FILE', env, state, trustDirectory)
  if (sslFile) {
    const source = await loadSource('SSL_CERT_FILE', sslFile, {
      optional: false,
    })
    sources.push(source.source!)
    rejected.push(...source.rejected)
    append('SSL_CERT_FILE', source.pem)
  } else {
    const platform = await loadPlatformRoots(platformEnvironment)
    sources.push(...platform.sources)
    rejected.push(...platform.rejected)
    append('SSL_CERT_FILE', platform.pem)
  }

  const extraCaKeys = CA_SOURCE_KEYS.slice(1)
  for (let index = 0; index < extraCaKeys.length; index += 1) {
    const name = extraCaKeys[index]!
    const file = inputPath(name, env, state, trustDirectory)
    if (file) {
      const source = await loadSource(name, file, { optional: false })
      sources.push(source.source!)
      rejected.push(...source.rejected)
      bundlePaths[name] = getTlsTrustBundlePath(trustDirectory, name)
      append(name, source.pem)
    } else {
      bundlePaths[name] = getTlsTrustBundlePath(trustDirectory, name)
      append(name, bundles['SSL_CERT_FILE']!)
    }
  }
  return { bundlePaths, bundles, sources, rejected: [...new Set(rejected)] }
}
