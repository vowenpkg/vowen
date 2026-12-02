import process from 'node:process'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { inspectTlsEnvironment } from '../../../../../../../.vowen/scripts/process/tls-policy.mts'
import { isPurlGuardTlsWrapperEnvironment } from '../../../../../../../.vowen/scripts/setup/tls/trust/wrapper.mts'
import { CA_SOURCE_KEYS } from '../../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import {
  createRuntimeTlsTrust,
  reuseRuntimeTlsTrust,
  validatePurlGuardTlsInputBundles,
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../../../.vowen/scripts/setup/tls/trust/runtime-bundles.mts'
import {
  getTlsTrustRootPath,
  TLS_PURL_GUARD_BUNDLE_KEYS,
} from '../../../../../../../.vowen/scripts/paths/tls-trust.mts'
import { hasPrivateTlsPermissions } from '../../../../../../../.vowen/scripts/setup/tls/trust/permissions.mts'

const PURL_GUARD_BUNDLE_KEYS = TLS_PURL_GUARD_BUNDLE_KEYS

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function purlGuardTlsBashEnvContents(helperPath: string): string {
  const command = `${shellQuote(process.execPath)} ${shellQuote(helperPath)} --shell`
  return [
    `if ! VOWEN_TLS_TRUST_EXPORTS="$(${command})"; then`,
    '  exit 1',
    'fi',
    'eval "$VOWEN_TLS_TRUST_EXPORTS"',
    'unset VOWEN_TLS_TRUST_EXPORTS',
    '',
  ].join('\n')
}

export async function purlGuardTlsRuntimeDirectoryRoot(
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const runnerTemp = env['RUNNER_TEMP']
  if (!runnerTemp || !path.isAbsolute(runnerTemp)) {
    throw new Error('Vowen PURL Guard requires an absolute RUNNER_TEMP path.')
  }
  const runnerPath = path.resolve(runnerTemp)
  const runnerInfo = await lstat(runnerPath)
  if (
    !runnerInfo.isDirectory() ||
    runnerInfo.isSymbolicLink() ||
    (await realpath(runnerPath)) !== runnerPath
  ) {
    throw new Error('Vowen PURL Guard RUNNER_TEMP is not a real directory.')
  }
  const root = getTlsTrustRootPath(runnerPath)
  const rootInfo = await lstat(root)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    !hasPrivateTlsPermissions(rootInfo.mode) ||
    (await realpath(root)) !== root
  ) {
    throw new Error('Vowen PURL Guard TLS state directory is not private.')
  }
  return root
}

export function validatePurlGuardTlsRuntimeMarkerPair(
  env: NodeJS.ProcessEnv,
): void {
  if (
    Boolean(env[TLS_RUNTIME_DIRECTORY_KEY]) !== Boolean(env[TLS_RUNTIME_CA_KEY])
  ) {
    throw new Error('TLS runtime trust markers are incomplete; rerun setup.')
  }
}

export function purlGuardTlsEnvironmentLines(config: {
  bundlePaths: Record<string, string>
  emptyDirectoryPath: string
  bash: boolean
  bashEnvPath: string
  statePath: string
  env: NodeJS.ProcessEnv
  nodeOptions?: string | undefined
}): string[] {
  const values = {
    ...Object.fromEntries(
      CA_SOURCE_KEYS.map(key => [
        key,
        config.bash
          ? (config.env[key] ?? config.bundlePaths[key]!)
          : config.bundlePaths[key]!,
      ]),
    ),
    SSL_CERT_DIR: config.emptyDirectoryPath,
    GIT_SSL_CAPATH: config.emptyDirectoryPath,
    ...(config.nodeOptions ? { NODE_OPTIONS: config.nodeOptions } : {}),
    BASH_ENV: config.bashEnvPath,
    VOWEN_TLS_TRUST_STATE: config.statePath,
    [TLS_RUNTIME_DIRECTORY_KEY]: config.env[TLS_RUNTIME_DIRECTORY_KEY] ?? '',
    [TLS_RUNTIME_CA_KEY]: config.env[TLS_RUNTIME_CA_KEY] ?? '',
    ...(config.bash && config.env[TLS_RUNTIME_DIRECTORY_KEY]
      ? {
          [TLS_RUNTIME_DIRECTORY_KEY]: config.env[TLS_RUNTIME_DIRECTORY_KEY],
          [TLS_RUNTIME_CA_KEY]: config.env[TLS_RUNTIME_CA_KEY] ?? '',
        }
      : {}),
  }
  return Object.entries(values).map(([key, value]) =>
    config.bash ? `export ${key}=${shellQuote(value)}` : `${key}=${value}`,
  )
}

export async function resolvePurlGuardTlsOverlay(
  env: NodeJS.ProcessEnv,
  bundlePaths: Record<string, string>,
  emptyDirectoryPath: string,
  runtimeDirectoryRoot: string,
): Promise<NodeJS.ProcessEnv> {
  if (!isPurlGuardTlsWrapperEnvironment(env)) {
    return env
  }
  const source = env['NODE_EXTRA_CA_CERTS']
  if (!env[TLS_RUNTIME_DIRECTORY_KEY] && env[TLS_RUNTIME_CA_KEY]) {
    throw new Error(
      'Vowen PURL Guard runtime trust markers are incomplete; restart the wrapped command.',
    )
  }
  const runtimeEnv = env[TLS_RUNTIME_DIRECTORY_KEY]
    ? await reuseRuntimeTlsTrust(env, bundlePaths, {
        allowPurlGuardOverlay: true,
        allowedDirectoryRoot: runtimeDirectoryRoot,
      })
    : undefined
  if (env[TLS_RUNTIME_DIRECTORY_KEY] && !runtimeEnv) {
    throw new Error(
      'Vowen PURL Guard runtime trust changed; restart the wrapped command.',
    )
  }
  if (
    !env[TLS_RUNTIME_DIRECTORY_KEY] &&
    !env[TLS_RUNTIME_CA_KEY] &&
    CA_SOURCE_KEYS.every(key => env[key] === bundlePaths[key]) &&
    env['SSL_CERT_DIR'] === emptyDirectoryPath &&
    env['GIT_SSL_CAPATH'] === emptyDirectoryPath
  ) {
    return env
  }
  if (!source) {
    throw new Error(
      'Vowen PURL Guard CA source is missing; restart the wrapped command.',
    )
  }
  const runtimeCaSource = env[TLS_RUNTIME_CA_KEY]
  const runtimeAlreadyNormalized = Boolean(
    runtimeEnv &&
    source === runtimeEnv['NODE_EXTRA_CA_CERTS'] &&
    CA_SOURCE_KEYS.every(key => env[key] === runtimeEnv[key]),
  )
  if (runtimeAlreadyNormalized) {
    return runtimeEnv!
  }
  if (
    Object.values(bundlePaths).includes(source) ||
    (runtimeCaSource && source !== runtimeCaSource)
  ) {
    throw new Error(
      'Vowen PURL Guard CA source changed after runtime trust setup; restart the wrapped command.',
    )
  }
  const proxyBundle = env['SSL_CERT_FILE']
  if (
    !proxyBundle ||
    proxyBundle === source ||
    Object.values(bundlePaths).includes(proxyBundle)
  ) {
    throw new Error(
      'Vowen PURL Guard CA bundle does not match its filtered source; restart the wrapped command.',
    )
  }
  for (const key of CA_SOURCE_KEYS) {
    if (
      key !== 'NODE_EXTRA_CA_CERTS' &&
      !(PURL_GUARD_BUNDLE_KEYS as readonly string[]).includes(key)
    ) {
      if (env[key] !== bundlePaths[key] && env[key] !== runtimeEnv?.[key]) {
        throw new Error(
          `${key} changed during Vowen PURL Guard wrapping; restart the wrapped command.`,
        )
      }
    }
    if (!bundlePaths[key]) {
      throw new Error(`TLS state is missing ${key}; rerun the setup action.`)
    }
  }
  if (!runtimeEnv) {
    await validatePurlGuardTlsInputBundles(env, bundlePaths, source)
  }
  if (
    env['SSL_CERT_DIR'] !== emptyDirectoryPath ||
    env['GIT_SSL_CAPATH'] !== emptyDirectoryPath
  ) {
    throw new Error(
      'TLS CA directories changed during Vowen PURL Guard wrapping; restart the wrapped command.',
    )
  }
  const inspectionEnv = {
    ...env,
    NODE_EXTRA_CA_CERTS: bundlePaths['NODE_EXTRA_CA_CERTS'],
    ...Object.fromEntries(
      PURL_GUARD_BUNDLE_KEYS.map(key => [key, bundlePaths[key]]),
    ),
  }
  const inspection = inspectTlsEnvironment(inspectionEnv, {
    platform: process.platform,
    execArgv: process.execArgv,
    controlledSslCertDir: emptyDirectoryPath,
  })
  if (!inspection.ok) {
    throw new Error([...inspection.conflicts, ...inspection.errors].join(' '))
  }
  const normalizedEnv =
    runtimeEnv ??
    (await createRuntimeTlsTrust(env, bundlePaths, source, {
      directoryRoot: runtimeDirectoryRoot,
    }))
  return normalizedEnv
}
