import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  TLS_CA_ENV_KEYS,
  TLS_CA_FILE_KEYS,
  TLS_CA_INPUT_KEYS,
  TLS_CA_SOURCE_KEYS,
  TLS_MAX_CA_BYTES,
  TLS_PURL_GUARD_BUNDLE_KEYS,
  TLS_RUNTIME_DIRECTORY_PREFIX,
  TLS_TRUST_BASH_ENV_NAME,
  TLS_TRUST_DIRECTORY_NAME,
  TLS_TRUST_DISABLED_CA_DIRECTORY_NAME,
  TLS_TRUST_HELPER_NAME,
  TLS_TRUST_LEGACY_EMPTY_DIRECTORY_NAME,
  TLS_TRUST_STATE_NAME,
  getPersistentTlsTrustDirectoryPath,
  getTlsRuntimeDirectoryPrefix,
  getTlsTrustBashEnvPath,
  getTlsTrustBundlePath,
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustHelperPath,
  getTlsTrustLegacyEmptyDirectoryPath,
  getTlsTrustRootPath,
  getTlsTrustStatePath,
} from '../../../../.vowen/scripts/paths/tls-trust.mts'

test('tls-trust key lists and constants are frozen and consistent', () => {
  assert.equal(Object.isFrozen(TLS_CA_FILE_KEYS), true)
  assert.equal(Object.isFrozen(TLS_CA_SOURCE_KEYS), true)
  assert.equal(Object.isFrozen(TLS_PURL_GUARD_BUNDLE_KEYS), true)

  assert.equal(TLS_CA_INPUT_KEYS.includes('SSL_CERT_DIR'), true)
  assert.equal(TLS_CA_INPUT_KEYS.includes('GIT_SSL_CAPATH'), true)
  assert.equal(TLS_CA_FILE_KEYS.includes('VPG_CA_CERT_PATH'), true)
  assert.equal(
    (TLS_CA_FILE_KEYS as readonly string[]).includes('SSL_CERT_DIR'),
    false,
  )
  assert.equal(
    (TLS_CA_FILE_KEYS as readonly string[]).includes('GIT_SSL_CAPATH'),
    false,
  )
  assert.equal(TLS_CA_ENV_KEYS, TLS_CA_FILE_KEYS)

  assert.equal(
    (TLS_CA_SOURCE_KEYS as readonly string[]).includes('VPG_CA_CERT_PATH'),
    false,
  )
  assert.equal(TLS_CA_SOURCE_KEYS.includes('NODE_EXTRA_CA_CERTS'), true)

  assert.equal(
    (TLS_PURL_GUARD_BUNDLE_KEYS as readonly string[]).includes(
      'NODE_EXTRA_CA_CERTS',
    ),
    false,
  )
  assert.deepEqual(TLS_PURL_GUARD_BUNDLE_KEYS, [
    'SSL_CERT_FILE',
    'GIT_SSL_CAINFO',
    'CURL_CA_BUNDLE',
    'REQUESTS_CA_BUNDLE',
    'CARGO_HTTP_CAINFO',
    'PIP_CERT',
    'npm_config_cafile',
    'YARN_HTTPS_CA_FILE_PATH',
  ])

  assert.equal(TLS_MAX_CA_BYTES, 4_194_304)
  assert.equal(TLS_TRUST_DIRECTORY_NAME, 'vowen-tls-trust')
  assert.equal(TLS_TRUST_DISABLED_CA_DIRECTORY_NAME, 'disabled-ca-dir')
  assert.equal(TLS_TRUST_LEGACY_EMPTY_DIRECTORY_NAME, 'empty-ca-dir')
  assert.equal(TLS_TRUST_STATE_NAME, 'state.json')
  assert.equal(TLS_TRUST_BASH_ENV_NAME, 'bash-env')
  assert.equal(TLS_TRUST_HELPER_NAME, 'tls-trust-bootstrap.generated.mjs')
  assert.equal(TLS_RUNTIME_DIRECTORY_PREFIX, 'vowen-tls-runtime-')
})

test('tls-trust path builders resolve expected child paths', () => {
  const tmpDir = path.join(path.sep, 'tmp', 'work')
  const homeDir = path.join(path.sep, 'Users', 'tester')
  const trustDir = path.join(tmpDir, TLS_TRUST_DIRECTORY_NAME)

  assert.equal(getTlsTrustRootPath(tmpDir), trustDir)
  assert.equal(
    getPersistentTlsTrustDirectoryPath(homeDir),
    path.join(homeDir, '.vowen', 'tls-trust'),
  )
  assert.equal(
    getTlsTrustDisabledCaDirectoryPath(trustDir),
    path.join(trustDir, 'disabled-ca-dir'),
  )
  assert.equal(
    getTlsTrustLegacyEmptyDirectoryPath(trustDir),
    path.join(trustDir, 'empty-ca-dir'),
  )
  assert.equal(
    getTlsTrustStatePath(trustDir),
    path.join(trustDir, 'state.json'),
  )
  assert.equal(
    getTlsTrustBashEnvPath(trustDir),
    path.join(trustDir, 'bash-env'),
  )
  assert.equal(
    getTlsTrustHelperPath(trustDir),
    path.join(trustDir, 'tls-trust-bootstrap.generated.mjs'),
  )
  assert.equal(
    getTlsTrustBundlePath(trustDir, 'SSL_CERT_FILE'),
    path.join(trustDir, 'ca-bundle.pem'),
  )
  assert.equal(
    getTlsTrustBundlePath(trustDir, 'SSL_CERT_FILE', {
      sslCertFileName: 'custom-ca.pem',
    }),
    path.join(trustDir, 'custom-ca.pem'),
  )
  assert.equal(
    getTlsTrustBundlePath(trustDir, 'NODE_EXTRA_CA_CERTS'),
    path.join(trustDir, 'node-extra-ca-certs.pem'),
  )
  assert.equal(
    getTlsTrustBundlePath(trustDir, 'npm_config_cafile'),
    path.join(trustDir, 'npm-config-cafile.pem'),
  )
  assert.equal(
    getTlsRuntimeDirectoryPrefix(tmpDir),
    path.join(tmpDir, 'vowen-tls-runtime-'),
  )
})
