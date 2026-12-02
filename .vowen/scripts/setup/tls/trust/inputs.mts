/**
 * @file Preserve the initial TLS input environment across proxy-wrapped pnpm and
 *   Cargo.
 */

import process from 'node:process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TLS_CA_INPUT_KEYS } from '../../../paths/tls-trust.mts'

const SNAPSHOT_VERSION_KEY = 'VOWEN_TLS_TRUST_INPUTS_VERSION'
const SNAPSHOT_PREFIX = 'VOWEN_TLS_TRUST_INPUT_'
const SNAPSHOT_VERSION = '1'
const ABSENT_VALUE = '~'

export function hasTlsTrustInputSnapshot(env: NodeJS.ProcessEnv): boolean {
  return env[SNAPSHOT_VERSION_KEY] === SNAPSHOT_VERSION
}

export function selectPersistentTlsInputs(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const selected = { ...env }
  const version = env[SNAPSHOT_VERSION_KEY]
  if (version === undefined) {
    return selected
  }
  if (version !== SNAPSHOT_VERSION) {
    throw new Error('TLS input snapshot version is unsupported; rerun setup.')
  }
  for (const key of TLS_CA_INPUT_KEYS) {
    const encoded = env[`${SNAPSHOT_PREFIX}${key}`]
    if (encoded === undefined) {
      throw new Error(`TLS input snapshot is missing ${key}; rerun setup.`)
    }
    if (encoded === ABSENT_VALUE) {
      delete selected[key]
      continue
    }
    const value = Buffer.from(encoded, 'base64')
    if (value.toString('base64') !== encoded) {
      throw new Error(`TLS input snapshot for ${key} is invalid; rerun setup.`)
    }
    selected[key] = value.toString('utf8')
  }
  return selected
}

function captureLines(env: NodeJS.ProcessEnv): string[] {
  const lines = [`${SNAPSHOT_VERSION_KEY}=${SNAPSHOT_VERSION}`]
  for (const key of TLS_CA_INPUT_KEYS) {
    const value = env[key]
    lines.push(
      `${SNAPSHOT_PREFIX}${key}=${value === undefined ? ABSENT_VALUE : Buffer.from(value, 'utf8').toString('base64')}`,
    )
  }
  return lines
}

function runCaptureCli(): void {
  if (process.argv.length !== 3 || process.argv[2] !== '--capture') {
    process.stderr.write('Usage: tls-trust-inputs.mts --capture\n')
    process.exitCode = 2
  } else {
    process.stdout.write(`${captureLines(process.env).join('\n')}\n`)
  }
}

if (process.argv[1] && isCaptureEntrypoint(process.argv[1])) {
  runCaptureCli()
}

function isCaptureEntrypoint(entryPath: string): boolean {
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryPath)
    )
  } catch {
    return false
  }
}
