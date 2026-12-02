/**
 * @file Dependency-free temporary trust for an active Vowen PURL Guard process.
 */

import {
  createRuntimeTlsTrust,
  reuseRuntimeTlsTrust as reuseRuntimeTlsTrustFiles,
  runtimeTlsTrustReady as runtimeTlsTrustFilesReady,
} from './runtime-bundles.mts'
import { selectPersistentTlsInputs } from './inputs.mts'
import { isPurlGuardTlsWrapperEnvironment } from './wrapper.mts'

export {
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from './runtime-bundles.mts'

function runtimePurlGuardCaSource(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
): string | undefined {
  if (env['VOWEN_TLS_TRUST_RUNTIME_DIRECTORY']) {
    if (!env['VOWEN_TLS_TRUST_RUNTIME_CA_SOURCE']) {
      throw new Error('Active TLS runtime has no PURL Guard CA source.')
    }
    return env['VOWEN_TLS_TRUST_RUNTIME_CA_SOURCE']
  }
  const persistent = selectPersistentTlsInputs(env)
  const extra = env['NODE_EXTRA_CA_CERTS']
  if (
    isPurlGuardTlsWrapperEnvironment(env) &&
    extra &&
    extra !== persistent['NODE_EXTRA_CA_CERTS'] &&
    extra !== bundlePaths['NODE_EXTRA_CA_CERTS']
  ) {
    return extra
  }
  const proxyCa = env['VPG_CA_CERT_PATH']
  if (proxyCa && proxyCa !== persistent['VPG_CA_CERT_PATH']) {
    return proxyCa
  }
  if (isPurlGuardTlsWrapperEnvironment(env) && !proxyCa) {
    throw new Error(
      'Vowen PURL Guard runtime CA is missing; restart the wrapped command.',
    )
  }
  return undefined
}

export async function applyRuntimeTlsTrust(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
  options: { caSource?: string | undefined } = {},
): Promise<NodeJS.ProcessEnv> {
  if (options.caSource && !isPurlGuardTlsWrapperEnvironment(env)) {
    throw new Error('Explicit runtime CA source requires an active PURL Guard.')
  }
  const caSource =
    options.caSource ?? runtimePurlGuardCaSource(env, bundlePaths)
  if (!caSource) {
    const result = { ...env, ...bundlePaths }
    result['VOWEN_TLS_TRUST_RUNTIME_DIRECTORY'] = ''
    result['VOWEN_TLS_TRUST_RUNTIME_CA_SOURCE'] = ''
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
