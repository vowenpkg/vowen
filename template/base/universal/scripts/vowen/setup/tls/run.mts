#!/usr/bin/env node
/**
 * @file Dependency-free TLS trust setup before package installation.
 */

import crypto from 'node:crypto'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { inspectTlsEnvironment } from '../../process/tls-policy.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { buildTlsBundles } from '../tls-trust-bundles.mts'
import type { TlsTrustState } from '../tls-trust-bundles.mts'
import { getTlsTrustPaths } from '../tls-trust-paths.mts'
import { ensureTlsTrustDisabledCaDirectory } from '../tls-trust-disabled-ca-directory.mts'
import { installShellBlock, managedShellBlock } from '../tls-trust-shell.mts'
import {
  hasTlsTrustInputSnapshot,
  selectPersistentTlsInputs,
} from '../tls-trust-inputs.mts'
import { isSfwTlsWrapperEnvironment } from '../tls-trust-wrapper.mts'
import {
  applyRuntimeTlsTrust,
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../tls-trust-runtime.mts'

import {
  appendTlsNodeOption,
  inheritedTlsExecArgv,
  readTlsTrustState,
  TLS_TRUST_STATE_VERSION,
} from '../tls-trust-state.mts'
import { isTlsTrustBootstrapReady } from '../tls-trust-bootstrap.mts'
export { isTlsTrustBootstrapReady } from '../tls-trust-bootstrap.mts'
export { inspectTlsTrust } from '../tls-trust-inspect.mts'
export type { TlsTrustFinding } from '../tls-trust-state.mts'

async function writePrivateAtomic(
  file: string,
  contents: string,
): Promise<void> {
  const directory = path.dirname(file)
  const temporary = path.join(
    directory,
    `.tls-trust-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  )
  await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' })
  try {
    await chmod(temporary, 0o600)
    await rename(temporary, file)
  } catch (error) {
    // oxlint-disable-next-line keel/prefer-safe-delete -- dep-0 bootstrap
    await rm(temporary, { force: true })
    throw error
  }
}

function unmanagedDirectoryConflicts(
  env: NodeJS.ProcessEnv,
  state: TlsTrustState | undefined,
  paths: ReturnType<typeof getTlsTrustPaths>,
): string[] {
  const conflicts: string[] = []
  const inputs = [
    ['SSL_CERT_DIR', 'SSL_CERT_DIR'],
    ['GIT_SSL_CAPATH', 'GIT_SSL_CAPATH'],
  ] as const
  const acceptedPaths = new Set([
    paths.emptyDirectoryPath,
    state?.emptyDirectoryPath,
  ])
  for (let index = 0; index < inputs.length; index += 1) {
    const { 0: key, 1: name } = inputs[index]!
    if (env[key] && !acceptedPaths.has(env[key])) {
      conflicts.push(
        `${name} names an unmanaged CA directory; it was preserved.`,
      )
    }
  }
  return conflicts
}

async function prepareTlsDirectories(
  paths: ReturnType<typeof getTlsTrustPaths>,
): Promise<void> {
  await mkdir(paths.trustDirectory, { recursive: true, mode: 0o700 })
  await chmod(paths.trustDirectory, 0o700)
  await ensureTlsTrustDisabledCaDirectory(paths.emptyDirectoryPath)
}

async function persistTlsBundles(
  paths: ReturnType<typeof getTlsTrustPaths>,
  state: TlsTrustState | undefined,
  built: Awaited<ReturnType<typeof buildTlsBundles>>,
): Promise<void> {
  const bundleEntries = Object.entries(built.bundlePaths)
  for (let index = 0; index < bundleEntries.length; index += 1) {
    const { 0: name, 1: bundlePath } = bundleEntries[index]!
    await writePrivateAtomic(bundlePath, built.bundles[name]!)
  }
  if (!state) {
    return
  }
  const retained = new Set(Object.values(built.bundlePaths))
  const oldPaths = Object.values(state.bundlePaths)
  for (let index = 0; index < oldPaths.length; index += 1) {
    const oldPath = oldPaths[index]!
    if (
      !retained.has(oldPath) &&
      path.dirname(oldPath) === paths.trustDirectory
    ) {
      // oxlint-disable-next-line keel/prefer-safe-delete -- dep-0 bootstrap
      await rm(oldPath, { force: true })
    }
  }
}

export async function installTlsTrust(
  options: {
    env?: NodeJS.ProcessEnv | undefined
    homeDir?: string | undefined
  } = {},
): Promise<{
  bundlePath: string
  bundlePaths: Record<string, string>
  conflicts: string[]
  emptyDirectoryPath: string
  rejectedFingerprints: string[]
  rcPath?: string | undefined
  shellOutcome?: 'inserted' | 'updated' | 'unchanged' | undefined
  statePath: string
}> {
  const liveEnv = options.env ?? process.env
  if (
    isSfwTlsWrapperEnvironment(liveEnv) &&
    !hasTlsTrustInputSnapshot(liveEnv)
  ) {
    throw new Error(
      'Persistent TLS setup cannot identify pre-firewall CA inputs. Refresh the managed pnpm shim with keel tools setup, then retry from a new shell.',
    )
  }
  const env = selectPersistentTlsInputs(liveEnv)
  const homeDir = options.homeDir ?? os.homedir()
  const paths = getTlsTrustPaths({ homeDir })
  const oldState = await readTlsTrustState(
    paths.statePath,
    paths.trustDirectory,
  )
  const conflicts = unmanagedDirectoryConflicts(env, oldState, paths)
  if (conflicts.length) {
    return {
      bundlePath: paths.bundlePath,
      bundlePaths: oldState?.bundlePaths ?? {},
      conflicts,
      emptyDirectoryPath: paths.emptyDirectoryPath,
      rejectedFingerprints: [],
      rcPath: paths.rcPath,
      statePath: paths.statePath,
    }
  }
  await prepareTlsDirectories(paths)
  const built = await buildTlsBundles({
    env,
    homeDir,
    state: oldState,
    trustDirectory: paths.trustDirectory,
  })
  await persistTlsBundles(paths, oldState, built)
  const state: TlsTrustState = {
    version: TLS_TRUST_STATE_VERSION,
    bundlePaths: built.bundlePaths,
    emptyDirectoryPath: paths.emptyDirectoryPath,
    sources: built.sources,
  }
  await writePrivateAtomic(
    paths.statePath,
    `${JSON.stringify(state, null, 2)}\n`,
  )

  const runtimeEnv = {
    ...env,
    ...built.bundlePaths,
    SSL_CERT_DIR: paths.emptyDirectoryPath,
    GIT_SSL_CAPATH: paths.emptyDirectoryPath,
    NODE_OPTIONS: appendTlsNodeOption(env['NODE_OPTIONS'], '--use-openssl-ca'),
  }
  const inspection = inspectTlsEnvironment(runtimeEnv, {
    platform: process.platform,
    execArgv: [...process.execArgv, ...inheritedTlsExecArgv(env)],
    controlledSslCertDir: paths.emptyDirectoryPath,
  })
  const rcPath = paths.rcPath
  let shellOutcome: 'inserted' | 'updated' | 'unchanged' | undefined
  if (rcPath && process.platform !== 'win32' && inspection.ok) {
    shellOutcome = await installShellBlock(
      rcPath,
      managedShellBlock(paths.emptyDirectoryPath, built.bundlePaths),
    )
  }
  return {
    bundlePath: paths.bundlePath,
    bundlePaths: built.bundlePaths,
    conflicts: [...inspection.conflicts, ...inspection.errors],
    emptyDirectoryPath: paths.emptyDirectoryPath,
    rejectedFingerprints: built.rejected,
    rcPath,
    shellOutcome,
    statePath: paths.statePath,
  }
}

export async function applyTlsTrust(
  env: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const result = await installTlsTrust({ env })
  if (result.conflicts.length) {
    throw new Error(result.conflicts.join(' '))
  }
  return await applyRuntimeTlsTrust(
    {
      ...env,
      SSL_CERT_DIR: result.emptyDirectoryPath,
      GIT_SSL_CAPATH: result.emptyDirectoryPath,
      NODE_OPTIONS: appendTlsNodeOption(
        env['NODE_OPTIONS'],
        '--use-openssl-ca',
      ),
    },
    result.bundlePaths,
  )
}

export async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const knownArgs = ['--ci', '--bootstrap', '--check-bootstrap', '--json']
  if (args.some(arg => !knownArgs.includes(arg))) {
    throw new Error(
      `Unsupported TLS setup argument: ${args.find(arg => !knownArgs.includes(arg))}`,
    )
  }
  if (args.includes('--check-bootstrap')) {
    if (!(await isTlsTrustBootstrapReady())) {
      throw new Error(
        'TLS trust bootstrap is not ready or no longer matches the filtered CA policy.',
      )
    }
    return
  }
  if (args.includes('--ci') || args.includes('--bootstrap')) {
    await writeTlsBootstrapEnvironment(args)
    return
  }
  await writeTlsSetupResult(args)
}

async function writeTlsBootstrapEnvironment(args: string[]): Promise<void> {
  if (args.includes('--json')) {
    throw new Error('--json cannot be combined with --ci or --bootstrap.')
  }
  const env = await applyTlsTrust()
  const entries = Object.entries(env).filter(([key]) =>
    [
      'SSL_CERT_FILE',
      'NODE_EXTRA_CA_CERTS',
      'SSL_CERT_DIR',
      'CURL_CA_BUNDLE',
      'REQUESTS_CA_BUNDLE',
      'GIT_SSL_CAINFO',
      'GIT_PROXY_SSL_CAINFO',
      'CARGO_HTTP_CAINFO',
      'CARGO_HTTP_PROXY_CAINFO',
      'GIT_SSL_CAPATH',
      TLS_RUNTIME_DIRECTORY_KEY,
      TLS_RUNTIME_CA_KEY,
    ].includes(key),
  )
  if (args.includes('--bootstrap')) {
    entries.push(['NODE_OPTIONS', env['NODE_OPTIONS'] ?? ''])
  }
  for (const [key, value] of entries) {
    if (
      value ||
      key === TLS_RUNTIME_DIRECTORY_KEY ||
      key === TLS_RUNTIME_CA_KEY
    ) {
      process.stdout.write(`${key}=${value}\n`)
    }
  }
}

async function writeTlsSetupResult(args: string[]): Promise<void> {
  const result = await installTlsTrust()
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(result)}\n`)
    if (result.conflicts.length) {
      process.exitCode = 1
    }
    return
  }
  process.stdout.write(`TLS trust bundle: ${result.bundlePath}\n`)
  process.stdout.write(`TLS trust state: ${result.statePath}\n`)
  if (result.rejectedFingerprints.length) {
    process.stdout.write(
      `Filtered blocked CA keys: ${result.rejectedFingerprints.join(', ')}\n`,
    )
  }
  if (result.conflicts.length) {
    throw new Error(result.conflicts.join(' '))
  }
  if (result.shellOutcome) {
    process.stdout.write(
      `Managed shell file ${result.rcPath}: ${result.shellOutcome}\n`,
    )
  } else {
    process.stdout.write(
      'Persistent shell trust is unavailable for this shell; bootstrap can still use the managed bundle.\n',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'installs a per-user filtered TLS CA bundle and managed shell environment',
  help: 'Usage: node scripts/vowen/setup/tls/run.mts [--ci] [--bootstrap] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
