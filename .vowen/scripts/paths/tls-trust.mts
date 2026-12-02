import path from 'node:path'

export const TLS_CA_INPUT_KEYS = [
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'GIT_SSL_CAINFO',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'CARGO_HTTP_CAINFO',
  'PIP_CERT',
  'npm_config_cafile',
  'YARN_HTTPS_CA_FILE_PATH',
  'SSL_CERT_DIR',
  'GIT_SSL_CAPATH',
  'VPG_CA_CERT_PATH',
] as const

type TlsCaFileKey = Exclude<
  (typeof TLS_CA_INPUT_KEYS)[number],
  'SSL_CERT_DIR' | 'GIT_SSL_CAPATH'
>
type TlsCaSourceKey = Exclude<TlsCaFileKey, 'VPG_CA_CERT_PATH'>
type TlsPurlGuardBundleKey = Extract<
  TlsCaSourceKey,
  | 'SSL_CERT_FILE'
  | 'GIT_SSL_CAINFO'
  | 'CURL_CA_BUNDLE'
  | 'REQUESTS_CA_BUNDLE'
  | 'CARGO_HTTP_CAINFO'
  | 'PIP_CERT'
  | 'npm_config_cafile'
  | 'YARN_HTTPS_CA_FILE_PATH'
>

export const TLS_CA_FILE_KEYS = Object.freeze(
  TLS_CA_INPUT_KEYS.filter(
    (key): key is TlsCaFileKey =>
      key !== 'SSL_CERT_DIR' && key !== 'GIT_SSL_CAPATH',
  ),
)
export const TLS_CA_SOURCE_KEYS = Object.freeze(
  TLS_CA_FILE_KEYS.filter(
    (key): key is TlsCaSourceKey => key !== 'VPG_CA_CERT_PATH',
  ),
)
export const TLS_CA_ENV_KEYS = TLS_CA_FILE_KEYS
export const TLS_PURL_GUARD_BUNDLE_KEYS = Object.freeze(
  TLS_CA_SOURCE_KEYS.filter(
    (key): key is TlsPurlGuardBundleKey =>
      key === 'SSL_CERT_FILE' ||
      key === 'GIT_SSL_CAINFO' ||
      key === 'CURL_CA_BUNDLE' ||
      key === 'REQUESTS_CA_BUNDLE' ||
      key === 'CARGO_HTTP_CAINFO' ||
      key === 'PIP_CERT' ||
      key === 'npm_config_cafile' ||
      key === 'YARN_HTTPS_CA_FILE_PATH',
  ),
)

export const TLS_MAX_CA_BYTES = 4_194_304
export const TLS_TRUST_DIRECTORY_NAME = 'vowen-tls-trust'
export const TLS_TRUST_DISABLED_CA_DIRECTORY_NAME = 'disabled-ca-dir'
export const TLS_TRUST_LEGACY_EMPTY_DIRECTORY_NAME = 'empty-ca-dir'
export const TLS_TRUST_STATE_NAME = 'state.json'
export const TLS_TRUST_BASH_ENV_NAME = 'bash-env'
export const TLS_TRUST_HELPER_NAME = 'tls-trust-bootstrap.generated.mjs'
export const TLS_RUNTIME_DIRECTORY_PREFIX = 'vowen-tls-runtime-'

export function getTlsTrustRootPath(tempDirectory: string): string {
  return path.join(tempDirectory, TLS_TRUST_DIRECTORY_NAME)
}

export function getPersistentTlsTrustDirectoryPath(
  homeDirectory: string,
): string {
  return path.join(homeDirectory, '.vowen', 'tls-trust')
}

export function getTlsTrustDisabledCaDirectoryPath(directory: string): string {
  return path.join(directory, TLS_TRUST_DISABLED_CA_DIRECTORY_NAME)
}

export function getTlsTrustLegacyEmptyDirectoryPath(directory: string): string {
  return path.join(directory, TLS_TRUST_LEGACY_EMPTY_DIRECTORY_NAME)
}

export function getTlsTrustStatePath(directory: string): string {
  return path.join(directory, TLS_TRUST_STATE_NAME)
}

export function getTlsTrustBashEnvPath(directory: string): string {
  return path.join(directory, TLS_TRUST_BASH_ENV_NAME)
}

export function getTlsTrustHelperPath(directory: string): string {
  return path.join(directory, TLS_TRUST_HELPER_NAME)
}

export function getTlsTrustBundlePath(
  directory: string,
  key: string,
  options: { sslCertFileName?: string } = {},
): string {
  const { sslCertFileName = 'ca-bundle.pem' } = options
  const name =
    key === 'SSL_CERT_FILE'
      ? sslCertFileName
      : `${key.toLowerCase().replaceAll('_', '-')}.pem`
  return path.join(directory, name)
}

export function getTlsRuntimeDirectoryPrefix(directory: string): string {
  return path.join(directory, TLS_RUNTIME_DIRECTORY_PREFIX)
}
