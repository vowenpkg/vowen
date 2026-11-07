import { lstat } from 'node:fs/promises'
import os from 'node:os'
import process from 'node:process'
import { inspectTlsEnvironment } from '../process/tls-policy.mts'
import { buildTlsBundles, readTlsTrustFile } from './tls-trust-bundles.mts'
import type { TlsTrustState } from './tls-trust-bundles.mts'
import { getTlsTrustPaths } from './tls-trust-paths.mts'
import { inheritedTlsExecArgv, readTlsTrustState } from './tls-trust-state.mts'
import { selectPersistentTlsInputs } from './tls-trust-inputs.mts'
import { runtimeTlsTrustReady } from './tls-trust-runtime.mts'
import { isTlsTrustDisabledCaDirectorySafe } from './tls-trust-disabled-ca-directory.mts'
import { hasPrivateTlsPermissions } from './tls-trust-permissions.mts'

export async function isTlsTrustBootstrapReady(
  options: {
    env?: NodeJS.ProcessEnv | undefined
    homeDir?: string | undefined
  } = {},
): Promise<boolean> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const paths = getTlsTrustPaths({ homeDir })
  const state = await readTlsTrustState(paths.statePath, paths.trustDirectory)
  if (!state || env['KEEL_TLS_TRUST_BOOTSTRAPPED'] !== '1') {
    return false
  }
  if (!tlsBootstrapEnvironmentReady(env, state)) {
    return false
  }
  return (
    (await tlsBootstrapFilesReady(env, homeDir, paths, state)) &&
    (await runtimeTlsTrustReady(env, state.bundlePaths))
  )
}

function tlsBootstrapEnvironmentReady(
  env: NodeJS.ProcessEnv,
  state: TlsTrustState,
): boolean {
  if (
    env['SSL_CERT_DIR'] !== state.emptyDirectoryPath ||
    env['GIT_SSL_CAPATH'] !== state.emptyDirectoryPath
  ) {
    return false
  }
  const inspection = inspectTlsEnvironment(env, {
    platform: process.platform,
    execArgv: [...process.execArgv, ...inheritedTlsExecArgv(env)],
    controlledSslCertDir: state.emptyDirectoryPath,
  })
  if (!inspection.ok) {
    return false
  }
  return true
}

async function tlsBootstrapFilesReady(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  paths: ReturnType<typeof getTlsTrustPaths>,
  state: TlsTrustState,
): Promise<boolean> {
  try {
    const directoryInfo = await lstat(paths.trustDirectory)
    if (
      !directoryInfo.isDirectory() ||
      directoryInfo.isSymbolicLink() ||
      !hasPrivateTlsPermissions(directoryInfo.mode)
    ) {
      return false
    }
    if (!(await isTlsTrustDisabledCaDirectorySafe(state.emptyDirectoryPath))) {
      return false
    }
    const built = await buildTlsBundles({
      env: selectPersistentTlsInputs(env),
      homeDir,
      state,
      trustDirectory: paths.trustDirectory,
    })
    if (
      JSON.stringify(built.bundlePaths) !== JSON.stringify(state.bundlePaths)
    ) {
      return false
    }
    for (const [name, bundlePath] of Object.entries(state.bundlePaths)) {
      const info = await lstat(bundlePath)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        !hasPrivateTlsPermissions(info.mode)
      ) {
        return false
      }
      if ((await readTlsTrustFile(bundlePath)) !== built.bundles[name]) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
