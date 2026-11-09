import crypto from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { getCACertificates } from 'node:tls'
import { isObject } from '../objects/is-object.mts'
import {
  getSfwCaCertPath,
  SFW_CA_COMMON_NAME,
} from '../../../.claude/hooks/vowen/_shared/sfw-ca.mts'
import { strictDelete } from '../fs/strict.mts'
import { isSfwTlsWrapperEnvironment } from '../setup/tls-trust-wrapper.mts'
import { filterTlsCertificates, inspectTlsEnvironment } from './tls-policy.mts'
import {
  getTlsTrustBundlePath,
  TLS_CA_ENV_KEYS,
  TLS_MAX_CA_BYTES,
} from '../paths/tls-trust.mts'
import { isTlsTrustDisabledCaDirectorySafe } from '../setup/tls-trust-disabled-ca-directory.mts'

const CA_KEYS = TLS_CA_ENV_KEYS
const OPTIONAL_SFW_CA_KEY = 'persistent SFW CA'

async function readCaFile(
  file: string,
  options: { optional?: boolean | undefined } = {},
): Promise<string | undefined> {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    if (options.optional && isObject(error) && error['code'] === 'ENOENT') {
      return undefined
    }
    throw new Error(
      'TLS trust input is unreadable; check the configured CA file permissions.',
    )
  }
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error('TLS trust input must be a regular public PEM file.')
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
      throw new Error('TLS trust input exceeds the 4 MiB limit.')
    }
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

async function readFilteredFile(
  file: string,
  sources: string[],
  name: string,
  options: { optional?: boolean | undefined } = {},
): Promise<{ pem: string; certificates: string[] }> {
  sources.push(`${name}=reading`)
  const body = await readCaFile(file, options)
  if (body === undefined) {
    sources[sources.length - 1] = `${name}=missing`
    return { pem: '', certificates: [] }
  }
  const filtered = filterTlsCertificates(body)
  sources[sources.length - 1] =
    `${name}=loaded, blocked=${filtered.rejectedFingerprints.length}`
  return filtered
}

async function writeBundle(
  file: string,
  certificates: Iterable<string>,
): Promise<string> {
  const body = [...certificates]
    .map(value => value.trim())
    .filter(Boolean)
    .join('\n')
  const filtered = filterTlsCertificates(body)
  await writeFile(file, filtered.pem, { mode: 0o600, flag: 'wx' })
  return file
}

function appendCertificates(target: Set<string>, body: string): void {
  if (!body.trim()) {
    return
  }
  const filtered = filterTlsCertificates(body, {
    requireNonEmpty: false,
    skipNonCa: true,
  })
  for (const certificate of filtered.certificates) {
    target.add(certificate)
  }
}

function certificateSubject(certificate: string): string {
  return new crypto.X509Certificate(certificate).subject
}

function isSfwCertificate(certificate: string): boolean {
  return certificateSubject(certificate)
    .split(/\r?\n/)
    .includes(`CN=${SFW_CA_COMMON_NAME}`)
}

export async function validateEmptyCertificateDirectory(
  directory: string | undefined,
  variable: string,
  replacement: string,
): Promise<string | undefined> {
  if (!directory) {
    return undefined
  }
  let entries: string[]
  try {
    entries = await readdir(directory)
  } catch {
    throw new Error(
      `${variable} is unreadable or is not one directory; move public CA PEM certificates to ${replacement}.`,
    )
  }
  if (
    entries.length > 0 &&
    !(
      entries.length === 1 &&
      entries[0] === 'README.md' &&
      (await isTlsTrustDisabledCaDirectorySafe(directory))
    )
  ) {
    throw new Error(
      `${variable} contains extra trust roots; move public CA PEM certificates to ${replacement}.`,
    )
  }
  return directory
}

function applyCargoTrust(
  childEnv: NodeJS.ProcessEnv,
  defaultBundle: string,
  options?:
    | {
        hasSfwCa?: boolean | undefined
        hasSfwBin?: boolean | undefined
        cargo?: boolean | undefined
      }
    | undefined,
): void {
  const config = { __proto__: null, ...options }
  if (!config.cargo) {
    return
  }
  childEnv['CARGO_HTTP_CAINFO'] ??= defaultBundle
  if (process.platform === 'win32' && config.hasSfwBin && config.hasSfwCa) {
    childEnv['CARGO_HTTP_CHECK_REVOKE'] ??= 'false'
  }
}

async function readBaseCertificates(
  env: NodeJS.ProcessEnv,
  sources: string[],
): Promise<Set<string>> {
  const certificates = new Set<string>()
  const explicitReplacement = env['SSL_CERT_FILE']
  if (explicitReplacement) {
    const replacement = await readFilteredFile(
      explicitReplacement,
      sources,
      'SSL_CERT_FILE',
    )
    for (const certificate of replacement.certificates) {
      certificates.add(certificate)
    }
    return certificates
  }

  const bundled = getCACertificates('bundled')
  const system = getCACertificates('system')
  appendCertificates(certificates, bundled.join('\n'))
  appendCertificates(certificates, system.join('\n'))
  sources.push(
    `default roots=bundled:${bundled.length},system:${system.length}`,
  )
  return certificates
}

async function readAdditionalCertificates(
  env: NodeJS.ProcessEnv,
  sources: string[],
): Promise<{
  extraCertificates: Set<string>
  sfwCertificates: Set<string>
  hasSfwCa: boolean
}> {
  const extraCertificates = new Set<string>()
  const explicitNodeExtra = env['NODE_EXTRA_CA_CERTS']
  if (explicitNodeExtra) {
    const extra = await readFilteredFile(
      explicitNodeExtra,
      sources,
      'NODE_EXTRA_CA_CERTS',
    )
    for (const certificate of extra.certificates) {
      extraCertificates.add(certificate)
    }
  }

  const explicitSfwCa = env['SFW_CA_CERT_PATH']
  const sfwCa = explicitSfwCa
    ? await readFilteredFile(explicitSfwCa, sources, 'SFW_CA_CERT_PATH')
    : await readFilteredFile(getSfwCaCertPath(), sources, OPTIONAL_SFW_CA_KEY, {
        optional: true,
      })
  for (const certificate of sfwCa.certificates) {
    extraCertificates.add(certificate)
  }

  const sfwCertificates = new Set(sfwCa.certificates)
  let hasSfwCa = false
  for (const certificate of extraCertificates) {
    if (isSfwCertificate(certificate)) {
      sfwCertificates.add(certificate)
      hasSfwCa = true
    }
  }
  return { extraCertificates, sfwCertificates, hasSfwCa }
}

async function createToolTrustBundles(
  childEnv: NodeJS.ProcessEnv,
  env: NodeJS.ProcessEnv,
  baseCertificates: Set<string>,
  sfwCertificates: Set<string>,
  directory: string,
  sources: string[],
): Promise<string> {
  const nonNodeDefaultCertificates = new Set([
    ...baseCertificates,
    ...sfwCertificates,
  ])
  const defaultBundle = await writeBundle(
    path.join(directory, 'default-tool-ca-bundle.pem'),
    nonNodeDefaultCertificates,
  )

  const nonNodeKeys = CA_KEYS.filter(
    key =>
      key !== 'NODE_EXTRA_CA_CERTS' &&
      key !== 'SFW_CA_CERT_PATH' &&
      key !== 'SSL_CERT_FILE',
  )
  for (let index = 0, { length } = nonNodeKeys; index < length; index += 1) {
    const key = nonNodeKeys[index]!
    const file = env[key]
    if (!file) {
      continue
    }
    const filtered = await readFilteredFile(file, sources, key)
    const certificates = new Set(filtered.certificates)
    for (const certificate of sfwCertificates) {
      certificates.add(certificate)
    }
    childEnv[key] = await writeBundle(
      getTlsTrustBundlePath(directory, key),
      certificates,
    )
  }

  const defaultKeys = [
    'CURL_CA_BUNDLE',
    'GIT_PROXY_SSL_CAINFO',
    'GIT_SSL_CAINFO',
    'REQUESTS_CA_BUNDLE',
  ]
  for (let index = 0, { length } = defaultKeys; index < length; index += 1) {
    const key = defaultKeys[index]!
    childEnv[key] ??= defaultBundle
  }
  return defaultBundle
}

async function createChildEnvironment(
  env: NodeJS.ProcessEnv,
  sources: string[],
  options?: { cargo?: boolean | undefined } | undefined,
): Promise<{
  childEnv: NodeJS.ProcessEnv
  directory: string
  bundle: string
  hasSfwCa: boolean
}> {
  const config = { __proto__: null, ...options }
  const childEnv = { ...env }
  const controlledSslCertDir = await validateEmptyCertificateDirectory(
    env['SSL_CERT_DIR'],
    'SSL_CERT_DIR',
    'SSL_CERT_FILE or NODE_EXTRA_CA_CERTS',
  )
  await validateEmptyCertificateDirectory(
    env['GIT_SSL_CAPATH'],
    'GIT_SSL_CAPATH',
    'GIT_SSL_CAINFO',
  )
  const tlsInspection = inspectTlsEnvironment(env, {
    platform: process.platform,
    execArgv: process.execArgv,
    controlledSslCertDir,
  })
  if (tlsInspection.conflicts.length) {
    throw new Error(
      `TLS environment conflicts with the filtered CA policy: ${tlsInspection.conflicts.join(', ')}.`,
    )
  }

  const directory = await mkdtemp(path.join(os.tmpdir(), 'keel-ca-trust-'))
  try {
    await chmod(directory, 0o700)
    const emptyCertDir = path.join(directory, 'empty-cert-dir')
    await mkdir(emptyCertDir, { mode: 0o700 })

    const baseCertificates = await readBaseCertificates(env, sources)
    const { extraCertificates, sfwCertificates, hasSfwCa } =
      await readAdditionalCertificates(env, sources)
    const sfwBundle = sfwCertificates.size
      ? await writeBundle(path.join(directory, 'sfw-ca.pem'), sfwCertificates)
      : undefined
    if (sfwBundle) {
      childEnv['SFW_CA_CERT_PATH'] = sfwBundle
    }
    const nonNodeDefaultBundle = await createToolTrustBundles(
      childEnv,
      env,
      baseCertificates,
      sfwCertificates,
      directory,
      sources,
    )
    childEnv['GIT_SSL_CAPATH'] = emptyCertDir

    const bundle = await writeBundle(
      path.join(directory, 'public-ca-bundle.pem'),
      new Set([...baseCertificates, ...sfwCertificates]),
    )
    childEnv['SSL_CERT_FILE'] = bundle
    childEnv['SSL_CERT_DIR'] = emptyCertDir
    childEnv['NODE_OPTIONS'] = [env['NODE_OPTIONS'], '--use-openssl-ca']
      .filter(Boolean)
      .join(' ')

    if (extraCertificates.size) {
      childEnv['NODE_EXTRA_CA_CERTS'] = await writeBundle(
        path.join(directory, 'node-extra-ca-bundle.pem'),
        extraCertificates,
      )
    } else {
      delete childEnv['NODE_EXTRA_CA_CERTS']
      if (!sfwBundle) {
        delete childEnv['SFW_CA_CERT_PATH']
      }
    }

    applyCargoTrust(childEnv, nonNodeDefaultBundle, {
      cargo: config.cargo ?? false,
      hasSfwCa,
      hasSfwBin: Boolean(env['SFW_BIN']),
    })
    return { childEnv, directory, bundle, hasSfwCa }
  } catch (error) {
    await strictDelete(directory, { base: path.dirname(directory) })
    throw error
  }
}

export async function withSfwChildEnv<T>(
  callback: (env: NodeJS.ProcessEnv) => Promise<T>,
  options: {
    cargo?: boolean | undefined
    env?: NodeJS.ProcessEnv | undefined
    onFailure?: ((summary: string) => void) | undefined
  } = {},
): Promise<T> {
  const env = options.env ?? process.env
  const sources: string[] = []
  let directory: string | undefined
  try {
    if (isSfwTlsWrapperEnvironment(env)) {
      return await callback(env)
    }
    const created = await createChildEnvironment(env, sources, options)
    directory = created.directory
    return await callback(created.childEnv)
  } catch (error) {
    try {
      options.onFailure?.(
        `GitHub TLS trust: ${sources.join(', ') || 'no configured sources'}.`,
      )
    } catch {}
    throw error
  } finally {
    if (directory) {
      await strictDelete(directory, { base: path.dirname(directory) })
    }
  }
}
