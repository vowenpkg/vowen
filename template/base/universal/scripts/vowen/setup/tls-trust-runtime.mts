/**
 * @file Dependency-free temporary trust for an active Keel Firewall process.
 */

import {
  createRuntimeTlsTrust,
  reuseRuntimeTlsTrust as reuseRuntimeTlsTrustFiles,
  runtimeTlsTrustReady as runtimeTlsTrustFilesReady,
} from './tls-trust-runtime-bundles.mts'
import { selectPersistentTlsInputs } from './tls-trust-inputs.mts'
import { isSfwTlsWrapperEnvironment } from './tls-trust-wrapper.mts'

export {
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from './tls-trust-runtime-bundles.mts'

function runtimeSfwCaSource(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
): string | undefined {
  if (env['KEEL_TLS_TRUST_RUNTIME_DIRECTORY']) {
    if (!env['KEEL_TLS_TRUST_RUNTIME_CA_SOURCE']) {
      throw new Error('Active TLS runtime has no firewall CA source.')
    }
    return env['KEEL_TLS_TRUST_RUNTIME_CA_SOURCE']
  }
  const persistent = selectPersistentTlsInputs(env)
  const extra = env['NODE_EXTRA_CA_CERTS']
  if (
    isSfwTlsWrapperEnvironment(env) &&
    extra &&
    extra !== persistent['NODE_EXTRA_CA_CERTS'] &&
    extra !== bundlePaths['NODE_EXTRA_CA_CERTS']
  ) {
    return extra
  }
  const sfw = env['SFW_CA_CERT_PATH']
  if (sfw && sfw !== persistent['SFW_CA_CERT_PATH']) {
    return sfw
  }
  if (isSfwTlsWrapperEnvironment(env) && !sfw) {
    throw new Error(
      'Keel Firewall runtime CA is missing; restart the wrapped command.',
    )
  }
  return undefined
}

export async function applyRuntimeTlsTrust(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
  options: { caSource?: string | undefined } = {},
): Promise<NodeJS.ProcessEnv> {
  if (options.caSource && !isSfwTlsWrapperEnvironment(env)) {
    throw new Error('Explicit runtime CA source requires an active firewall.')
  }
  const caSource = options.caSource ?? runtimeSfwCaSource(env, bundlePaths)
  if (!caSource) {
    const result = { ...env, ...bundlePaths }
    result['KEEL_TLS_TRUST_RUNTIME_DIRECTORY'] = ''
    result['KEEL_TLS_TRUST_RUNTIME_CA_SOURCE'] = ''
    return result
  }
  return await createRuntimeTlsTrust(env, bundlePaths, caSource)
}

export async function runtimeTlsTrustReady(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
): Promise<boolean> {
  return await runtimeTlsTrustFilesReady(env, bundlePaths)
}

export async function reuseRuntimeTlsTrust(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
): Promise<NodeJS.ProcessEnv | undefined> {
  return await reuseRuntimeTlsTrustFiles(env, bundlePaths)
}
