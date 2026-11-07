#!/usr/bin/env node
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import process from 'node:process'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { processEnv } from '@fleet/lib-stable/primordials/process'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  filterTlsCertificates,
  inspectTlsEnvironment,
} from '../process/tls-policy.mts'
import { TLS_CA_FILE_KEYS, TLS_MAX_CA_BYTES } from '../paths/tls-trust.mts'
import { isTlsTrustDisabledCaDirectorySafe } from '../setup/tls-trust-disabled-ca-directory.mts'

async function inspectCertificateFile(file: string): Promise<void> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > TLS_MAX_CA_BYTES) {
      throw new Error('Expected a regular public PEM file smaller than 4 MiB.')
    }
    const buffer = Buffer.alloc(TLS_MAX_CA_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const result = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      )
      if (!result.bytesRead) {
        break
      }
      length += result.bytesRead
    }
    if (length > TLS_MAX_CA_BYTES) {
      throw new Error('The public PEM file exceeds 4 MiB.')
    }
    const filtered = filterTlsCertificates(
      buffer.subarray(0, length).toString('utf8'),
    )
    if (filtered.rejectedFingerprints.length) {
      throw new Error('The public PEM file still contains distrusted CA keys.')
    }
  } finally {
    await handle.close()
  }
}

export async function inspectActiveTlsTrust(): Promise<string[]> {
  const env = processEnv()
  const inspection = inspectTlsEnvironment(env, {
    controlledSslCertDir: env['SSL_CERT_DIR'],
    execArgv: process.execArgv,
    platform: process.platform,
  })
  const findings = [...inspection.errors]
  for (const key of ['SSL_CERT_FILE', 'CURL_CA_BUNDLE']) {
    if (!env[key]) {
      findings.push(`${key} must point to a filtered public CA bundle.`)
    }
  }
  for (const key of ['SSL_CERT_DIR', 'GIT_SSL_CAPATH']) {
    const directory = env[key]
    if (!directory) {
      continue
    }
    try {
      const info = await lstat(directory)
      const safe =
        info.isDirectory() &&
        !info.isSymbolicLink() &&
        ((await readdir(directory)).length === 0 ||
          (await isTlsTrustDisabledCaDirectorySafe(directory)))
      if (!safe) {
        findings.push(
          `${key} must name an empty directory or the managed disabled CA directory.`,
        )
      }
    } catch (error) {
      findings.push(`${key}: ${errorMessage(error)}`)
    }
  }
  const seen = new Set<string>()
  for (const key of TLS_CA_FILE_KEYS) {
    const file = env[key]
    if (!file || seen.has(file)) {
      continue
    }
    seen.add(file)
    try {
      await inspectCertificateFile(file)
    } catch (error) {
      findings.push(`${key}: ${errorMessage(error)}`)
    }
  }
  return findings
}

export async function main() {
  const findings = await inspectActiveTlsTrust()
  return {
    __proto__: null,
    data: { findings },
    exitCode: findings.length ? 1 : 0,
    ...(findings.length
      ? {
          error: [
            'Error: TLS trust policy is incomplete in the active process.',
            ...findings,
            'Fix: run pnpm run setup:tls and start a new shell; set --use-openssl-ca on CI Node steps.',
          ].join(' '),
        }
      : {}),
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check active TLS CA exclusions and verification settings without network access',
  help: 'Usage: node scripts/vowen/check/tls-trust-is-enforced.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
